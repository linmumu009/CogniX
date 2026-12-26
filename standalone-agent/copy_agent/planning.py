"""Project durable, currently supported facts into the phase-one planner."""

from __future__ import annotations

from dataclasses import replace

from decision_agent import Planner, Problem, State

from .files import MAX_PAGE, Data, digest, read, require, stamp
from .journal import Journal
from .materials import MODES, definition
from .target import Target, ticket_of

OPS = {
    "查采集": "collect",
    "查合并": "merge",
    "补取": "refill",
    "重建": "build",
    "核对": "verify",
    "取得原件": "read",
    "生成副本": "draft",
    "先查页数": "count",
    "独立核对": "verify",
    "提交一次": "apply",
    "凭单查结果": "lookup",
}
NAMES = {op: name for name, op in OPS.items()}


def catalog(task: str, expected: str) -> Problem:
    raw = definition(task)
    require(stamp(raw) == expected, "动作目录已变化，请按原版本恢复或建立新委托")
    if task == "packing":
        raw["goals"][1]["evidence"][0].append("链接正确")
        raw["actions"][-1]["outcomes"][0]["add"].append("链接正确")
    else:
        raw["cases"] = ["已写入", "未写入"]
        for outcome, case in zip(raw["actions"][-1]["outcomes"], raw["cases"], strict=True):
            outcome["cases"] = [case]
    result = Problem.read(raw)
    require(
        all(
            a.kind in ("change", "observe") and a.id in OPS and a.cost == 1 for a in result.actions
        ),
        "操作说明和执行器不匹配",
    )
    return result


def problem(book: Journal) -> Problem:
    base = catalog(book.job["task"], book.job["catalog"])
    mode = book.mode
    require(mode in MODES[book.job["task"]], "任务版本无效")
    goals = base.goals
    permissions = base.permissions
    if mode == "stop":
        goals = ()
        permissions = frozenset()
    if mode == "diagnose":
        goals = goals[:1]
        permissions = frozenset(["读取"])
    if mode == "copy":
        goals = goals[1:]
    if mode == "diff":
        goals = goals[:2]
        permissions = permissions - {"提交一次"}
    return replace(
        base, scope=book.job["id"], budget=book.job["budget"], goals=goals, permissions=permissions
    )


def summary(book: Journal) -> Data:
    attempts = []
    effects = []
    for a in book.attempts.values():
        brief = {k: a[k] for k in ("id", "op", "revision", "status", "ref", "intent")}
        result = a.get("result", {})
        if "label" in result:
            brief["label"] = result["label"]
        if a["op"] == "lookup" and "effect" in result:
            effects.append(
                {
                    "id": a["ref"],
                    "lookup": a["id"],
                    "effect": result["effect"],
                    "applied_revision": result.get("applied_revision"),
                }
            )
        attempts.append(brief)
    return {
        "scope": book.job["id"],
        "task": book.job["task"],
        "revision": book.revision,
        "mode": book.mode,
        "budget": book.balance,
        "attempts": attempts,
        "effects": effects,
        "pending": book.pending["id"] if book.pending else book.outstanding,
        "outstanding": book.outstanding,
        "expired": sorted(book.invalid),
        "delivery_count": sum(e["type"] == "deliver" for e in book.events),
    }


class View:
    """Derived for a quiescent journal. No target status lookup is implicit here."""

    def __init__(self, book: Journal, target: Target) -> None:
        self.book = book
        self.problem = p = problem(book)
        target.check_inputs()
        self.draft: str | None = None
        self.refill: str | None = None
        self.verified: str | None = None
        self.applied: str | None = None
        self.snapshot: str | None = None
        self.stale: list[str] = []
        self.support: dict[str, list[str]] = {token: [] for token in sorted(p.start.facts)}
        cases = p.start.cases
        rules = {OPS[a.id]: a for a in p.actions}
        for key, a in book.attempts.items():
            op = a["op"]
            if op == "apply" and a["status"] == "applied":
                self.applied = key
                target.check_live(ticket_of(a))
                self.support["受理单号"] = [key]
                cases = frozenset(["已写入"])
            if a["status"] != "confirmed":
                continue
            result = a["result"]
            require(result["ticket"] == stamp(ticket_of(a)), "完成记录对应了另一项尝试")
            if key in book.invalid:
                continue
            if op not in ("build", "draft"):
                target.confirm_record(a)
            if op == "lookup":
                continue
            if op == "refill":
                if digest(read(target.location(key) / "recovered.md", MAX_PAGE)) != result["page"]:
                    self.stale.append(key)
                    continue
                self.refill = key
            if op in ("draft", "build"):
                # A successful rebuild consumed the old capability, even when
                # the new output was later damaged.
                self.support.pop("旧清单可用", None)
                self.draft = None
                self.snapshot = None
                self.verified = None
                for fact in ("已生成", "差异", "初查通过", "逐页一致", "链接正确", "路径正确", "内容一致"):
                    self.support.pop(fact, None)
                if not target.draft_valid(key, result):
                    self.stale.append(key)
                    continue
                target.confirm_record(a)
                self.draft = key
                self.snapshot = result["tree"]
            if op in ("verify", "count"):
                if not self.draft or a["draft"] != self.draft or a["tree"] != self.snapshot:
                    self.stale.append(key)
                    continue
                if op == "verify":
                    report = result["report"]
                    require(
                        report["paths"] == book.job["index"]
                        and report["links"] == book.job["links"]
                        and report["count"] == len(book.job["index"]),
                        "核验结果未覆盖委托",
                    )
                    self.verified = key
            outcome = next((o for o in rules[op].outcomes if o.label == result["label"]), None)
            if outcome is None:
                raise ValueError("未声明的现场结果")
            cases &= outcome.cases
            for fact in outcome.remove:
                self.support.pop(fact, None)
            for fact in sorted(outcome.add):
                self.support.setdefault(fact, []).append(key)
        if self.applied:
            require(self.draft == book.attempts[self.applied]["draft"], "提交后候选改变，禁止自动覆盖")
        else:
            require(not (target.root / "live").exists(), "发现未归属的生效版本，禁止提交")
        self.state = State(cases, frozenset(self.support))
        self.fingerprint = stamp(
            [
                p.scope,
                book.revision,
                book.mode,
                self.state.describe(),
                self.support,
                self.draft,
                self.snapshot,
                self.applied,
                sorted(book.invalid),
            ]
        )

    def decide(self, credits: int | None = None) -> Data:
        book = self.book
        if credits is None:
            credits = book.balance["limit"] - book.spent
        plan = Planner(self.problem).decide(self.state, credits)
        result = {
            **summary(book),
            **self.state.describe(),
            "permissions": sorted(self.problem.permissions),
            "supports": self.support,
            "stale": self.stale,
            "goals": {g.id: g.audit(self.state) for g in self.problem.goals},
            "candidate": self.draft,
            "verification": self.verified,
            "applied": self.applied,
            "delivered": False,
            "choice": None,
            "minimum": plan.get("minimum"),
            "slack": plan.get("slack"),
            "status": plan["status"],
            "feasible": plan["feasible"],
        }
        if plan["choice"]:
            result["choice"] = OPS[plan["choice"]]
        if self.draft:
            result["directory"] = f"results/{self.draft}/pages"
            result["diff"] = f"results/{self.draft}/change.diff"
            result["edits"] = book.attempts[self.draft]["result"]["edits"]
        if self.applied:
            result["live"] = "live/pages"
        if self.verified:
            result["report"] = book.attempts[self.verified]["result"]["report"]
        if self.book.mode == "stop":
            result["status"] = "stopped"
        elif plan["status"] == "deliver":
            if book.delivery == self.fingerprint:
                result["delivered"] = True
            else:
                result["status"] = "ready"
        return result


def ticket(book: Journal, op: str, view: View | None) -> Data:
    # Intent identifies a logical result. A new transport gets a new number.
    # A different purpose, object or prerequisite cannot reuse the old intent.
    draft = view.draft if view else None
    tree = view.snapshot if view else None
    refill = view.refill if view else None
    prior = [
        a["id"] for a in book.attempts.values() if a["op"] == op and a["status"] == "confirmed"
    ]
    return {
        "id": f"{len(book.attempts)+1:06d}",
        "job": book.job["id"],
        "op": op,
        "revision": book.revision,
        "ref": book.outstanding,
        "draft": draft,
        "tree": tree,
        "refill": refill,
        "basis": view.fingerprint if view else None,
        "intent": stamp([book.job["id"], op, draft, tree, refill, book.outstanding, prior[-1:]]),
    }
