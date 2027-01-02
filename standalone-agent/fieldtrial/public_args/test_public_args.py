"""Synthetic JSON values only. No implementation under test except public_args."""

import unittest

from . import validate


class PublicInputTests(unittest.TestCase):
    def test_envelope(self):
        self.assertEqual(validate("other", {}), "task")
        for task, key, valid in [
            ("b1", "value", 0), ("b2", "args", []), ("b3", "value", 0),
            ("b4", "value", None), ("b5", "value", False), ("b6", "bytes", -0.25),
        ]:
            with self.subTest(task=task):
                self.assertIsNone(validate(task, {key: valid}))
                self.assertEqual(validate(task, []), "object")
                self.assertEqual(validate(task, {}), "fields")
                self.assertEqual(validate(task, {key: valid, "other": 1}), "fields")

    def test_format_caps(self):
        for n in [-10**12, 10**12, 0.125]:
            self.assertIsNone(validate("b1", {"value": n}))
        for n in [-10**12-1, 10**12+1, True, None, "1", float("inf"), float("nan")]:
            self.assertEqual(validate("b1", {"value": n}), "value")

    def test_format_options(self):
        def check(options):
            return validate("b1", {"value": -1.5, "options": options})

        for unit in ("b", "Kb", "mB", "GB", "tB", "pb"):
            for sep in ("", " ", ",", "_"):
                self.assertIsNone(check(dict(decimalPlaces=8.0, fixedDecimals=True,
                                             unit=unit, thousandsSeparator=sep, unitSeparator=" ")))
        self.assertIsNone(check({"decimalPlaces": 0, "unitSeparator": ""}))
        self.assertEqual(check(None), "options")
        self.assertEqual(check({"extra": 2}), "option_fields")
        for field, invalid in {
            "decimalPlaces": [True, -1, 9, 2.5, None],
            "fixedDecimals": [0, None, "false"],
            "unit": ["KB", "KiB", "", " B", [], None],
            "thousandsSeparator": ["  ", "\t", ".", False],
            "unitSeparator": [",", "_", "\u00a0", None],
        }.items():
            for v in invalid:
                with self.subTest(field=field, value=v):
                    self.assertEqual(check({field: v}), field)

    def test_arguments_and_flag_boundary(self):
        self.assertEqual(validate("b2", {"args": {}}), "args")
        self.assertEqual(validate("b2", {"args": [{"": False}]}), "class_name")
        self.assertEqual(validate("b2", {"args": [[float("-inf")]]}), "argument")
        item = [None, False, -1.5, "", {}, {" ": {"": True}}]
        for _ in range(6):
            item = [item]
        self.assertIsNone(validate("b2", {"args": item}))
        self.assertEqual(validate("b2", {"args": [item]}), "depth")
        self.assertIsNone(validate("b2", {"args": [{"enabled": [item]}]}))
        self.assertEqual(validate("b2", {"args": [{"x": [float("nan")]}]}), "json")

    def test_offsets(self):
        for v in (10**10, -10**10, -0.0, 2.0):
            self.assertIsNone(validate("b3", {"value": v, "long": True}))
        for v in (10**10+1, -10**10-1, False, 0.01, "12", float("inf")):
            self.assertEqual(validate("b3", {"value": v}), "value")
        self.assertEqual(validate("b3", {"value": 1, "long": 1}), "long")

    def test_single_cell(self):
        for task in ("b4", "b5"):
            for v in (None, False, 1.5, -7, "", "🌿"*50, "🌿"*49+"xy", "\ud800"*100,
                      {"": ["x"*101]}, ["🌿"*51, True]):
                self.assertIsNone(validate(task, {"value": v}))
            for v in ("a"*101, "🌿"*50+"x", "\udfff"*101):
                self.assertEqual(validate(task, {"value": v}), "text_length")
            self.assertEqual(validate(task, {"value": float("nan")}), "value")
            self.assertEqual(validate(task, {"value": [float("inf")]}), "json")

    def test_signed_bytes(self):
        for v in (-10**8, 10**8, -0.0, 0.001, -2.125):
            self.assertIsNone(validate("b6", {"bytes": v}))
        for v in (10**8+0.25, -10**8-1, True, "4", None, 10**400, float("nan")):
            self.assertEqual(validate("b6", {"bytes": v}), "bytes")


if __name__ == "__main__":
    unittest.main()
