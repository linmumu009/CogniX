"""Only synthetic public domains are used here."""
from itertools import product
from random import Random
from unittest import TestCase
from .domain import Domain
from .explore import Explorer, between, change, delta, edge
from discovery.record import encode

INT = dict(type="integer", minimum=-3, maximum=3)
TEXT = dict(type="string", alphabet="a0.Ω𐀀\n", minLength=0, maxLength=3)
BOOL = dict(type="boolean")
ENUM = dict(enum=[1, True, "1", False, 0])
ARRAY = dict(type="array", minItems=0, maxItems=3, items=INT)
BOX = dict(type="object", properties=dict(flag=BOOL, names=TEXT))
ALL = [
    INT,
    TEXT,
    BOOL,
    ENUM,
    ARRAY,
    BOX,
    dict(type="object", properties={}),
    dict(type="array", minItems=2, maxItems=3, items=dict(type="integer", minimum=2, maximum=2)),
]


def run(agent, read):
    agent.warm([{"value": read(x)} for x in agent.past])
    result = []
    for i in range(8):
        req = agent.ask()
        if req is None:
            break
        result.append(req)
        agent.observe(req, {"value": read(req.x)})
    return result


class DomainTests(TestCase):
    def test_rank_and_inverse_for_every_value(self):
        for spec in ALL:
            d = Domain(spec)
            values = [d.at(i) for i in range(d.size)]
            self.assertEqual(len({encode(x) for x in values}), d.size)
            self.assertEqual([d.rank(x) for x in values], list(range(d.size)))
        self.assertEqual(Domain(TEXT).size, 1 + 6 + 36 + 216)

    def test_invalid_and_type_errors(self):
        for spec, x in [
            (INT, True),
            (INT, 2.0),
            (ENUM, None),
            (ARRAY, [4]),
            (BOOL, 0),
            (TEXT, "b"),
            (TEXT, "0000"),
            (BOX, dict(names="")),
        ]:
            with self.assertRaises(ValueError):
                Domain(spec).rank(x)
        for spec in [
            dict(INT, nullable=True),
            dict(TEXT, alphabet="aa"),
            dict(BOOL, enum=[]),
            dict(ARRAY, minItems=-1),
            dict(ARRAY, items={"type": "file"}),
        ]:
            with self.assertRaises(ValueError):
                Domain(spec)

    def test_full_domain_sampling_reindexes_only_free_slots(self):
        d = Domain(INT)

        class R:
            def __init__(self, i):
                self.i = i

            def randrange(self, n):
                assert 0 <= self.i < n
                return self.i

        for flags in product((True, False), repeat=d.size):
            used = {i for i, f in enumerate(flags) if f}
            expected = set(range(d.size)) - used
            self.assertEqual(
                [d.rank(d.unused(R(i), used)) for i in range(len(expected))], sorted(expected)
            )

    def test_mutations_preserve_domain(self):
        r = Random(38)
        for spec in ALL + [
            dict(type="array", minItems=1, maxItems=4, items=BOX),
            dict(type="string", alphabet="a", minLength=0, maxLength=7),
        ]:
            d = Domain(spec)
            for i in range(60):
                a = d.draw(r)
                b = edge(d, r)
                for x in [b, change(d, a, r), between(d, a, b, r)]:
                    self.assertEqual(encode(x), encode(d.at(d.rank(x))))


class ExplorerTests(TestCase):
    def test_no_reuse_or_cross_talk(self):
        for spec in ALL:
            d = Domain(spec)
            for arm in "ULBA":
                first = [d.at(0)]

                def once():
                    return run(Explorer(spec, first, [], arm, 12), lambda x: x)

                xs = once()
                self.assertEqual(xs, once())
                seen = {encode(q.x) for q in xs}
                self.assertNotIn(encode(first[0]), seen)
                self.assertEqual(len(seen), min(8, d.size - 1))

    def test_replay_uses_exactly_the_old_points(self):
        self.assertEqual(
            [q.x for q in run(Explorer(INT, [1, 2], [3], "R", 1), lambda x: x)],
            [3, 1, 2, 3, 1, 2, 3, 1],
        )

    def test_observations_are_necessary_only_for_adaptive_proposal(self):
        def trace(arm, seed, call):
            return [q.x for q in run(Explorer(TEXT, ["", "Ωa"], ["0.", "ΩΩ"], arm, seed), call)]

        for arm in "RLUB":
            self.assertEqual(trace(arm, 7, lambda _: 0), trace(arm, 7, len))
        self.assertTrue(any(trace("A", i, lambda _: 0) != trace("A", i, len) for i in range(20)))
        self.assertGreater(delta(0, False), 0)
        self.assertGreater(delta(None, ""), 0)

    def test_request_must_precede_its_own_receipt(self):
        a, b = [Explorer(INT, [], [0], "U", 2) for _ in range(2)]
        with self.assertRaises(ValueError):
            a.ask()
        for c in (a, b):
            c.warm([{"value": False}])
        x, y = a.ask(), b.ask()
        with self.assertRaises(ValueError):
            a.observe(y, {})
        with self.assertRaises(ValueError):
            a.ask()
        a.observe(x, {})
        with self.assertRaises(ValueError):
            a.observe(x, {})
