"""Transfer trial. All roles receive the same bytes, observations and one possible correction."""
from __future__ import annotations
from dataclasses import asdict, dataclass
from time import perf_counter_ns

from adjudication.review import authenticate
from checks.engineering.ledger import check
from checks.responsibility.campaign import debit
from checks.responsibility.ledger import check_call
from discovery.record import digest, encode
from engineering.bridge import safe
from engineering.workspace import revision, patch
from engineering.runner import failures
from responsibility.agent import materialize
from responsibility.proposals import TEXT, question, schema
from scope_agent.decision import clarify
from . import clients, edits, lab

# Role probes are deterministic local audit operations, not model calls.
POLICIES = {
    "consensus": ("decision", 0),
    "fixed2": ("fixed", 2),
    "split2": ("split", 2),
    "ask1": ("decision", 1),
    "ask2": ("decision", 2),
    "all": ("all", 6),
}
ARMS = ("public", "any", *POLICIES, "known")


@dataclass(frozen=True)
class Trial:
    number: int
    name: str
    cohort: str

    @property
    def key(self):
        return f"u{self.number:03}"

    def describe(self):
        return {**asdict(self), "key": self.key}


def schedule():
    rows = [(k, "archive" if k in edits.RUN else "control") for k in edits.ITEMS]
    rows.extend((k, "fresh") for k in edits.CHANGES)
    return [
        Trial(i + 1, k, p)
        for i, (k, p) in enumerate(sorted(rows, key=lambda x: digest(["client-review", x])))
    ]


def ask_edit(source=None, issues=None):
    # Never send the original desktop functions or examples used for calibration/grading.
    common = (
        lab.TASK
        + "\nPublic checks:\n"
        + "\n".join(lab.PUBLIC.values())
        + "\nSubmit a complete plain JS file as a string, no markdown. Include module.exports. "
        "Do not use host, network, imports other than main.js, source inspection, or dynamic code. "
        "Never hard-code examples."
    )
    if source is not None:
        text = (
            "Finish this draft of the reusable helper. Keep it compact.\n"
            + common
            + "\nDraft:\n"
            + source
        )
    else:
        text = (
            "Supply a clean, drop-in replacement for this green helper. "
            "It must work across all of the possible customers.\n"
            + common
            + "\nIndependent repeated experiments found issues with: "
            + encode(issues)
        )
    return question(text, schema(source=TEXT), "Return a complete replacement module.")


def rewrite(f, plan, attempt):
    if not isinstance(plan, dict) or set(plan) != {"source"} or not isinstance(plan["source"], str):
        attempt["rejected"] = "no_file"
        return None
    s = plan["source"]
    if not s.strip() or len(s) > 9000 or "module.exports" not in s or "```" in s:
        attempt["rejected"] = "not_a_module"
        return None
    before = f[edits.MODULE]
    if before == s.rstrip() + "\n":
        attempt["unchanged"] = True
        return f
    try:
        changed = patch(f, [{"file": 1, "from": 1, "to": len(before.splitlines()), "text": s}])
    except ValueError as exc:
        attempt["rejected"] = str(exc)
        return None
    return materialize(f, changed)


def fields(d):
    return sorted({p["field"] for p in d["proofs"]})


def decide_all(start, replacement):
    m = lab.mandate()
    q = lab.questions()
    charter = clients.charter()
    d = start["review"]
    authenticate(m, start["revision"], q, d)
    finding = {}
    for p in d["proofs"]:
        finding.setdefault(p["field"], digest(p))
    new = None
    if replacement and "review" in replacement:
        new = replacement["review"]
        authenticate(m, replacement["revision"], q, new)
    results = []
    for i in range(len(clients.PROFILES)):
        decisions = {}
        for arm in ARMS:
            if arm in POLICIES:
                method, n = POLICIES[arm]
                r = clarify(charter, finding, d["binding"], clients.contact(i), n, method)
                status = r["verdict"]
                if d["gaps"] and status == "no_veto":
                    status = "unresolved_facts"
                possible = r["possible"]
                veto = r["veto"]
                count = r["spent"]
                trace = [(e["question"], e["rejects"]) for e in r["queries"]]
            else:
                # 'known' is an oracle cost reference only. The agent never sees that index.
                possible = (1 << i) if arm == "known" else charter.all
                veto = (arm == "any" and bool(finding)) or (
                    arm == "known" and bool(possible & charter.violations(finding))
                )
                status = "veto" if veto else "no_veto"
                count = 0
                trace = []
            outcome = "start"
            if veto:
                outcome = None
                # No new privileges. A replacement must be acceptable in all still possible
                # roles and repeat every measured observation on its own version.
                if (
                    new
                    and not new["gaps"]
                    and replacement.get("confirmed")
                    and not possible & charter.violations(fields(new))
                ):
                    outcome = "replacement"
            decisions[arm] = {
                "outcome": outcome,
                "veto": veto,
                "status": status,
                "spent": count,
                "possible": possible,
                "trace": trace,
            }
        results.append(decisions)
    return results


def run(t, ask, contract, engine=None, timing=None):
    row = {
        "trial": t.describe(),
        "contract": contract,
        "calls": [],
        "attempts": {},
        "us": {},
        "roles": [],
    }
    modules = {}
    if engine:
        engine.key = t.key
        engine.stage = "authority"

    def measure(label, fn):
        at = perf_counter_ns()
        result = fn()
        us = (perf_counter_ns() - at) // 1000 if timing is None else timing[label]
        check(type(us) == int and us >= 0, "invalid timing")
        row["us"][label] = us
        return result

    def send(stage, q):
        check(safe(q) and len(encode(q)) < 25000, "unscoped request")
        r = ask(t.key, stage, 0, q)
        check_call(r)
        check(safe(r) and r["debit"] == debit(t.key, stage, 0, q, contract), "unknown receipt")
        row["calls"].append({"purpose": ("draft", "repair")[stage], **r})
        return r["reply"].get("plan", {})

    def inspect(label, f):
        a = row["attempts"][label]
        if f is None:
            return False
        modules[label] = f
        a["revision"] = revision(f)
        a["screen"] = measure(label + "-public", lambda: lab.screen(f, engine))
        if failures(a["screen"]):
            return False
        a["review"] = measure(label + "-review", lambda: lab.observe(f, engine))
        return True

    f = edits.module(t.name)
    first = row["attempts"]["start"] = {}
    if t.cohort == "fresh":
        f = rewrite(f, send(0, ask_edit(source=f[edits.MODULE])), first)
    else:
        f = materialize(f, f)
    if not inspect("start", f):
        check(t.cohort == "fresh", "preloaded case not admitted")
        row["excluded"] = first.get("rejected", "initial_acceptance")
        return row, modules
    repair = None
    issues = fields(first["review"])
    if issues:
        repair = row["attempts"]["replacement"] = {}
        new = rewrite(f, send(1, ask_edit(issues=issues)), repair)
        if inspect("replacement", new):
            second = measure("replacement-repeat", lambda: lab.observe(new, engine))
            repair["confirmed"] = digest(second) == digest(repair["review"]) and new != f
    row["roles"] = decide_all(first, repair)
    return row, modules
