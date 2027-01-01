"""Only tiny synthetic fixtures. No campaign inputs, results, or assignments."""
from pathlib import Path
from subprocess import run
from sys import executable
from tempfile import TemporaryDirectory
from unittest import TestCase

from discovery.record import digest, save
from . import HERE, read
from .portability import diagnose
from .test_judge import PUBLIC, PRIVATE, FIX, row


def patch(source):
    return {**FIX, "main.js": "module.exports=x=>" + source}


class Portable(TestCase):
    def test_cli(self):
        with TemporaryDirectory(dir=HERE) as tmp:
            d = Path(tmp)
            save(d/"public.json", PUBLIC)
            save(d/"private.json", PRIVATE)
            files = patch("require('./'+'helper')(x)")
            rows = [row(1, files), row(2, FIX), row(3, op="defer"), row(4, op="error"),
                    row(5, {"main.js": ""}), row(6, {**FIX, "helper.js": "const ;"})]
            f, out = d/"input.json", d/"new.json"
            save(f, rows)
            args = [executable, "-X", "utf8", "-B", "-S", "-m", "crossover.judge.portability",
                    f, out, "--bank", d]
            run(args, check=True, capture_output=True)
            self.assertNotEqual(run(args, capture_output=True).returncode, 0)
            data = read(out)
            self.assertEqual(read(f), rows)
            self.assertEqual([r["id"] for r in data], [r["id"] for r in rows])
            a = data[0]
            self.assertTrue(a["changed"] and a["submitted_changed"])
            self.assertEqual(a["version"], digest(files))
            self.assertFalse(a["original"]["ok"])
            self.assertTrue(a["compatible"]["ok"])
            self.assertEqual([r["reason"] for r in data],
                             ["relative_js_suffix", "same_pass_flags", "defer", "error", "files", "syntax"])
            self.assertEqual([r["aliases"] for r in a["cases"]], [["./helper"]]*3)

    def test_exact_scope_and_reverse_import(self):
        code = {"main.js": "module.exports=x=>x*2",
                "helper.js": "module.exports=x=>require('./main')(x)"}
        public = {"t": dict(PUBLIC["t"], examples=[dict(entry="helper", input=4, output=8)])}
        r, = diagnose([row(1, code)], public, PRIVATE)
        self.assertTrue(r["changed"])
        self.assertEqual(r["cases"][0]["aliases"], ["./main"])
        single = {"main.js": "module.exports=x=>require('./helper')(x)"}
        single_public = {"t": dict(PUBLIC["t"], files=single)}
        r, = diagnose([row(2, single)], single_public, PRIVATE)
        self.assertFalse(r["compatible"]["ok"] or r["changed"])

    def test_loader(self):
        files = [
            patch("require('./main')===module.exports?2*x:0"),
            patch("x===1?2:require('./helper')(x)"),
            patch("require('./helper')===require('./helper.js')?2*x:0"),
            patch("require('helper')(x)"),
            patch("require('../helper')(x)"),
            patch("require('node:fs')(x)"),
            patch("\"require('./helper')\".includes('.js')?0:2*x"),
            patch("require('./helper')(x) + (x===3?1:0)"),
            patch("(()=>{try{return require('./helper')(x)+1}catch{return 2*x}})()"),
        ]
        a,b,c,d,e,f,g,h,i = diagnose([row(j, src) for j,src in enumerate(files)], PUBLIC, PRIVATE)
        self.assertEqual(a["cases"][0]["aliases"], ["./main"])
        self.assertTrue(b["changed"] and not b["submitted_changed"])
        self.assertTrue(c["compatible"]["ok"])
        self.assertTrue(all(not r["changed"] and not r["compatible"]["ok"] for r in (d,e,f)))
        self.assertTrue(g["original"]["ok"] and not g["changed"])
        self.assertTrue(h["submitted_changed"] and not h["changed"])
        self.assertEqual(h["compatible"]["hidden_failed"], [1])
        self.assertTrue(i["changed"] and not i["compatible"]["ok"])
        self.assertEqual(i["reason"], "relative_js_suffix")
