"""One bounded proposal loop. Task data, measurements and charges are separate inputs."""
from tempfile import TemporaryDirectory

from discovery.record import digest
from engineering.bridge import safe
from minimal.core import Budget, entry
from .contract import T, TooLarge, check, parse, request
from .workspace import Workspace, history_view


class Stop(RuntimeError):
    """An unresolved debit, route or instrument must be investigated before proceeding."""


def paid(reply, model, limit):
    """Require a physical usage receipt before reallocating unspent output tokens."""
    reason = reply.get("error", "")
    if reason.startswith("http-") and reason not in {"http-401", "http-403"}:
        return None
    if reason not in ("", "format", "length", "incomplete"):
        raise Stop("unsafe to continue: " + reason)
    if reply.get("reported") != model:
        raise Stop("model identity unresolved")
    counts = [reply.get(k) for k in ("input", "output", "tokens")]
    if any(type(v) is not int or v < 0 for v in counts):
        raise Stop("usage unresolved")
    incoming, output, total = counts
    if (
        incoming + output != total
        or output > limit
        or not 0 <= reply.get("cached", 0) <= incoming
        or not 0 <= reply.get("reasoning", 0) <= output
    ):
        raise Stop("usage inconsistent")
    return output


class PathRun:
    def __init__(self, uid, model, p, tools, ask, root, budget):
        self.uid = uid
        self.model = model
        self.p = p
        self.ask = ask
        self.work = Workspace(root, uid, p, tools)
        self.budget = budget
        self.calls = []
        self.events = []

    def propose(self, phase, limit, *, history=None, arm=None):
        self.work.eligible()
        choice = entry(self.work.t, self.budget, work_cap=limit)
        check(choice.action == "work", "funds or permission")
        q = request(self.p, phase, limit, files=self.work.current, history=history, arm=arm)
        receipt = self.ask(self.uid, len(self.calls), q)
        check(
            receipt["request"] == digest(q)
            and safe(receipt)
            and set(receipt) == {"request", "us", "reply"}
            and type(receipt["us"]) is int
            and receipt["us"] >= 0,
            "foreign or invalid receipt",
        )
        reply = receipt["reply"]
        amount = paid(reply, self.model, limit)
        self.budget = Budget(
            self.budget.requests - 1, 0 if amount is None else self.budget.output - amount
        )
        self.work.eligible()
        data, error = parse(reply, phase, self.p)
        self.calls.append(dict(phase=phase, limit=limit, issue=error, **receipt))
        return data, error

    def result(self, op, reason, question=""):
        files = self.work.finish(op)
        return dict(
            id=self.uid,
            op=op,
            reason=reason,
            files=files,
            question=question,
            calls=self.calls,
            events=self.events,
            tools=self.work.metrics,
            remaining=self.budget.output,
        )


def common(g, p, tools, ask):
    """One model-generated intervention for all three independently sampled continuations."""
    with TemporaryDirectory(prefix="question-") as tmp:
        run = PathRun(g["id"], g["model"], p, tools, ask, tmp, Budget(1, T))
        data, error = run.propose("investigate", T // 4)
        if data:
            run.events.append(run.work.investigate(data))
        return run.result("prefix", error or "observed")


def branch(run, arm, shared):
    note = None
    prior = []
    if shared:
        if not shared["remaining"]:
            return run.result("hold", "prefix_unfunded")
        prior = shared["events"]
        for e in prior:
            check(
                e["version"] == digest(run.work.initial) and e["reference"] == run.work.source,
                "shared observation changed",
            )
    if arm in ("P", "F"):
        data, error = run.propose("note", T // 4, arm=arm)
        if data:
            note = {"note": data["note"]}
        elif error not in ("schema", "format", "length"):
            return run.result("hold", error)
    while run.budget.requests:
        view = history_view(arm, [*prior, *run.events]) if arm in ("H", "L", "S", "R") else note
        optional = bool(shared and run.budget.requests > 1)
        if optional:
            limit = T // 2
        elif arm == "R" and not run.events:
            limit = 3 * T // 4
        else:
            limit = run.budget.output
        data, error = run.propose("optional" if optional else "decision", limit, history=view)
        if not data:
            return run.result("hold", error)
        action = data["action"]
        if action == "ask":
            return run.result("ask", "clarify", data["content"])
        if action == "defer":
            return run.result("defer", "model_deferred")
        if action == "probe":
            check(optional, "probe was not offered")
            run.events.append(run.work.investigate(data))
            continue
        e = run.work.evaluate(data)
        run.events.append(e)
        if e["published"]:
            return run.result("submit", "committed")
        if not e["fixable"] or not run.budget.requests:
            return run.result("hold", "public_failure" if e["fixable"] else "unknown_check")
    raise Stop("invalid continuation")


def play(g, p, tools, ask):
    """The caller can supply a live book or an exact-path replay. No access to the scorer."""
    shared = common(g, p, tools, ask) if g["task"].startswith("b") else None
    rows = []
    for r in g["rows"]:
        budget = Budget(1 if r["arm"] in ("D", "K") else 2, shared["remaining"] if shared else T)
        with TemporaryDirectory(prefix="trial-") as tmp:
            run = PathRun(r["id"], g["model"], p, tools, ask, tmp, budget)
            try:
                rows.append(branch(run, r["arm"], shared))
            except TooLarge:
                rows.append(run.result("hold", "input_limit"))
    return dict(id=g["id"], shared=shared, rows=rows)


def paths(group):
    return ([group["shared"]] if group["shared"] else []) + group["rows"]


def replay(g, p, tools, old):
    table = {
        (path["id"], i): {k: c[k] for k in ("us", "reply", "request")}
        for path in paths(old)
        for i, c in enumerate(path["calls"])
    }
    new = play(g, p, tools, lambda uid, i, q: table.pop((uid, i)))
    check(not table and new["id"] == old["id"], "missing call")
    for live, recorded in zip(paths(new), paths(old), strict=True):
        for now, then in zip(live["tools"], recorded["tools"], strict=True):
            check(type(then["us"]) is int and then["us"] >= 0, "time drift")
            now["us"] = then["us"]
    check(new == old, "replay differs for " + g["id"])
    return new


def anonymous(schedule, groups):
    out = []
    for g, record in zip(schedule, groups, strict=True):
        check(g["id"] == record["id"], "wrong group")
        for row, r in zip(g["rows"], record["rows"], strict=True):
            check(row["id"] == r["id"], "wrong path")
            out.append(dict(task=g["task"], **{k: r[k] for k in ("id", "op", "files", "question")}))
    return sorted(out, key=lambda r: r["id"])
