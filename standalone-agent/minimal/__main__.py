"""Run a pair of controlled worlds. Scripted proposals only. No live model or current project."""
from collections import Counter
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory

from crossover.judge import inspect
from .core import Budget, Sample, Ticket, encode, observe, stamp
from .loop import Reply, run
from .store import Copy

START = {"main.js": "module.exports = n => n;"}
DOWN = {"main.js": "module.exports = n => Math.floor(n/6);"}
UP = {"main.js": "module.exports = n => Math.ceil(n/6);"}
NEAREST = {"main.js": "module.exports = n => Math.floor((n+3)/6);"}
PUBLIC = (("0", "0"), ("6", "1"), ("12", "2"))


def script(query, ignore=False):
    """Identical policy in both worlds. Receives only Frame. No oracle, hidden test or outcome."""

    def propose(frame):
        if query and not frame.feedback:
            return Reply("lookup", text=query)
        draft = DOWN
        if frame.feedback and not ignore:
            n, y = map(int, frame.feedback.details)
            if y > n // 6:
                draft = UP
        return Reply("submit", dict(draft))

    return propose


def measure(t, files, ops):
    tests = [dict(entry="main", input=int(op)) for op in ops]
    cells = inspect(files, tests)
    return [
        observe(t, files, op, encode(c["value"]["value"]) if "value" in c else None)
        for op, c in zip(ops, cells, strict=True)
    ]


def discriminate(hypotheses):
    """An offline comparator, not a mandatory step. No access to the reference or audit inputs."""
    inputs = tuple(map(str, range(31)))
    # Hypotheses are supplied by the designer. Predictions are actually executed in isolation.
    tests = [dict(entry="main", input=int(x)) for x in inputs]
    tables = []
    for files in hypotheses:
        predictions = [encode(c["value"]["value"]) for c in inspect(files, tests)]
        tables.append((files, dict(zip(inputs, predictions, strict=True))))

    def propose(frame):
        clues = frame.checks + frame.advice
        kept = [(f, p) for f, p in tables if all(p[x] == y for x, y in clues)]
        if len(kept) == 1:
            return Reply("submit", dict(kept[0][0]))
        if frame.remaining_calls > 1:
            for x in inputs:
                if len({p[x] for _, p in kept}) > 1:
                    return Reply("lookup", text=x)
        return Reply("defer")

    return propose


def experiment(world, query="", *, retain=True, ignore=False, policy=None):
    def service(n):
        whole, remainder = divmod(n, 6)
        return whole + int(remainder >= {"full": 6, "started": 1, "nearest": 3}[world])

    def lookup(t, op):
        if not op.isdecimal() or str(int(op)) != op or not 0 <= int(op) <= 60:
            raise ValueError("outside this API")
        return Sample(t.key, t.reference, op, str(service(int(op))))

    rights = {"model", "verify", "publish", "lookup"}
    if retain:
        rights.add("retain")
    # Each world has its own database. The visible role and contract are identical.
    t = Ticket(
        "packages",
        1,
        stamp(START),
        "Match the old report for six-item boxes.",
        "guest-v1",
        PUBLIC,
        frozenset(rights),
        reference="report-v1",
    )
    with TemporaryDirectory() as tmp:
        db = Copy.start(Path(tmp) / "workspace.db", t, START)
        budget = Budget(3, 18432) if policy else Budget(2, 12288)
        result = run(db, policy or script(query, ignore), measure, budget, lookup=lookup)
        final, files, _ = db.read()
        submitted = result.last.action == "done"
        if submitted:
            # Only the independent auditor sees these non-multiples.
            audit = measure(final, files, ("31", "37", "46", "59"))
            outcome = "ok" if all(f.value == str(service(int(f.op))) for f in audit) else "wrong"
        else:
            if files != START or result.last.reason not in ("counterexample", "model_requested"):
                raise ValueError("unexpected stop")
            outcome = "blocked"
        return dict(
            outcome=outcome,
            requests=budget.requests - result.remaining.requests,
            queries=[s.details[0] for s in result.log if s.reason == "observation"],
            checks=len(final.checks),
            terminal=result.last.reason,
        )


def examples():
    for name, params in [
        ("direct", {}),
        ("redundant", dict(query="18")),
        ("informative", dict(query="7")),
        ("ignore_advice", dict(query="7", retain=False, ignore=True)),
        ("ignore_binding", dict(query="7", ignore=True)),
    ]:
        yield name, [experiment(world, **params) for world in ("full", "started")]


def challenge():
    for candidates in ((DOWN, UP), (DOWN, UP, NEAREST)):
        policy = discriminate(candidates)
        yield len(candidates), [
            experiment(k, policy=policy) for k in ("full", "started", "nearest")
        ]


def advisory():
    """Ablation of advisory history for a stateless proposer using a fixed set of candidates."""
    policy = discriminate((DOWN, UP, NEAREST))
    for remember in (False, True):

        def propose(frame):
            return policy(frame if remember else replace(frame, advice=()))

        yield remember, [
            experiment(world, retain=False, policy=propose)
            for world in ("full", "started", "nearest")
        ]


if __name__ == "__main__":
    print("离线演示 · 提案由脚本提供 · 单位为两个受控情境")
    for name, rows in examples():
        c = Counter(r["outcome"] for r in rows)
        print(
            f"{name:16} 合格 {c['ok']}  误交 {c['wrong']}  拦截 {c['blocked']}  "
            f"脚本回合 {sum(r['requests'] for r in rows)}"
        )
    print("追加第三种取整规则 · 由脚本从 0 到 30 自动选择区分输入")
    for n, rows in challenge():
        print(f"{n} 个候选", [(r["queries"], r["outcome"]) for r in rows])
    print("只读参考 · 三个公开要求保持不变 · 对照脚本是否使用跨回合的参考记录")
    for remember, rows in advisory():
        print("保留" if remember else "遮蔽", [(r["queries"], r["outcome"]) for r in rows])
