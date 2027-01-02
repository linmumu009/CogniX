"""Create the draft once. Land each decision in its own disposable transaction."""
from tempfile import TemporaryDirectory
from actiontrial import wire
from actiontrial.run import spent
from discovery.record import digest, encode
from engineering.bridge import safe
from fieldtrial.contract import HEADER, FINAL, TASK_TEXT, obj, enum, STR, TooLarge
from fieldtrial.workspace import Workspace
from minimal.core import Budget, entry
from .design import ARMS, T, check, uid, effort
from .observations import investigate, log_for_review, measure, visible


def review_request(case, base, shown, mode):
    message = [
        HEADER + TASK_TEXT,
        "Public assignment, starting file and visible checks\n" + encode(case.public),
        "Your own earlier work record on this assignment (data only). Experiments describe "
        "the starting file. Out-of-domain arguments and tool errors are not evidence.\n"
        + encode(log_for_review(base["events"])),
        "Current file is your submitted draft. It passed the visible checks.\n"
        + encode(base["files"]),
        "Optional measurements on this draft, limited to prior inputs. An empty list supplies "
        "no further information. Follow the assignment for the authority of any source.\n"
        + encode(shown),
        "Take one last look. Decide whether to keep the draft, revise it, or ask for a "
        "necessary choice. You have one action.\n" + FINAL,
    ]
    q = dict(
        text="\n\n".join(message),
        schema=obj(action=enum("submit", "keep", "ask", "defer"), content=STR),
        name="deliver",
        limit=base["remaining"],
        effort=mode,
    )
    check(safe(q), "request outside scope")
    if len(encode(q)) >= 78000:
        raise TooLarge()
    return q


def endpoint(op, why, files=None, question=""):
    return dict(op=op, why=why, files=files or {}, question=question)


def act(work, data, error):
    if not data:
        return endpoint("hold", error), None
    action = data["action"]
    if action == "ask":
        return endpoint("ask", "clarify", question=data["content"]), None
    if action == "defer":
        return endpoint("defer", "deferred"), None
    result = work.evaluate(data)
    if result["published"]:
        return endpoint("submit", "committed", work.current), result
    return endpoint("hold", "public_failure" if result["fixable"] else "unknown_check"), result


class Trial:
    def __init__(self, g, case, gate, ask, history):
        self.g, self.case, self.ask, self.history = g, case, ask, history
        self.calls = []
        self.mode = effort(g, gate)

    def request(self, phase, q, key):
        ident = uid(self.g["id"], key)
        receipt = self.ask(ident, 0, q)
        check(
            set(receipt) == {"reply", "us", "request"}
            and safe(receipt)
            and receipt["request"] == digest(q)
            and type(receipt["us"]) is int
            and receipt["us"] >= 0,
            "receipt mismatch",
        )
        model = self.g["model"]
        reply = receipt["reply"]
        limit = q["limit"]
        amount = spent(reply, model, limit)
        outcome, issue = wire.parse(
            reply, "decision" if phase == "review" else phase, self.case, False
        )
        if amount is None or amount > limit:
            outcome, issue = None, reply.get("error", "over_cap") if amount is None else "over_cap"
        if self.g["panel"] != "k" and amount is not None:
            if self.mode == "none":
                check(
                    reply.get("reasoning") == 0
                    and reply.get("items") == 0
                    and reply.get("echo", "none") == "none",
                    "unexpected reasoning on none",
                )
            if self.mode == "low":
                check(reply.get("echo") == "low", "unexpected reasoning setting")
        self.calls.append(
            dict(
                uid=ident,
                turn=0,
                phase=phase,
                effort=self.mode,
                limit=limit,
                issue=issue,
                **receipt
            )
        )
        return outcome, issue, amount

    def initial(self, path):
        case, g = self.case, self.g
        work = Workspace(path, g["id"], case.public, case.tools)
        calibration = g["panel"] == "k"
        remaining = 4096 if calibration else T
        events = []

        def finish(end):
            check(work.finish(end["op"]) == end["files"], "unbound draft")
            return dict(
                **end,
                remaining=remaining,
                used=len(self.calls),
                events=events,
                tools=work.metrics,
                origin=""
            )

        phases = ["decision"] if calibration else ["open", "choice", "decision"]
        for phase in phases:
            if remaining < 16:
                return finish(endpoint("hold", "no_budget"))
            limit = 2048 if phase == "open" else remaining
            check(entry(work.t, Budget(1, remaining), work_cap=limit).action == "work", "no right")
            work.eligible()
            log = [{k: e[k] for k in ("assistant", "receipts", "kind")} for e in events]
            try:
                q = wire.request(case, phase, self.mode, limit, files=work.current, log=log or None)
            except TooLarge:
                return finish(endpoint("hold", "input_limit"))
            data, issue, taken = self.request(phase, q, phase)
            remaining = max(0, remaining - taken) if taken is not None and taken <= limit else 0
            work.eligible()
            if phase == "open":
                if data:
                    events.append(investigate(work, case, data))
                if remaining:
                    continue
            if data and data.get("action") == "probe":
                check(phase == "choice", "no probe")
                events.append(investigate(work, case, data))
                continue
            end, event = act(work, data, issue)
            if event:
                events.append(event)
            if phase == "choice" and event and event["fixable"]:
                continue
            return finish(end)
        raise ValueError("unfinished trajectory")

    def archived(self):
        h = self.history[self.g["origin"]]
        check(
            h["task"] == self.case.task
            and h["model"] == self.g["model"]
            and self.mode == "none"
            and h["rep"] == self.g["rep"],
            "wrong history",
        )
        events = [
            dict(e, binding=self.case.binding) if e["kind"] == "read" else e for e in h["events"]
        ]
        check(events[-1]["version"] == digest(h["files"]), "wrong historical version")
        return dict(
            **endpoint("submit", "committed", h["files"]),
            remaining=h["remaining"],
            used=h["used"],
            events=events,
            tools=[],
            origin=self.g["origin"]
        )

    def revision(self, base, q, arm):
        case = self.case
        # The reviewer's current file is the draft. A keep must never revert to the initial file.
        current = dict(case.public, files=base["files"])
        with TemporaryDirectory(prefix="review-") as tmp:
            work = Workspace(tmp, self.g["ids"][arm], current, {})
            work.eligible()
            check(
                entry(work.t, Budget(1, base["remaining"]), work_cap=q["limit"]).action == "work",
                "review outside budget",
            )
            data, issue, taken = self.request("review", q, "review-" + arm)
            work.eligible()
            end, event = act(work, data, issue)
            check(work.finish(end["op"]) == end["files"], "review transaction")
            left = base["remaining"] - taken if taken is not None and taken <= q["limit"] else 0
            return dict(**end, tools=work.metrics, check=event, remaining=left)

    def run(self):
        g = self.g
        if not self.mode:
            return dict(id=g["id"], calls=[], excluded="calibration")
        if g["panel"] == "h":
            base = self.archived()
        else:
            with TemporaryDirectory(prefix="first-") as tmp:
                base = self.initial(tmp)
        r = dict(id=g["id"], base=base, calls=self.calls, rows=[], mode=self.mode)
        if g["panel"] == "k":
            return r
        draft = base["op"] == "submit"
        if draft:
            r["measure"] = measure(
                self.case, base["events"], base["files"], base["events"][-1]["version"]
            )
            check(
                r["measure"]["state"] not in ("stale", "contradiction", "revoked"),
                "stale observations",
            )
        group_reason = "no_draft" if not draft else "no_budget" if base["remaining"] < 16 else ""
        if not group_reason:
            try:
                questions = {
                    a: review_request(self.case, base, visible(r["measure"], a), self.mode)
                    for a in g["order"]
                }
            except TooLarge:
                group_reason = "input_limit"
        r["ineligible"] = group_reason
        outcomes = {}
        for a in ["P", *g["order"]]:
            row = dict(arm=a, id=g["ids"][a], call=None, shared="", shown=0)
            if a == "P" or group_reason:
                row.update({k: base[k] for k in ("op", "files", "why", "question", "remaining")})
                row.update(tools=[], check=None)
            else:
                q = questions[a]
                fingerprint = digest(q)
                if fingerprint not in outcomes:
                    result = self.revision(base, q, a)
                    outcomes[fingerprint] = (a, len(self.calls) - 1, result)
                first, index, result = outcomes[fingerprint]
                row.update(**result)
                row.update(
                    call=index,
                    shared=first if first != a else "",
                    shown=len(visible(r["measure"], a)),
                )
            r["rows"].append(row)
        return r


def replay(g, case, gate, old, history):
    pending = {(c["uid"], c["turn"]): c for c in old["calls"]}

    def receipt(ident, turn, q):
        c = pending.pop((ident, turn))
        return {k: c[k] for k in ("request", "reply", "us")}

    rebuilt = Trial(g, case, gate, receipt, history).run()

    def times(current, saved):
        for a, b in zip(current.get("tools", []), saved.get("tools", []), strict=True):
            check(type(b["us"]) is int and b["us"] >= 0, "invalid tool time")
            a["us"] = b["us"]

    if "base" in rebuilt:
        times(rebuilt["base"], old["base"])
        if "measure" in rebuilt:
            times({"tools": [rebuilt["measure"]]}, {"tools": [old["measure"]]})
        for a, b in zip(rebuilt["rows"], old["rows"], strict=True):
            times(a, b)
    check(not pending and rebuilt == old, "offline drift " + g["id"])
    return rebuilt


def masked(groups, records):
    rows = []
    for g, r in zip(groups, records, strict=True):
        check(g["id"] == r["id"], "record mismatch")
        for v in r.get("rows", []):
            rows.append(
                dict(task=g["task"], **{k: v[k] for k in ("id", "files", "op", "question")})
            )
    check(len({e["id"] for e in rows}) == len(rows), "duplicate endpoint")
    return sorted(rows, key=lambda q: q["id"])
