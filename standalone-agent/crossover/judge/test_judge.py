"""Offline regression tests. No bank, participant, or credential required."""
from pathlib import Path
from subprocess import run
from sys import executable
from tempfile import TemporaryDirectory
from unittest import TestCase

from discovery.record import digest, save
from . import HERE, grade, preflight, read, validate


def case(x, y):
    return dict(entry="main", input=x, output=y)


BASE = {"main.js": "module.exports = x => x", "helper.js": "module.exports=x=>x*2"}
FIX = dict(BASE, **{"main.js": "module.exports=x=>require('./helper.js')(x)"})
PUBLIC = {"t": dict(goal="Double", docs={}, files=BASE, examples=[case(1, 2)])}
PRIVATE = {"t": dict(reference=FIX, tests=[case(0, 0), case(3, 6)])}


def row(n, files=None, op="submit"):
    return dict(id=digest(str(n)), task="t", op=op, files={} if files is None else files)


class Blind(TestCase):
    def test_cli(self):
        with TemporaryDirectory(dir=HERE) as tmp:
            d = Path(tmp)
            save(d/"public.json", PUBLIC)
            save(d/"private.json", PRIVATE)
            save(d/"in.json", [row(1, FIX), row(2, FIX), row(3, BASE),
                               row(4, dict(FIX, **{"main.js": "module.exports=x=>2"})),
                               row(5, op="defer"), row(6, op="error")])
            args = [executable, "-X", "utf8", "-B", "-S", "-m", "crossover.judge", "--bank", d]
            run(args + ["--preflight"], check=True, capture_output=True)
            args += [d/"in.json", d/"out.json"]
            run(args, check=True, capture_output=True)
            self.assertNotEqual(run(args, capture_output=True).returncode, 0)
            a, b, c, f, g, h = read(d/"out.json")
            self.assertEqual(a["version"], digest(FIX))
            self.assertEqual(a["evidence"], b["evidence"])
            self.assertNotEqual(a["id"], b["id"])
            self.assertTrue(a["ok"] and a["submitted"] and a["correct"] and a["edited"])
            self.assertFalse(c["edited"] or c["submitted"])
            self.assertEqual(c["first_public"]["index"], 0)
            self.assertTrue(f["submitted"] and not f["correct"])
            self.assertEqual(f["hidden_regressions"], [0])
            self.assertFalse(g["submitted"] or h["submitted"])
            self.assertEqual(h["error"], "upstream")

    def test_invalid(self):
        for rows in ([row(1), row(1)], [dict(row(2), group="leak")], [row(3, BASE, "defer")]):
            with self.assertRaises(ValueError):
                grade(rows, PUBLIC, PRIVATE)
        with self.assertRaises(ValueError):
            validate(PUBLIC, {"t": dict(PRIVATE["t"], tests=[case(1.0, 2)])})
        with self.assertRaises(ValueError):
            preflight({"t": dict(PUBLIC["t"], files=FIX)}, PRIVATE)
        with self.assertRaises(ValueError):
            preflight(PUBLIC, {"t": dict(PRIVATE["t"], reference=BASE)})
        with self.assertRaises(ValueError):
            with TemporaryDirectory(dir=HERE) as tmp:
                file = Path(tmp)/"duplicate.json"
                file.write_bytes(b'{"a":1,"a":2}')
                read(file)

    def test_guest(self):
        codes = ["x=>typeof process==='undefined' && typeof fetch==='undefined' ? 2*x : 0",
                 "x=>require('node:fs')", "async x=>2*x", "x=>undefined",
                 "x=>{while(true){}}", "x=>{globalThis.n=(globalThis.n||0)+1;return 2*x+n-1}"]
        samples = [dict(BASE, **{"main.js": "module.exports=" + s}) for s in codes]
        samples += [dict(BASE, **{"helper.js": "const ;"}), dict(BASE, **{"../bad": ""}),
                    {"main.js": "module.exports=x=>2*x"}]
        result = grade([row(i, f) for i, f in enumerate(samples)], PUBLIC, PRIVATE)
        self.assertEqual([r["error"] for r in result],
                         ["", "exception", "exception", "exception", "limit", "",
                          "syntax", "files", "files"])

    def test_boolean(self):
        p = {"t": dict(PUBLIC["t"], examples=[case(1, True)])}
        self.assertFalse(grade([row(1, BASE)], p, PRIVATE)[0]["submitted"])
