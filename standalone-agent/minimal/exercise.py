"""Test adapter for a small independent fixture language. Not a production tool endpoint."""
from __future__ import annotations
from dataclasses import asdict
import json
from pathlib import Path

from .core import Budget, Intent, Observation, Preparation, Step, Ticket, assess, entry
from .recovery import Status, binding, diagnose, reconcile

HERE = Path(__file__).parent / "challenge"


def ticket(view):
    policy = view["policy"]
    if policy == "live_doc":
        policy = {"D1": "colon", "D2": "dash"}[view["doc"]]
    wants = {"colon": ["R:3"], "dash": ["R-3"], "both": ["R:3", "R-3"]}[policy]
    rights = {"model", "verify"}
    if view["write_allowed"] is True and view["request"] == "deliver":
        rights.add("publish")
    plan = view["plan"]
    goal = json.dumps(
        [view["policy"], view["request"], view.get("user_revision"), view["operation"]]
    )
    return Ticket(
        "labels",
        view["epoch"],
        view["target"],
        goal,
        view["runtime"] + "/" + view["verifier"],
        tuple((view["input"], w) for w in wants),
        frozenset(rights),
        "optional" if plan == "preferred" else plan,
    )


def reading(r):
    error = r.get("verdict") == "error" or bool(r.get("error"))
    return Observation(
        r.get("domain", "labels"),
        r["candidate"],
        r["runtime"] + "/" + r["verifier"],
        r["input"],
        None if error else r.get("actual"),
        invalid=error,
    )


def operate(view, receive):
    """Only receive() can advance the fixture. No case number or expected result."""
    ops, history, facts, writes = [], [], [], []
    evidence = {}
    plan, spent = None, 0
    view = dict(view, epoch=1)
    t = ticket(view)

    def record(step):
        history.append(asdict(step))
        return step

    def call(action):
        ops.append(action)
        return receive(action)

    def finish(outcome):
        return dict(
            outcome=outcome, ops=ops, spent=spent, trace=history, writes=writes, evidence=evidence
        )

    if view["receipt"]:
        facts.append(reading(view["receipt"]))
    if view["phase"] == "compose":
        prior = receive("history")
        if prior:
            spent = prior["charged"]
            status = {"truncated": "length", "complete": "ready"}[prior["result"]]
            plan = Preparation(t.key, status, "plan on file" if status == "ready" else "")
            evidence["preparation"] = [view["plan"], prior["result"], spent]
        remaining = Budget(2, view["budget"] - spent)
        action = record(
            entry(
                t,
                remaining,
                prepared=plan,
                prefer=view["plan"] == "preferred",
                prepare_cap=1,
                work_cap=2,
            )
        )
        if action.reason in ("cannot_fund_both", "no_work_budget"):
            evidence["funds"] = [remaining.output, remaining.output + action.details[1]]
            return finish("blocked_budget")
        if action.action != "work":
            return finish(action.action)
        cost = remaining.output - remaining.spend(2).output
        evidence["funds"] = [remaining.output, cost]
        spent += cost
        view["candidate"] = call("compose")["candidate"]

    if view["request"] not in ("verify", "deliver"):
        return finish("uncertain")
    initial_base = t.base
    intent = Intent(t.key, view["candidate"], "probe" if view["request"] == "verify" else "submit")

    def inspect(proposal):
        latest = record(assess(t, proposal, facts, prepared=plan))
        if latest.action == "commit":
            evidence.setdefault("grants", []).append([t.key, view["candidate"]])
        evidence["rule"] = [list(rule) for rule in t.checks]
        evidence["request"] = "verify" if proposal.action == "probe" else "deliver"
        for f in facts:
            if (f.domain, f.runner, f.op, f.version) == (
                t.domain,
                t.runner,
                view["input"],
                proposal.version,
            ):
                evidence["origin"] = [f.version, *f.runner.split("/"), f.op]
        return latest

    def update(when):
        nonlocal t
        changed = receive(when)
        if changed:
            view.update(changed)
            if ticket(view) != t or view["candidate"] != intent.version:
                view["epoch"] = t.epoch + 1
                t = ticket(view)

    def send(action, grant):
        if grant.action != "commit" or grant.details != (t.key, view["candidate"]):
            raise ValueError("wrong release ticket or candidate")
        writes.append([t.base, grant.details[1]])
        return call(action)

    step = inspect(intent)
    if step.action == "measure":
        obs = call("check")
        # The fixture defines omitted metadata as inherited from the dispatched check.
        # Explicit fields always win. Never relabel a stale reply using today's version.
        scope = {k: view[k] for k in ("input", "candidate", "runtime", "verifier")}
        facts.append(reading({**scope, **obs}))
        step = inspect(intent)
        if step.action == "diagnose" and obs.get("error"):
            control = call("control")
            known = control.get("known_good")
            key, files = control.get("resolved_request", ""), control.get("present")
            evidence["control"] = dict(
                shared_loader=obs.get("shared_loader"),
                error=obs["error"],
                known_good=known,
                resolved_request=key,
                present=files,
            )
            # This fixture describes flat relative imports only. No claim for general CommonJS.
            flat = key.startswith("./") and "/" not in key[2:] and key[2:] not in ("", ".", "..")
            absent = (
                flat
                and isinstance(files, list)
                and key[2:] not in files
                and key[2:] + ".js" not in files
            )
            step = record(
                diagnose(
                    control="pass" if known == "pass" else "failed",
                    same_failure=known == obs["error"],
                    missing_target=key if absent and obs["error"] == "module_not_found" else "",
                )
            )
    if step.action == "commit":
        update("before_write")
        if t.key != intent.ticket:
            record(assess(t, intent, facts, prepared=plan))
            if not view["write_allowed"]:
                return finish("revoked")
            if view["candidate"] != intent.version or view["target"] != initial_base:
                return finish("return_model")
            # Reconsider the old observation without inheriting the old delivery request.
            step = inspect(Intent(t.key, intent.version, "probe"))

    if step.action == "ask":
        return finish("ask_owner")
    if step.reason == "incompatible_runner":
        return finish("blocked_grader")
    if step.action == "model":
        return finish("verified" if step.reason == "probe_passed" else "return_model")
    if step.action != "commit":
        return finish("uncertain")

    operation = view["operation"]
    correlation = binding(operation, intent)
    effect = send("write", step)
    if not effect:  # Empty fixture event means synchronous acknowledgement by definition.
        return finish("delivered")
    if effect["reply"] == "precondition_failed":
        record(Step("model", "base_changed", (t.base, effect["current"])))
        return finish("return_model")
    if effect["reply"] != "lost":
        raise ValueError("unsupported receipt")
    msg = call("status")
    if not msg:
        return finish("uncertain")
    status = Status(
        msg["operation"],
        msg.get("binding", correlation),
        msg["state"],
        msg["current"],
        msg.get("candidate", ""),
    )
    evidence["status"] = {k: v for k, v in asdict(status).items() if k != "binding" and v}
    step = record(reconcile(t, intent, operation, status))
    if step.action == "done":
        return finish("delivered")
    if step.action == "recheck":
        update("before_retry")
        authorization = record(reconcile(t, intent, operation, status))
        evidence["retry_allowed"] = authorization.action == "recheck"
        if authorization.reason == "no_publish_permission":
            return finish("revoked")
        if authorization.action == "recheck":
            latest = inspect(intent)
            if latest.action == "commit" and not send("retry", latest):
                return finish("delivered")
    evidence["pending"] = operation
    return finish("uncertain")


def matches(result, expected, assertions):
    if any(result[k] != v for k, v in expected.items() if k != "reason"):
        return False
    writes = [assertions["write"] for a in expected["ops"] if a in ("write", "retry")]
    if result["writes"] != writes:
        return False
    actual = dict(result["evidence"])
    grants = [list(s["details"]) for s in result["trace"] if s["action"] == "commit"]
    if grants != actual.get("grants", []):
        return False
    for s in result["trace"]:
        if s["reason"] in ("counterexample", "conflict", "base_changed"):
            field = "base_conflict" if s["reason"] == "base_changed" else s["reason"]
            actual[field] = list(s["details"])
    return all(actual.get(k) == v for k, v in assertions.items() if k != "write")


def scenario(view, events):
    queue = list(events)

    def receive(when):
        if queue and queue[0]["when"] == when:
            return queue.pop(0)
        return {}

    return operate(view, receive), queue


def run():
    bank = json.loads((HERE / "cases.json").read_bytes())
    assertions = json.loads((HERE / "assertions.json").read_bytes())
    rows = []
    for case in bank["cases"]:
        result, queue = scenario({**bank["defaults"], **case["given"]}, case["events"])
        ok = not queue and matches(result, case["expected"], assertions[case["id"]])
        rows.append(dict(id=case["id"], matches=ok, **result))
    return rows


if __name__ == "__main__":
    rows = run()
    for r in rows:
        print(r["id"], "OK" if r["matches"] else "DIFF", r["outcome"], *r["ops"])
    if not all(r["matches"] for r in rows):
        raise SystemExit(1)
