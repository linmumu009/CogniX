"""Run model proposals in fresh copies. Replay supplies a receipt function instead of a network."""
from tempfile import TemporaryDirectory

from discovery.record import digest, load
from engineering.bridge import safe
from fieldtrial.contract import TooLarge
from fieldtrial.engine import Stop
from fieldtrial.workspace import Workspace
from minimal.core import Budget, entry
from .design import BATCH, T, MODELS, active, check, ident, mode
from .wire import investigate, parse, request


def spent(r, model, limit):
    reason = r.get("error", "")
    if reason in ("timeout", "transport") or (
        reason.startswith("http-") and reason not in ("http-401", "http-403")
    ):
        return None
    if reason not in ("", "length", "format", "incomplete") or r.get("reported") != model:
        raise Stop("instrument or deployment changed: " + reason)
    if not all(type(r.get(k)) is int and r[k] >= 0 for k in ("input", "output", "tokens", "items")):
        raise Stop("missing usage")
    if (
        r["tokens"] != r["input"] + r["output"]
        or not 0 <= r.get("cached", 0) <= r["input"]
        or not 0 <= r.get("reasoning", 0) <= r["output"]
    ):
        raise Stop("inconsistent usage")
    return r["output"]


def settings(block, records):
    """Decide only from calibration pairs. Do not interpret status 200 as an effort setting."""
    results = {}
    for m in MODELS:
        observed = {}
        for g, r in zip(block, records, strict=True):
            if g["model"] != m:
                continue
            check(g["rep"] == 0 and g["id"] == r["id"], "not independent calibration")
            [c] = r["calls"]
            [row] = r["rows"]
            observed[c["effort"], g["task"]] = (c["reply"], row["op"] == "submit")
        check(len(observed) == 8, "calibration size")

        def trials(e):
            return [observed[e, "k" + str(i)] for i in range(1, 3 if e == "low" else 4)]

        def metered(r):
            return (
                r.get("reported") == m
                and 0 < r.get("output", 0) <= 4096
                and (not r.get("error") or r["error"] in ("length", "format"))
            )

        check(
            sum(metered(r) for r, _ in trials("default")) >= 2, "calibration baseline unavailable"
        )

        # Direct zero usage or an explicit 'none' echo plus no reasoning items.
        def off(r):
            return (
                metered(r)
                and r.get("echo", "none") == "none"
                and r["items"] == 0
                and (r.get("reasoning") == 0 or ("reasoning" not in r and r.get("echo") == "none"))
            )

        def on(r):
            return metered(r) and r.get("reasoning", 0) > 0

        explicit = (
            all(off(r) for r, _ in trials("none")) and sum(on(r) for r, _ in trials("default")) >= 2
        )
        # Some deployments remove a counter when turned off. Require 3/3 matched
        # structural switches before retaining the request as an observed-output contrast.
        switch = all(on(r) and r["items"] > 0 for r, _ in trials("default")) and all(
            metered(r)
            and r.get("echo", "none") == "none"
            and not r["items"]
            and r.get("reasoning", 0) == 0
            and passed
            for r, passed in trials("none")
        )
        none_ok = explicit or switch
        low_ok = all(on(r) and r.get("echo") == "low" for r, _ in trials("low")) and all(
            on(r) and r.get("echo") not in ("none", "low") for r, _ in trials("default")[:2]
        )
        ok = {e: sum(pass_ for _, pass_ in trials(e)) for e in ("default", "none", "low")}
        alt = "none" if none_ok else "low" if low_ok else ""
        results[m] = dict(
            alternate=alt,
            investigation=alt if alt and ok[alt] >= 2 else "default",
            public_pass=ok,
            none_evidence="direct" if explicit else "item-switch" if switch else "unverified",
            verified_low=low_ok,
        )
    return results


class Group:
    def __init__(self, g, case, gate, ask):
        self.g, self.case, self.gate, self.ask = g, case, gate, ask
        self.calls = []
        self.memo = {}

    def use(self, row, phase, limit, work, log=None):
        g = self.g
        arm = row["arm"]
        effort = mode(g, arm, self.gate)
        work.eligible()
        check(
            entry(work.t, Budget(1, row["remaining"]), work_cap=limit).action == "work",
            "permission",
        )
        q = request(self.case, phase, effort, limit, typed=arm == "S", files=work.current, log=log)
        key = (phase, "same" if arm in ("U", "E") else arm, digest(q))
        # U and E are one physical sample for as long as all model-visible material agrees.
        if key not in self.memo:
            turn = (
                0
                if phase == "open"
                else int(any(self.calls[j]["phase"] != "open" for j in row["calls"]))
            )
            uid = ident(g["id"], arm, "start" if phase == "open" else "answer")
            receipt = self.ask(uid, turn, q)
            check(
                set(receipt) == {"request", "reply", "us"}
                and receipt["request"] == key[-1]
                and type(receipt["us"]) is int
                and receipt["us"] >= 0
                and safe(receipt),
                "receipt mismatch",
            )
            reply = receipt["reply"]
            if (
                reply == {"error": "bridge"}
                and dict(uid=uid, turn=turn, model=g["model"], task=g["task"], **receipt)
                in load(BATCH / "interruption.json")["lost"]
            ):
                # These two exact, already charged startup failures are terminal.
                amount = None
            else:
                amount = spent(reply, g["model"], limit)
            data, error = parse(reply, phase, self.case, arm == "S")
            if amount is None or amount > limit:
                data, error = None, reply.get("error", "over_cap") if amount is None else "over_cap"
            call = dict(
                uid=uid, turn=turn, phase=phase, effort=effort, limit=limit, issue=error, **receipt
            )
            self.memo[key] = (len(self.calls), amount, data, error)
            self.calls.append(call)
        idx, amount, data, error = self.memo[key]
        check(idx not in row["calls"], "cycle")
        row["calls"].append(idx)
        row["remaining"] = (
            max(0, row["remaining"] - amount) if amount is not None and amount <= limit else 0
        )
        work.eligible()
        return data, error

    def play(self, spec, folder):
        g, case = self.g, self.case
        arm = spec["arm"]
        work = Workspace(folder, spec["id"], case.public, case.tools)
        k = g["task"][0]
        hist = case.historical
        allowance = 4096 if k == "k" else hist["remaining"] if hist else T
        row = dict(**spec, remaining=allowance, calls=[], events=[], tools=work.metrics)

        def finish(op, why, question=""):
            return dict(**row, op=op, reason=why, question=question, files=work.finish(op))

        def measure(data):
            e = investigate(work, case, data, strict=arm != "U", typed=arm == "S")
            row["events"].append(e)
            return e

        try:
            if hist:
                e = measure(hist["assistant"])
                check(
                    e["version"] == hist["version"] and e["reference"] == hist["reference"],
                    "historical scope changed",
                )
                if arm == "U":
                    check(e["receipts"] == hist["receipts"], "historical readings changed")
            elif k == "b":
                data, error = self.use(row, "open", T // 4, work)
                if data:
                    measure(data)
                elif not row["remaining"]:
                    return finish("hold", error)
            for turn in range(1 if k == "k" else 2):
                if row["remaining"] < 16:
                    return finish("hold", "no_budget")
                phase = "choice" if case.tools and not turn else "decision"
                limit = row["remaining"]
                if phase == "choice":
                    limit = min(T // 2, limit)
                if k == "a" and arm.endswith("R") and not turn:
                    limit = 3 * T // 4
                log = [
                    {key: e[key] for key in ("kind", "assistant", "receipts")}
                    for e in row["events"]
                ]
                data, error = self.use(row, phase, limit, work, log or None)
                if not data:
                    return finish("hold", error)
                op = data["action"]
                if op == "probe":
                    check(phase == "choice", "probe not offered")
                    measure(data)
                    continue
                if op == "ask":
                    return finish("ask", "clarify", data["content"])
                if op == "defer":
                    return finish("defer", "model_deferred")
                e = work.evaluate(data)
                row["events"].append(e)
                if e["published"]:
                    return finish("submit", "committed")
                if not e["fixable"]:
                    return finish("hold", "unknown_check")
            return finish("hold", "public_failure")
        except TooLarge:
            return finish("hold", "input_limit")

    def run(self):
        rows = []
        for spec in active(self.g, self.gate):
            with TemporaryDirectory(prefix="act-") as folder:
                rows.append(self.play(spec, folder))
        keys = {(c["uid"], c["turn"]) for c in self.calls}
        check(len(keys) == len(self.calls), "duplicate payment")
        return dict(id=self.g["id"], rows=rows, calls=self.calls)


def replay(g, case, gate, old):
    pending = {(c["uid"], c["turn"]): c for c in old["calls"]}

    def archived(uid, turn, q):
        x = pending.pop((uid, turn))
        return {k: x[k] for k in ("us", "request", "reply")}

    new = Group(g, case, gate, archived).run()
    for row, prior in zip(new["rows"], old["rows"], strict=True):
        for metric, m in zip(row["tools"], prior["tools"], strict=True):
            check(type(m["us"]) is int and m["us"] >= 0, "bad execution clock")
            metric["us"] = m["us"]
    check(not pending and new == old, "replay mismatch " + g["id"])
    return new


def anonymous(groups, records):
    masked = []
    for g, r in zip(groups, records, strict=True):
        check(g["id"] == r["id"], "wrong group")
        for row in r["rows"]:
            masked.append(
                dict(task=g["task"], **{k: row[k] for k in ("id", "op", "files", "question")})
            )
    check(len({x["id"] for x in masked}) == len(masked), "duplicate result")
    return sorted(masked, key=lambda x: x["id"])
