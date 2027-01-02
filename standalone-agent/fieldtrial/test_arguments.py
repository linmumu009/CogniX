"""A missing field must stay distinct from a legitimate false or empty response."""
from unittest import TestCase
from .arguments import Arguments


class ArgumentContractTests(TestCase):
    def test_reject_without_execution(self):
        signature = Arguments(("value",))
        for x in ["0x1A", False, None, {}, [], {"val": 1}, {"value": 2, "extra": 0}]:
            event = signature.read(x, lambda _: self.fail("a rejected input reached the tool"))
            self.assertEqual(
                event, {"kind": "invalid_arguments", "required": ["value"], "optional": []}
            )

    def test_preserve_nested_argument_and_negative_observation(self):
        signature = Arguments(("value",), ("options",))
        for x in [None, False, 0, "", [], {"value": "inner"}]:
            obj = {"value": x}
            seen = []
            event = signature.read(obj, lambda p: seen.append(p) or False)
            self.assertEqual(event, {"kind": "read", "readings": False})
            self.assertIs(seen[0], obj)
            self.assertEqual(seen, [{"value": x}])
        self.assertEqual(signature.read({"value": 2, "options": {}}, len)["readings"], 2)

    def test_public_constraints_run_before_tool(self):
        from .public_args import validate

        signature = Arguments(("bytes",))
        observed = []

        def accept(x):
            return validate("b6", x)

        invalid = signature.read({"bytes": True}, observed.append, validate=accept)
        self.assertEqual(invalid, {"kind": "invalid_arguments", "reason": "bytes"})
        self.assertEqual(observed, [])
        valid = signature.read({"bytes": 0}, observed.append, validate=accept)
        self.assertEqual(valid["kind"], "read")
        self.assertEqual(observed, [{"bytes": 0}])
        with self.assertRaises(ValueError):
            signature.read({"bytes": None}, observed.append, validate=lambda x: False)
        self.assertEqual(len(observed), 1)

    def test_no_extra_inferences(self):
        signature = Arguments(("bytes",))
        row = {"bytes": "not a number"}
        self.assertEqual(signature.read(row, lambda x: x)["readings"], row)
        with self.assertRaises(ValueError):
            Arguments(("value",), ("value",))
        with self.assertRaises(ValueError):
            Arguments(())
