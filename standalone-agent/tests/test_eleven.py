"""No real service calls. Check decision, commitment, runtime and budget boundaries."""
from __future__ import annotations

from dataclasses import replace
from itertools import product
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest

from checks.eleven.campaign import CAP, PRIMARY, schedule, Ledger
from checks.eleven.services import domains, reference
from deliberation.choice import Offer, Planner
from deliberation.dispatch import ordered, Request
from deliberation.loop import Forecast, investigate, observed, Task
from deliberation.proposals import request
from deliberation.session import Session
from deliberation.work import bodies
from discovery.record import digest, encode
from engineering.bridge import safe


def brute(matrix, weights, costs, money, ids, remaining):
    """List all affordable trees, including immediate stop at every node."""
    yield (max(weights[i] for i in ids), 0)
    for k in remaining:
        if costs[k] > money:
            continue
        choices = []
        for v in {matrix[i][k] for i in ids}:
            group = [i for i in ids if matrix[i][k] == v]
            choices.append(
                list(brute(matrix, weights, costs, money - costs[k], group, remaining - {k}))
            )
        for branch in product(*choices):
            yield sum(x for x, _ in branch), costs[k] * sum(weights[i] for i in ids) + sum(
                c for _, c in branch
            )


class Planning(unittest.TestCase):
    def test_exhaustive(self):
        weights = [4, 3, 2]
        costs = [1, 2, 1]
        for rest in product((0, 1), repeat=6):
            matrix = [(0, 0, 0), rest[:3], rest[3:]]
            offers = [Offer(i, c) for i, c in enumerate(costs)]
            p = Planner(offers, matrix, weights, [])
            for budget in range(1, 4):
                all_trees = brute(matrix, weights, costs, budget, range(3), set(range(3)))
                target = min(all_trees, key=lambda v: (-v[0], v[1]))
                move = p.select((0, 1, 2), [], budget, "dispute")
                ix = move["index"]
                opt = next((x for x in move["options"] if x["index"] == ix), None)
                actual = (opt["mass"], opt["spend"]) if opt else (4, 0)
                self.assertEqual(actual, target)

    def test_same_immediate_split_changes_with_future_cost(self):
        # Two cheap first questions reach the same leaves. One costs less on average.
        p = Planner(
            [Offer(i, c) for i, c in enumerate((1, 2, 1))],
            [(0, 1, 0), (0, 0, 1), (1, 0, 0)],
            [4, 3, 2],
            [],
        )
        self.assertEqual(p.select((0, 1, 2), [], 2, "decision")["index"], 2)
        self.assertEqual(p.select((0, 1, 2), [], 2, "decision")["options"][2]["mass"], 9)
        self.assertIsNone(p.select((0,), [], 2, "dispute")["index"])
        self.assertEqual(p.select((0,), [], 2, "decision")["why"], "challenge")
        self.assertIsNone(p.select((0,), [0, 2], 1, "decision")["index"])
        with self.assertRaises(ValueError):
            Offer("x", True)
        with self.assertRaises(ValueError):
            Planner([Offer(1), Offer(1)], [], [], [])


class Correction(unittest.TestCase):
    def setUp(self):
        self.task = Task(
            "test", tuple(dict(input=i, output=i) for i in range(3)), (Offer(5), Offer(6)), "old-v1"
        )
        self.known = tuple(observed(i) for i in range(3))
        self.slate = [
            Forecast("a", self.known, (observed(6), observed(6))),
            Forecast("b", self.known, (observed(5), observed(6))),
        ]

    def run_loop(self, lookup, rerun=None, emit=None, policy="decision"):
        def repeat(key, points):
            return [observed(0), observed(6)]

        return investigate(self.task, self.slate, policy, 2, lookup, rerun or repeat, emit)

    def test_predict_before_query_and_keep_witness(self):
        history = []

        def read(x):
            history.append(x)
            return "old-v1", x

        result = self.run_loop(read, emit=lambda event, payload: history.append(event))
        self.assertEqual(
            history, ["predict", 5, 0, 5, "observe", "predict", 6, 0, 6, "observe", "end"]
        )
        self.assertEqual(result["chosen"], "b")
        self.assertEqual(result["steps"][0]["withdrawn"], [0])
        self.assertEqual(result["evidence"][0], {"input": 5, "output": 5})
        self.assertEqual(result["lookups"], 6)

    def test_stale_unstable_failed_control_and_timeout(self):
        for why, seq in [
            ("stale_reference", [("other", 5)]),
            ("unstable_reference", [("old-v1", 5), ("old-v1", 0), ("old-v1", 6)]),
            ("failed_control", [("old-v1", 5), ("old-v1", 7), ("old-v1", 5)]),
            ("unavailable_reference", []),
        ]:

            def read(_):
                if not seq:
                    raise TimeoutError
                return seq.pop(0)

            r = self.run_loop(read)
            self.assertTrue(r["held"])
            self.assertEqual(r["remaining"], 1)
            self.assertEqual(r["reason"], why)
            self.assertEqual(r["live"], [0, 1])
            self.assertIsNone(r["chosen"])
        r = self.run_loop(lambda x: ("old-v1", x), lambda key, xs: [observed(0), observed(5)])
        self.assertEqual(r["reason"], "unstable_candidate")
        self.assertFalse(r["evidence"])

    def test_same_wrong_prediction_not_proof(self):
        self.slate = self.slate[:1]
        read = lambda x: ("old-v1", x)
        r = self.run_loop(read, policy="dispute")
        self.assertEqual(r["chosen"], "a")
        r = self.run_loop(read)
        self.assertIsNone(r["chosen"])
        self.assertEqual(len(r["evidence"]), 2)

    def test_data_drift_and_unknown_prediction(self):
        self.slate[0] = replace(self.slate[0], cells=({"error": "limit"}, observed(6)))
        self.assertEqual(self.run_loop(lambda x: ("old-v1", x))["reason"], "unknown_prediction")
        self.slate[0].public[0]["value"]["result"] = 42

        def read(x):
            self.task.public[2]["output"] = -1
            return self.task.source, x

        with self.assertRaisesRegex(ValueError, "basis changed"):
            self.run_loop(read)


class Dispatch(unittest.TestCase):
    def test_early_unique_and_ordered(self):
        started = Event()
        finished = Event()
        completed = []

        def jobs():
            yield Request("a", "ok")
            self.assertTrue(started.wait(2))
            yield Request("a", "ok")
            yield Request("b", "ok")

        def read(key):
            if key == "a":
                started.set()
                self.assertTrue(finished.wait(2))
            completed.append(key)
            finished.set()
            return Forecast(key, (), ())

        ordered_results = ordered(jobs(), lambda: "ok", read)
        self.assertEqual(completed, ["b", "a"])
        self.assertEqual([r.version for r in ordered_results], ["a", "b"])

    def test_block_writes_and_drift(self):
        for r in (Request("a", "old"), Request("a", "ok", "write")):
            with self.assertRaises(ValueError):
                ordered([r], lambda: "ok", lambda k: self.fail())
        version = ["ok"]

        def read(key):
            version[0] = "changed"
            return Forecast(key, (), ())

        with self.assertRaisesRegex(ValueError, "stale"):
            ordered([Request("a", "ok")], lambda: version[0], read)


class Study(unittest.TestCase):
    def test_hidden_inputs_and_hard_cap(self):
        self.assertEqual(sum(1 + int(spec["mode"] == 0) + 1 for _, _, spec in schedule()), CAP)
        for d in domains():
            d.validate()
            self.assertEqual(
                sum(reference(d.name, 0, x) != reference(d.name, 1, x) for x in d.menu), 4
            )
            self.assertEqual(request(d.task(0)), request(d.task(1)))
            for mode in (0, 1):
                for x in d.holdout:
                    with self.assertRaises(ValueError):
                        d.lookup(mode)(x)
                q = request(d.task(mode))
                self.assertTrue(safe(q))
                for x in d.menu + d.holdout:
                    self.assertNotIn(encode(x), q["input"][0]["content"])

    def test_shared_repair_slot_and_no_unpaid_repeat(self):
        class Fake:
            count = 0

            def ask(self, key, stage, index, q):
                self.count += 1
                return dict(
                    debit=dict(
                        contract=digest({}),
                        run=key,
                        stage=stage,
                        turn=index,
                        request=digest(q),
                        context=digest(""),
                        chars=0,
                        work=digest(q["input"]),
                    ),
                    reply={"error": "timeout"},
                )

        book = Fake()
        ledger = Ledger({}, book=book)
        d = next(domains())
        q = request(d.task(0), ["return 'a'"])
        for mode in (0, 1):
            for arm in PRIMARY:
                ledger.ask(d, mode, arm, q)
        self.assertEqual(book.count, 2)
        with self.assertRaises(ValueError):
            ledger.ask(d, 1, PRIMARY[0], q)
        ledger.calls = {str(k): {} for k in range(CAP)}
        with self.assertRaisesRegex(ValueError, "remaining"):
            ledger.ask(d, 0, "initial", q)
        self.assertFalse(bodies({"plan": {"op": "apply", "bodies": ["x"]}}))

    def test_js_repair_after_disproof_and_writer_loss(self):
        d = next(d for d in domains() if d.name == "bisect")

        def propose(op):
            return {
                "plan": {
                    "op": "propose",
                    "bodies": [f"return x.items.filter(n=>n{op}x.key).length"],
                }
            }

        # Ask directly about an equal value to guarantee a controlled failure.
        x = next(x for x in d.menu if x["key"] in x["items"])
        task = replace(d.task(0), offers=(Offer(x),))
        runner = Session(task, propose("<="))
        for cut in ("before", "after"):
            with TemporaryDirectory() as folder:
                r = runner.run(
                    "decision", 1, d.lookup(0), Path(folder), repair=lambda q: propose("<"), cut=cut
                )
                self.assertTrue(r["delivery"]["submitted"])
                self.assertTrue(r["decision"]["steps"][0]["retracted"])
                self.assertEqual(r["delivery"]["observations"], 4)
                ops = [a["plan"]["op"] for a in r["delivery"]["actions"]]
                self.assertEqual(ops, ["apply", "status", "retry" if cut == "before" else "verify"])
        with TemporaryDirectory() as folder:
            same = {
                "plan": {"op": "propose", "bodies": ["return x.items.filter(n=>n<=x.key).length;"]}
            }
            r = runner.run("decision", 1, d.lookup(0), Path(folder), repair=lambda q: same)
            self.assertIsNone(r["delivery"])
            self.assertFalse(r["repair"]["checks"][0]["passed"])
