"""Local controls must never continue the replay after unavailable evidence."""
from __future__ import annotations
from pathlib import Path
import unittest
from discovery.record import digest
from checks.engineering.design import execute, Trial
from checks.engineering.preflight import Reference
from checks.engineering_transport import Tape, replay, same_copy, Diverged
from engineering.runner import Data


class Recorded(Reference):
    def __init__(self, spec: Trial, explicit: bool = False):
        super().__init__(spec)
        self.explicit = explicit

    def ask(self, run: str, stage: int, index: int, q: Data) -> Data:
        data = super().ask(run, stage, index, q)
        if self.explicit and data["reply"]["plan"]["op"] == "read":
            data["reply"]["plan"]["files"] = [1]
        return {
            **data,
            "us": 100,
            "debit": {
                "work": digest(q["input"]),
                "request": digest(q),
                "context": digest(q["system"]),
            },
        }


class Transport(unittest.TestCase):
    def test_never_guess_missing_input(self) -> None:
        q = {"input": ["read"], "system": "sample"}
        c = {
            "debit": {
                "work": digest(q["input"]),
                "request": digest(q),
                "context": digest(q["system"]),
            },
            "reply": {"error": "timeout"},
        }
        r = {"trial": {"key": "target"}, "stages": [{"stage": 0, "calls": [c]}]}
        tape = Tape(r, native=True)
        with self.assertRaises(Diverged):
            tape.ask("target", 0, 0, {"input": ["different"]})
        with self.assertRaises(ValueError):
            tape.ask("target", 0, 0, {**q, "schema": "changed"})
        self.assertEqual(tape.ask("target", 0, 0, q), {"reply": {"error": "timeout"}})
        with self.assertRaises(ValueError):
            tape.ask("target", 0, 0, q)
        alt = Tape(r, native=True)
        alt.ask("target", 0, 0, {**q, "system": "other"})
        self.assertEqual(alt.context_changes, 1)

    @unittest.skipUnless(
        (
            Path(__file__).resolve().parents[1] / "engineering/node_modules/quickjs-emscripten"
        ).is_dir(),
        "install QuickJS in engineering",
    )
    def test_same_operation_is_insufficient_if_arguments_change(self) -> None:
        for name, op in (("step", "verify"), ("notice", "retry")):
            spec = Trial(1, 1, name, False, False, "plain")
            raw = execute(spec, Recorded(spec))
            obs = replay((spec, raw))
            self.assertTrue(obs["matched"])
            self.assertEqual(obs["retained"], 1)
            self.assertEqual([p["op"] for p in obs["replaced"]], ["read", "status", op])
            changed = execute(spec, Recorded(spec, True))
            self.assertTrue(changed["stages"][0]["submitted"])
            self.assertFalse(same_copy(raw, changed))
            self.assertFalse(replay((spec, changed))["matched"])


if __name__ == "__main__":
    unittest.main()
