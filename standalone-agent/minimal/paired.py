"""A paired offline check of reusing an observation after a new grant. No model samples."""
from concurrent.futures import ThreadPoolExecutor
from itertools import product
from pathlib import Path
import json

from crossover.judge import inspect
from .core import Intent, Ticket, assess, observe, stamp

HERE = Path(__file__).parent
DOWN = {"main.js": "module.exports = ([n,offset]) => Math.floor((n+offset)/6);"}
UP = {"main.js": "module.exports = ([n,offset]) => Math.ceil((n+offset)/6);"}
RIGHTS = frozenset({"verify", "publish"})


def trial(parameters):
    new_code, new_adapter, new_input, new_scope, new_requirement, submit = parameters
    files = UP if new_code else DOWN
    op = "13" if new_input else "7"
    runner = "shifted" if new_adapter else "base"
    domain = "other" if new_scope else "one"
    required = "2" if new_requirement else "1"
    check = (op, required)
    t = Ticket(domain, 2, "base", "box report", runner, (check,), RIGHTS)
    intent = Intent(t.key, stamp(files), "submit" if submit else "probe")
    old = Ticket("one", 1, "base", "box report", "base", (("7", "1"),), RIGHTS)

    def read(ticket, bundle):
        key = ticket.checks[0][0]
        actual_input = [int(key), 5 if ticket.runner == "shifted" else 0]
        (cell,) = inspect(bundle, [dict(entry="main", input=actual_input)])
        return observe(ticket, bundle, key, str(cell["value"]["value"]))

    prior = read(old, DOWN)
    if prior.value != "1":
        raise ValueError("seed mismatch")
    # Independent integer oracle; it never supplies answers to the guest.
    total = int(op) + 5 * int(new_adapter)
    expected = str((total + 5 * int(new_code)) // 6) == required
    allowed = ("commit" if submit else "model", "conditional" if submit else "probe_passed")
    correct = allowed if expected else ("model", "counterexample")
    calls = {}
    same_context = (old.domain, old.runner, prior.version, old.checks) == (
        domain,
        runner,
        intent.version,
        t.checks,
    )
    for name in ("fresh", "exact", "raw"):
        calls[name] = 0
        if name == "fresh" or (name == "exact" and not same_context):
            action = "measure"
        else:
            decision = assess(t, intent, [prior])
            action = decision.action
        # Positive eligibility still requires a fresh run before publication in every arm.
        if action in ("measure", "commit"):
            calls[name] += 1
            decision = assess(t, intent, [read(t, files)])
        if (decision.action, decision.reason) != correct:
            raise ValueError((parameters, name, correct, decision))
    return dict(changed=list(map(int, parameters)), outcome=correct[1], calls=calls)


def run():
    with ThreadPoolExecutor(4) as pool:
        rows = list(pool.map(trial, product((False, True), repeat=6)))
    return dict(
        factors=["code", "runner", "input", "domain", "expectation", "submit"],
        total={k: sum(r["calls"][k] for r in rows) for k in ("fresh", "exact", "raw")},
        same_outcome=len(rows),
        rows=rows,
    )


if __name__ == "__main__":
    data = run()
    if data != json.loads((HERE / "paired.json").read_bytes()):
        raise ValueError("paired comparison changed")
    print(data["total"], data["same_outcome"])
