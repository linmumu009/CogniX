"""Disposable file snapshots and the existing isolated QuickJS tool, with no host code execution."""
from pathlib import Path
from time import perf_counter_ns
from decision_agent.model import parse_json
from discovery.record import digest, encode
from engineering.runner import run_tests
from engineering.bridge import safe
from integrated_agent.runtime import Runtime, probe
from minimal.core import Intent, Ticket, assess, observe, stamp
from minimal.store import Copy
from .contract import check


def write_snapshot(folder, files):
    check(set(files) == {"target.js"}, "file scope")
    folder.mkdir()
    target = folder / "target.js"
    with target.open("xb") as f:
        f.write(files["target.js"].encode("utf-8"))
    actual = {"target.js": target.read_bytes().decode("utf8")}
    check(stamp(actual) == stamp(files), "version at readback")
    return actual


def cell(c):
    if "error" in c:
        return {"error": c["error"]}
    result = c.get("value", {})
    if type(result) is not dict or set(result) != {"result"}:
        return {"error": "invalid"}
    if len(encode(result)) > 1100 or not safe(result):
        return {"error": "outside_observation_limit"}
    return result


def run_probes(p, tools, files, queries):
    check(set(tools) == set(p["sources"]) and "candidate" not in tools, "source mismatch")
    check(files == p["files"], "no probes on undisclosed revisions")
    calls = {"candidate": p["api"], **{k: tools[k] for k in sorted(tools)}}
    jobs = [probe(api, parse_json(q["input"])) for q in queries for api in calls.values()]
    raw = iter(Runtime().run(files, jobs))
    rows = []
    for q in queries:
        observed = {name: cell(next(raw)) for name in calls}
        rows.append(dict(input=q["input"], readings=observed))
    check(next(raw, None) is None, "unexpected response")
    return rows


class Workspace:
    """Only the temporary SQLite bundle can be committed. Read back every new source file."""

    def __init__(self, root, uid, p, tools):
        self.root = Path(root)
        self.p = p
        self.tools = tools
        self.metrics = []
        initial = write_snapshot(self.root / "starting", p["files"])
        rights = {"model", "verify", "publish"}
        if tools:
            rights.add("lookup")
        self.source = stamp([p.get("api"), tools]) if tools else ""
        self.runner = stamp(["engineering/guest.cjs:quickjs-0.31.0", p["public"]])
        t = Ticket(
            uid,
            1,
            stamp(initial),
            p["goal"],
            self.runner,
            tuple((k, "pass") for k in sorted(p["public"])),
            frozenset(rights),
            reference=self.source,
        )
        self.db = Copy.start(self.root / "copy.db", t, initial)
        self.t, self.initial, _ = self.db.read()
        self.current = initial

    def eligible(self):
        t, files, _ = self.db.read()
        check(t.key == self.t.key and files == self.initial, "workspace changed")

    def measure(self, kind, count, fn, *args):
        self.eligible()
        start = perf_counter_ns()
        result = fn(*args)
        self.metrics.append(dict(kind=kind, cells=count, us=(perf_counter_ns() - start) // 1000))
        self.eligible()
        return result

    def investigate(self, data):
        check("lookup" in self.t.rights and self.source == self.t.reference, "not a source grant")
        queries = data["queries"]
        results = self.measure(
            "read",
            len(queries) * (1 + len(self.tools)),
            run_probes,
            self.p,
            self.tools,
            self.current,
            queries,
        )
        return dict(
            kind="read",
            assistant=data,
            receipts=results,
            version=digest(self.current),
            reference=self.source,
        )

    def evaluate(self, data):
        check(data["action"] in ("submit", "keep"), "only a submission can publish")
        raw = self.current if data["action"] == "keep" else {"target.js": data["content"]}
        draft = write_snapshot(self.root / ("proposal-" + str(len(self.metrics))), raw)
        self.current = draft
        t = self.t
        intent = Intent(t.key, stamp(draft), "submit")
        check(assess(t, intent, []).action == "measure", "not permitted")
        tests = self.p["public"]
        result = self.measure("check", len(tests), run_tests, draft, tests)
        check(result.keys() == tests.keys(), "incomplete instrument")
        uncertain = any(v not in ("pass", "mismatch", "exception") for v in result.values())
        facts = [
            observe(t, draft, k, v if v in ("pass", "mismatch", "exception") else None)
            for k, v in result.items()
        ]
        verdict = assess(t, intent, facts)
        issued = False
        if verdict.action == "commit":
            check(not uncertain and set(result.values()) == {"pass"}, "uncertain publication")
            applied = self.db.commit(intent, draft, facts)
            check(
                applied.reason == "committed" and self.db.status(intent).reason == "confirmed",
                "missing commit receipt",
            )
            issued = True
        latest, actual, _ = self.db.read()
        check(
            actual == (draft if issued else self.initial) and latest.epoch == 1 + int(issued),
            "unbound side effect",
        )
        return dict(
            kind="check",
            assistant=data,
            receipts=result,
            version=stamp(draft),
            published=issued,
            fixable=verdict.reason == "counterexample" and not uncertain,
        )

    def finish(self, op):
        after, actual, _ = self.db.read()
        with self.db.connection() as db:
            receipts = db.execute("SELECT count(*) FROM applied").fetchone()[0]
        submitted = op == "submit"
        check(
            receipts == int(submitted)
            and after.epoch == 1 + receipts
            and actual == (self.current if submitted else self.initial),
            "wrong applied result",
        )
        return actual if submitted else {}


def history_view(arm, events):
    """All views use the same source calls. Never insert a target answer or a normative label."""
    if not events:
        return None

    def view(e):
        return {k: e[k] for k in ("assistant", "receipts", "kind")}

    if arm == "H":
        return [view(e) for e in events]
    last = events[-1]
    if arm == "L":
        if last["kind"] == "check":
            return {"public_check": last["receipts"]}
        return {
            "query": last["assistant"]["queries"][-1],
            "result": last["receipts"][-1],
            "provisional": last["assistant"].get("provisional"),
        }
    if arm == "S":
        facts = []
        checks = []
        for e in events:
            if e["kind"] == "read":
                for q, r in zip(e["assistant"]["queries"], e["receipts"], strict=True):
                    check(q["input"] == r["input"], "query order")
                    facts.append({**q, "observed": r["readings"]})
            else:
                checks.append(e["receipts"])
        return dict(
            provisional=events[0]["assistant"].get("provisional"),
            observations=facts,
            public_check=checks[-1] if checks else None,
        )
    check(arm == "R" and last["kind"] == "check", "history outside policy")
    return {"public_check": last["receipts"]}
