"""Check the stopping rule against full client signatures, without grading shortcuts."""
from itertools import product
import unittest
from checks.authority import clients, finite
from checks.duty_review import noise


class SourceErrors(unittest.TestCase):
    def test_no_evidence_no_authority(self):
        d = noise.Design(True, True, 0, 6)
        self.assertRaises(ValueError, noise.Design, True, False, 0, 6)
        self.assertRaises(ValueError, noise.inquire, d, ["unknown"], None)
        self.assertEqual(noise.inquire(d, [], None)[0], "no_veto")
        status, remaining, trace, cost = noise.inquire(d, ["bom", "comments"], lambda *_: None)
        self.assertEqual((status, remaining, cost), ("unresolved", clients.charter().all, 1))
        self.assertFalse(trace)

    def test_no_decision_from_an_ambiguous_bit(self):
        d = noise.Design(True, True, 0, 6)
        # Both clients accept a rewrite with byte-identical output, except
        # for the one that also prohibits the write event itself.
        first = noise.simulate(d, ("silent",), 1, ())
        second = noise.simulate(d, ("silent",), 2, ("notify",))
        self.assertEqual(first, second)
        self.assertEqual(first[0], "unresolved")
        self.assertEqual(first[1] & 6, 6)

    def test_all_six_bound_and_fallback(self):
        designs = (noise.Design(True, True, 0, 6), noise.Design(True, True, 3, 6))
        for facts in finite.all_facts():
            unresolved = 0
            for role, bad in product(noise.IDS, noise.FAULTS):
                truth = (
                    "veto"
                    if set(facts).intersection(clients.project(clients.PROFILES[role]))
                    else "no_veto"
                )
                for d in designs:
                    status, possible, steps, spent = noise.simulate(
                        d, tuple(facts), role, (bad,) if bad else ()
                    )
                    self.assertTrue(possible & (1 << role))
                    self.assertLessEqual(spent, d.budget)
                    self.assertEqual(len(steps), len({name for name, answer in steps}))
                    if status == "unresolved":
                        self.assertFalse(d.price)
                        unresolved += 1
                    else:
                        self.assertEqual(status, truth)
            self.assertEqual(unresolved, noise.bound(facts))

    def test_repeated_incorrect_answer_does_not_correct_itself(self):
        d = noise.Design(True, False, 3, 6)
        truth = noise.simulate(d, ("silent",), 2, ("notify",))
        shared = noise.simulate(d, ("silent",), 2, ("notify",), True)
        self.assertEqual(truth[0], "veto")
        self.assertEqual(shared[0], "no_veto")


if __name__ == "__main__":
    unittest.main()
