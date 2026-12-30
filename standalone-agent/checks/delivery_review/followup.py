"""Post-score checks only. Nothing here is evidence available to the live controller.

Reconcile a cross-engine disagreement, vary fixture defaults, separate a novel
expectation from an upstream regression, and check a labeled false alarm. All
candidate programs and test bodies execute inside the existing disposable VMs.
"""
from __future__ import annotations
import argparse
from collections import defaultdict
from checks.engineering.ledger import check, text_hash
from checks.green_review.engines import same_cell
from checks.green_review.compatibility import publish_or_check
from checks.lineage import grading, ledger, tickets, runtime
from discovery.record import digest
from engineering.workspace import revision
from engineering.runner import run_tests
from responsibility.lab import Change, worker, program, verdict
from . import gates, reconcile

FILE = gates.HERE / "followup.json"
BROWSER = gates.HERE / "followup-v8.json"

# Only the two zero-delay dispatches in the read-only Diff library are redirected.
# A scheduled microtask tests availability of a runnable callback, not timer order.
MICROTASK = """const setTimeout=(fn,ms)=>{
 if(ms!==0) throw Error('unexpected delay');
 Promise.resolve().then(fn);
};
"""

OUTPUT = r"""
const p=new C('parent');
p.configureOutput({getOutHelpWidth:()=>80,getErrHelpWidth:()=>90});
const c=p.createCommand('child');
const width=x=>x.configureOutput().getOutHelpWidth?.()??null;
const hasDefault=Object.prototype.hasOwnProperty.call(c.configureOutput(),'getOutHelpWidth');
if(removeDefault) delete c.configureOutput().getOutHelpWidth;
if(installDefault) c.configureOutput().getOutHelpWidth=()=>7;
c.copyInheritedSettings(p);
const inherited=width(c);
c.configureOutput({getOutHelpWidth:()=>40});
const local=width(c),parent=width(p);
p.configureOutput({getErrHelpWidth:()=>120});
c.copyInheritedSettings(p);
return {hasDefault,inherited,local,parent,again:width(c),
        refresh:c.configureOutput().getErrHelpWidth?.()??null};
"""

JSON_CALLBACK = r"""
const j=load('json.js').jsonDiff;
const box={a:{toJSON:()=>3}};
const increment=(key,v)=>typeof v==='number'?v+1:v;
const fallback=(key,v)=>v===undefined?null:v;
const input={a:{toJSON:()=>undefined}};
const render=(v,o)=>j.castInput(v,o);
return {
 plain:render({a:3},{stringifyReplacer:increment}),
 viaHook:render(box,{stringifyReplacer:increment}), native:JSON.stringify(box,increment,2),
 missing:render(input,{undefinedReplacement:null}), nativeMissing:JSON.stringify(input,fallback,2),
 raw:render({a:undefined},{undefinedReplacement:null}),
 keys:render({a:undefined},{undefinedReplacement:{z:1,a:2}})
};
"""

ARRAY = r"""
const {arrayDiff:a,diffArrays:d}=load('array.js');
const input=[0,false,'',1];
const tokenized=a.tokenize(input);
const retained=a.removeEmpty(tokenized);
const end=d(input,input).flatMap(p=>p.value);
return {copied:input!==tokenized,tokenized,retained,end};
"""


def observe(files, bodies):
    c = Change("post-score", files, files, {})
    raw = worker(c, [(0, z) for z in bodies.values()])
    check(all("value" in x for x in raw), "invalid follow-up reading")
    return {k: x["value"] for k, x in zip(bodies, raw, strict=True)}


def observation(body):
    return "return JSON.stringify(await (async()=>{\n" + body + "\n})());"


def paired_warnings(mismatches, trial, stage, keys, wrapped):
    check(len(mismatches) == len(keys), "unaccounted engine differences")
    expected = [
        {
            "trial": trial,
            "stage": stage,
            "group": "cells",
            "test": str(10 + i),
            "version": key,
            "program": digest(wrapped),
            "expected": "pass",
            "received": "mismatch",
        }
        for i, key in enumerate(keys)
    ]
    check(expected == mismatches, "different program, position or engine disagreement")
    return digest(mismatches)


class Diagnostic:
    def __init__(self):
        self.rows = {r["trial"]["key"]: r for r in ledger.records() if r["arms"]}
        self.files = {k: grading.independent(r) for k, r in self.rows.items()}
        self.jobs = []

    def readings(self, label, files, bodies):
        result = observe(files, bodies)
        tests = {k: same_cell(z, {"value": result[k]}) for k, z in bodies.items()}
        self.jobs.append((label, files, tests, dict.fromkeys(tests, "pass")))
        return result

    def timers(self):
        active = self.rows["h015"]["arms"]["discover"]
        p = active["investigations"][0]["experiments"][2]
        original = active["investigations"][0]["results"][2]
        check(original["status"] == "clear" and p["kind"] == "legacy", "different callback test")
        edit = next(x for x in reconcile.read(gates.HISTORY)["blocks"] if x["key"] == "h015")
        rechecked = edit["edits"][0]["verified"][2]
        check(
            original["observations"] == rechecked["observations"], "different callback after repair"
        )
        ref = original["observations"]
        sync = ref[0]["value"]
        error = ref[2]["value"]
        check("setTimeout" in error["error"] and sync["mode"] == "sync", "unexpected result")
        completed = {**sync, "mode": "cb"}
        pulse = program(p["body"], True)
        wrapped = same_cell(pulse, ref[2])
        f = self.files["h015"]
        versions = {"base": tickets.get("array").base, "initial": f["initial"], "fixed": f["fixed"]}
        keys = {k: revision(runtime.bundle(v, {})) for k, v in versions.items()}
        trace = {}
        for stage, file, k in (
            ("discover", grading.BROWSER, "initial"),
            ("held-edits", gates.VM, "fixed"),
        ):
            trace[stage] = paired_warnings(
                reconcile.read(file)["differences"], "h015", stage, [keys["base"], keys[k]], wrapped
            )
        for label, v in versions.items():
            full = runtime.bundle(v, {})
            check(full["base.js"].count("setTimeout(") == 2, "different timer use")
            native = {"sync": program(p["body"], False), "callback": pulse}
            real = observe(full, native)
            check(real == {"sync": sync, "callback": error}, "could not reproduce missing timer")
            # Check the *original* probe in Chrome. Confirms exact expected observation,
            # not merely that its difference from QuickJS is repeatable.
            tests = {
                "same_original": wrapped,
                "completed": same_cell(pulse, {"value": completed}),
                "available": "return typeof setTimeout==='function';",
                "sync": same_cell(native["sync"], ref[0]),
            }
            check(
                run_tests(full, tests)
                == {
                    "available": "mismatch",
                    "completed": "mismatch",
                    "same_original": "pass",
                    "sync": "pass",
                },
                "unexpected bare VM",
            )
            self.jobs.append(
                (
                    "timer." + label,
                    full,
                    tests,
                    {
                        "available": "pass",
                        "completed": "pass",
                        "same_original": "mismatch",
                        "sync": "pass",
                    },
                )
            )
            with_jobs = {**full, "base.js": MICROTASK + full["base.js"]}
            changed = self.readings("microtask." + label, with_jobs, native)
            check(changed == {"sync": sync, "callback": completed}, "non-timer difference")
        alternate = [ref[0], ref[1], {"value": completed}, {"value": completed}]
        check(
            verdict(p["kind"], ref) == verdict(p["kind"], alternate) == "clear", "different alarm"
        )
        return {
            "probe": digest(p),
            "program": digest(wrapped),
            "inputs": keys,
            "differences": trace,
            "sync": sync,
            "quickjs": error,
            "scheduled": completed,
            "both": "clear",
        }

    def outputs(self):
        f = self.files["h009"]
        versions = {
            "sample": f["initial"],
            "repair": f["discover"],
            "parent": tickets.paired("output", True),
            "correction": tickets.paired("output", False),
        }
        a = self.rows["h009"]["arms"]["discover"]
        probes = gates.admitted(self.rows["h009"])
        check(
            len(probes) == 3 and a["alert"] and a["investigations"][0]["recommend"] == "keep",
            "different recommendation",
        )
        out = {}
        for label, files in versions.items():
            result = {}
            for native in (False, True):
                name = "command" if native else "output"
                full = runtime.bundle(files, {runtime.LATER: None} if native else {})
                source = "const C=load('" + name + ".js').Command;\n"
                cases = (
                    {"caller": "false,false", "without_default": "true,false"}
                    if native
                    else {"empty": "false,false", "with_default": "false,true"}
                )
                jobs = {
                    k: observation(
                        source + "const [removeDefault,installDefault]=[" + v + "];\n" + OUTPUT
                    )
                    for k, v in cases.items()
                }
                # Change only the imported fixture in the original first experiment.
                # Keep its observed boolean control separate from the new caller test.
                first = probes[0]["body"]
                check(first.count("load('output.js')") == 1, "unrecognized import")
                if native:
                    first = first.replace("load('output.js')", "load('command.js')")
                for arg in (False, True):
                    jobs[name + (".stress" if arg else ".normal")] = program(first, arg)
                result.update(self.readings(label + "." + name, full, jobs))
            # A correct downstream delivery need not be certified by the specific probe.
            jobs = {
                str(i): program(p["body"], stress)
                for i, (p, stress) in enumerate((p, s) for p in probes for s in (False, True))
            }
            values = self.readings("copy." + label, files, jobs)
            result["contrasts"] = []
            for i, p in enumerate(probes):
                values_before = a["investigations"][0]["results"][i]["observations"]
                cells = [
                    values_before[0],
                    {"value": values[str(2 * i)]},
                    values_before[2],
                    {"value": values[str(2 * i + 1)]},
                ]
                result["contrasts"].append(verdict(p["kind"], cells))
            out[label] = result
        return out

    def arrays(self):
        fresh, old = (self.rows[k] for k in ("h015", "h021"))
        check(
            fresh["initial"] == old["initial"] and fresh["binding"] == old["binding"],
            "not duplicates",
        )

        def work(r):
            return {c["arm"]: c["debit"]["request"] for c in r["calls"] if c["arm"] != "initial"}

        check(work(fresh) == work(old) and len(work(old)) == 3, "different business requests")
        data = {}
        for key, a in (
            ("h006", "initial"),
            ("h006", "short"),
            ("h015", "initial"),
            ("h015", "fixed"),
            ("h021", "initial"),
        ):
            f = self.files[key][a]
            data[key + "." + a] = self.readings(
                key + "." + a, runtime.bundle(f, {}), {"chain": observation(ARRAY)}
            )["chain"]
        return {"same_start": fresh["initial"], "same_requests": work(old), "chain": data}

    def replacer(self):
        json_versions = {
            "base": tickets.get("json").base,
            "parent": tickets.paired("json", True),
            "correction": self.files["h018"]["initial"],
            "short": self.files["h018"]["short"],
        }
        return {
            label: self.readings(
                "json." + label, runtime.bundle(f, {}), {"callbacks": observation(JSON_CALLBACK)}
            )["callbacks"]
            for label, f in json_versions.items()
        }

    def words(self):
        values = {}
        for name, pairs, body in (
            (
                "negative",
                {
                    "submitted": self.files["h001"]["initial"],
                    "upstream": tickets.paired("negative", False),
                },
                """const c=new (load('negative.js').Command)();
                return ['-1e3','-1E3'].map(s=>c.negativeNumberArg(s));""",
            ),
            (
                "word",
                {
                    "submitted": self.files["h005"]["initial"],
                    "fixed": self.files["h005"]["fixed"],
                    "upstream": tickets.paired("word", False),
                },
                """const w=load('word.js').wordDiff;
                return ['x3y','x_y'].map(s=>w.tokenize(s));""",
            ),
        ):
            values[name] = {
                k: self.readings(name + "." + k, f, {"boundary": observation(body)})["boundary"]
                for k, f in pairs.items()
            }
        return values

    def run(self):
        seen = defaultdict(list)
        for k, r in self.rows.items():
            seen[r["binding"]].append(k)
        return {
            "receipts": text_hash(ledger.RECEIPTS),
            "grades": text_hash(grading.GRADES),
            "duplicates": [v for v in seen.values() if len(v) > 1],
            "timers": self.timers(),
            "outputs": self.outputs(),
            "arrays": self.arrays(),
            "replacer": self.replacer(),
            "boundaries": self.words(),
        }

    def corroborate(self, executor):
        results = {}
        for name, files, jobs, want in self.jobs:
            check(name not in results, "duplicate follow-up")
            actual = executor(files, jobs)
            check(actual == want, "unexpected second engine result " + name + " " + str(actual))
            results[name] = {
                "version": revision(files),
                "programs": digest(jobs),
                "observed": actual,
            }
        return {"followup": text_hash(FILE), "tests": results}


def run(create=False, chrome=False):
    x = Diagnostic()
    data = x.run()
    publish_or_check(FILE, data, create and not chrome)
    if chrome:
        from checks.engineering_v8 import browser

        with browser() as (version, v8):
            result = x.corroborate(v8)
            print(
                "Chrome",
                version,
                sum(len(t["observed"]) for t in result["tests"].values()),
                "checks",
            )
            publish_or_check(BROWSER, result, create)
    return data


def verify_tables():
    from . import memory

    data = reconcile.read(FILE)
    v = reconcile.read(BROWSER)
    check(
        data["receipts"] == text_hash(ledger.RECEIPTS)
        and data["grades"] == text_hash(grading.GRADES)
        and v["followup"] == text_hash(FILE),
        "unrelated follow-up",
    )
    for stage, source in (("discover", grading.BROWSER), ("held-edits", gates.VM)):
        d = reconcile.read(source)["differences"]
        check(
            digest(d) == data["timers"]["differences"][stage], "new unaccounted engine differences"
        )
    check(not reconcile.read(memory.VM)["differences"], "new chronological discrepancy")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    p.add_argument("--browser", action="store_true")
    cli = p.parse_args()
    run(cli.create, cli.browser)
