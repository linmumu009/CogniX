"""Only synthetic data. No real task or reader paths are used."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from engineering.runner import run_tests
from . import encode, read, schema, validate
from .__main__ import HERE, audit, body

INT = dict(type="integer", minimum=0, maximum=19)


def task():
    return dict(schema=INT, contract="Double the integer", public=[0, 1, 2], prior=[3, 4, 5])


def independent():
    return [dict(x=i, want=i * 2, note="twice") for i in range(6, 12)]


class Checks(TestCase):
    def test_types_and_cardinality(self):
        obj = dict(type="object", properties=dict(
            a=dict(type="boolean"), b={"enum": [1, "1"]},
            c=dict(type="array", minItems=0, maxItems=1,
                   items=dict(type="string", alphabet="a🌱", minLength=0, maxLength=1))))
        test, size, _ = schema(obj)
        self.assertEqual(size, 2 * 2 * (1 + 3))
        ok = dict(a=False, b="1", c=["🌱"])
        self.assertTrue(test(ok) and test(dict(a=True, b=1, c=[])))
        for change in ({"a": 1}, {"b": True}, {"c": ["🌱a"]}, {"c": ["b"]}, {"x": 0}):
            self.assertFalse(test({**ok, **change}))
        self.assertFalse(test(dict(a=True, b=1)))
        self.assertFalse(schema(INT)[0](False))

    def test_invalid_schemas_and_expansion(self):
        for rule in ({"enum": [2, 2]}, {"enum": [False]}, dict(INT, maximum=10**8 + 1),
                     dict(INT, minimum=False), dict(INT, other=0),
                     dict(type="string", alphabet="aa", minLength=0, maxLength=1)):
            with self.assertRaises(ValueError):
                schema(rule)
        rule = INT
        for _ in range(5):
            rule = dict(type="array", minItems=0, maxItems=16, items=rule)
        with self.assertRaisesRegex(ValueError, "worst-case"):
            validate({"sample": dict(task(), schema=rule)})

    def test_enforce_disjoint_inputs(self):
        for x in [0, 4, 8, True, 20]:
            rows = independent()
            rows[0]["x"] = x
            with self.assertRaises(ValueError):
                validate({"sample": task()}, {"sample": rows})
        with self.assertRaises(ValueError):
            validate({"sample": task()}, {"sample": independent()[:5]})
        with self.assertRaises(ValueError):
            validate({"sample": dict(task(), prior=[2, 4, 5])})

    def test_json_and_errors(self):
        values = [False, 0, None, "", [], {"__proto__": "🌱"}]
        tests = {str(i): body(x, x) for i, x in enumerate(values)}
        tests["wrong"] = body(1, True)
        out = run_tests({"unit.js": "module.exports=x=>x;"}, tests)
        self.assertEqual(out.pop("wrong"), "mismatch")
        self.assertEqual(set(out.values()), {"pass"})
        source = """let seq=0; module.exports=x=>[
            ()=>undefined, ()=>[NaN], ()=>({bad:Infinity}), ()=>Array(1),
            ()=>new Date(), ()=>++seq, ()=>{const y={}; y.y=y; return y;},
            ()=>({a:Symbol()}), ()=>Promise.resolve(4), ()=>require('external')
        ][x]()"""
        out = run_tests({"unit.js": source}, {str(i): body(i) for i in range(10)})
        self.assertEqual(set(out.values()), {"exception"})

    def test_synthetic_freeze_and_replay(self):
        with TemporaryDirectory(dir=HERE) as tmp:
            audit_dir = Path(tmp) / "audit"
            audit_dir.mkdir()
            groups = [Path(tmp) / key for key in ("text", "values")]
            for folder in groups:
                folder.mkdir()
                (folder / "public.json").write_bytes(encode({folder.name: task()}))
            self.assertEqual(len(audit(audit_dir, "public")["tasks"]), 2)
            extra = {g.name: independent() for g in groups}
            path = audit_dir / "extra.json"
            path.write_bytes(b"null")
            with self.assertRaisesRegex(ValueError, "missing independent"):
                audit(audit_dir, "freeze")
            path.write_bytes(encode(extra))
            audit(audit_dir, "freeze")
            with self.assertRaises(FileExistsError):
                audit(audit_dir, "freeze")
            original = read(path)
            extra["text"][0]["want"] = 0
            path.write_bytes(encode(extra))
            with self.assertRaisesRegex(ValueError, "changed"):
                audit(audit_dir, "verify")  # fails before opening the absent readers
            path.write_bytes(encode(original))
            for folder in groups:
                src = dict(source="module.exports=x=>x*2", origin="synthetic")
                (folder / "readers.json").write_bytes(encode({folder.name: src}))
            report = audit(audit_dir, "verify")
            self.assertEqual((report["checked"], report["errors"]), (24, {}))
            src["source"] = "module.exports=x=>x===10 ? 0 : x*2"
            (groups[0] / "readers.json").write_bytes(encode({"text": src}))
            self.assertEqual(audit(audit_dir, "verify")["errors"], {"text": {"extra[4]": "mismatch"}})
