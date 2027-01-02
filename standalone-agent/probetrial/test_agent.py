from dataclasses import replace
from unittest import TestCase

from .agent import Agent, Grant, decision, reading
from .machine import Machine, program

SCHEMA = {"type": "integer", "minimum": -6, "maximum": 8}


def four(a, b, c, d):
    return [{"value": v} for v in [a, b, c, d]]


class Fake:
    bindings = ("candidate", "correct")

    def __init__(self, answer=None, move=False):
        self.calls = 0
        self.answer = answer
        self.move = move

    def compare(self, x):
        if self.move:
            self.bindings = ("other", "correct")
        self.calls += 4
        return [[v, 0] for v in (self.answer if self.answer else four(x, x, x, x))]


def new(engine, **kwargs):
    grant = Grant("owner", "contract", engine.bindings)
    return Agent(SCHEMA, [1], [2], replace(grant, **kwargs), engine)


class Controls(TestCase):
    def test_type_and_repeat(self):
        for a, b in [(False, 0), (None, False), (0, ""), ([], {})]:
            self.assertEqual(reading(four(a, b, b, a)), "conflict")
            self.assertEqual(reading(four(a, b, a, a)), "unknown")
            self.assertEqual(reading(four(b, b, b, b)), "same")

    def test_invalid_authority_cannot_consume_probe_budget(self):
        for data, want in [
            ({"owner": None}, "clarify"),
            ({"current": False}, "rebind"),
            ({"binding": ("v2", "correct")}, "rebind"),
            ({"authoritative": False}, "investigate"),
            ({"disputed": True}, "investigate"),
        ]:
            m = Fake(four(1, 2, 2, 1))
            self.assertEqual(new(m, **data).check_draft()["decision"], want)
            self.assertEqual(m.calls, 0)

    def test_replacement_during_a_check_is_not_evidence(self):
        m = Fake(four(0, 1, 1, 0), move=True)
        out = new(m).check_draft()
        self.assertEqual((m.calls, out["decision"], out["cells"]), (4, "rebind", []))

    def test_changed_contract_cannot_recycle_prefix(self):
        m = Fake()
        a = new(m)
        a.begin()
        a.grant = replace(a.grant, contract="new rules")
        self.assertEqual(a.check_draft()["decision"], "rebind")
        self.assertEqual(m.calls, 8)

    def test_repeated_exception_unstable_reader_and_out_of_scope(self):
        raw = four(1, 0, 0, 1)
        for r in (
            [{"error": "limit"}] * 4,
            [*raw[:-1], {"error": "exception"}],
            four(0, 1, 2, 0),
            four(0, 1, 1, 2),
        ):
            m = Fake(r)
            self.assertEqual(new(m).check_draft()["decision"], "unknown")
            self.assertEqual(m.calls, 32)
        self.assertEqual(decision([{"state": "unknown"}], [{"state": "conflict"}]), "block")
        with self.assertRaises(ValueError):
            Agent(SCHEMA, ["not a number"], [], None, Fake())

    def test_equal_budget_even_when_first_probe_is_sufficient(self):
        for arm in "RULBA":
            m = Fake(four(0, 1, 1, 0))
            self.assertEqual(new(m).check_draft(arm)["decision"], "block")
            self.assertEqual(m.calls, 8 + 24)

    def test_exhausted_domain_is_unresolved(self):
        m = Fake()
        agent = Agent({"type": "boolean"}, [True], [], Grant("u", "c", m.bindings), m)
        r = agent.check_draft("L")
        self.assertTrue(r["exhausted"])
        self.assertEqual((r["decision"], m.calls), ("unknown", 8))

    def test_no_prior_experiments(self):
        m = Fake()
        agent = Agent(SCHEMA, [], [], Grant("u", "c", m.bindings), m)
        self.assertEqual(agent.check_draft("R")["decision"], "unknown")
        self.assertEqual(agent.check_draft("A")["decision"], "open")
        self.assertEqual(m.calls, 24)

    def test_false_normality_is_not_an_approval(self):
        agent = new(Fake())
        self.assertEqual(agent.check_draft()["decision"], "open")


class ActualGuests(TestCase):
    def test_new_context_per_observation(self):
        with Machine() as m:
            count = program("let n=0;module.exports=()=>[++n,typeof process,typeof fetch];")
            m.mount([count, program("module.exports=x=>x;")])
            cells = [v for v, _ in m.compare([1, "undefined", "undefined"])]
            self.assertEqual(reading(cells), "same")
            self.assertEqual(m.count, 4)
            for invalid in ("undefined", "NaN", "(()=>{throw Error()})()"):
                m.mount([count, program("module.exports=()=>" + invalid + ";")])
                self.assertEqual(reading([v for v, _ in m.compare(0)]), "unknown")
