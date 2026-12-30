from __future__ import annotations

from collections import Counter
import unittest

from checks.engineering_race import cross, RETURN, CLEAN


class SwapTests(unittest.TestCase):
    def test_exact_statement_moves_both_ways(self) -> None:
        initial = "\n".join(
            [
                CLEAN,
                "      this.inputs.delete(queued.id);",
                CLEAN,
                RETURN,
                "      await this.shared.queue({...scope,action:'remove'});",
                "",
            ]
        )
        result = cross(initial)
        self.assertIsNotNone(result)
        if result:
            self.assertEqual(result[0], "before")
            self.assertEqual(Counter(initial.splitlines()), Counter(result[1].splitlines()))
            self.assertEqual(cross(result[1]), ("after", initial))
        self.assertIsNone(cross(initial.replace(CLEAN, "")))
        self.assertIsNone(cross(initial.replace(RETURN, CLEAN + "\n" + RETURN)))
        self.assertIsNone(cross(initial + initial))


if __name__ == "__main__":
    unittest.main()
