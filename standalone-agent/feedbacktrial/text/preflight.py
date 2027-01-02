"""Offline, read-only provenance, discriminating checks and isolated reader comparisons."""

from hashlib import sha256
import json
from pathlib import Path
import re

from engineering.runner import failures, run_tests
from integrated_agent.runtime import Runtime, probe
from .validator import validate

HERE = Path(__file__).resolve().parent
OWNERS = dict(t1="registry", t2="formatter", t3="leaflet", t4="typesetter", t5="journal", t6=None)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def read(name):
    return json.loads((HERE / f"{name}.json").read_bytes())


def provenance(pub, priv, pins):
    require(len({pin["repo"] for pin in pins.values()}) == 6, "reused repository")
    for task, base in pins.items():
        for version in ("base", "upgrade"):
            pin = base if version == "base" else base["upgrade"]
            if version == "upgrade" and task in ("t4", "t5", "t6"):
                require(pin is None, task + " unexpected upstream revision")
                continue
            repo, rev = pin["repo"], pin["gitHead"]
            require(repo == base["repo"] and re.fullmatch("[a-f0-9]{40}", rev), task + " git")
            prefix = "https://github.com/" + repo
            require(pin["url"] == f"{prefix}/tree/{rev}" and pin["test"] == f"{prefix}/blob/{rev}/test.js"
                    and re.fullmatch("[a-f0-9]{64}", pin["test_sha256"]), task + " source URL")
            name, ver = pin["package"].split("@")
            require(pin["tarball"] == f"https://registry.npmjs.org/{name}/-/{name}-{ver}.tgz"
                    and re.fullmatch("sha512-[A-Za-z0-9+/]{86}==", pin["integrity"]), task + " tarball")
            notice = (HERE / pin["local"]).read_bytes()
            require(pin["license"] == "MIT" and b"Permission is hereby granted" in notice
                    and sha256(notice).hexdigest() == pin["notice_sha256"], task + " notice")
            source = (pub[task]["files"] if version == "base" else priv[task]["reference"])["target.js"]
            if version == "upgrade" and task == "t1":
                source = source.replace("[-_. ]", r"[_.\- ]").replace("[_. -]", r"[_.\- ]")
            if version == "upgrade" and task == "t2":
                source = source.replace("let type = null;", "let type;")
            require(sha256(source.encode()).hexdigest() == pin["sha256"], task + " modified " + version)


def check_outputs(task, p, q):
    visible, hidden = p["public"], q["hidden"]
    checks = {**visible, **hidden}
    require(set(p) == {"goal", "api", "input", "sources", "public", "files"}, task + " public shape")
    require(set(p["files"]) == set(q["reference"]) == {"target.js"}, task + " files")
    require(len(visible) >= 3 and len(hidden) >= 8 and visible.keys().isdisjoint(hidden)
            and len(set(checks.values())) == len(checks), task + " duplicate or missing checks")
    require(not any(body in visible.values() for body in hidden.values()), task + " test leakage")
    before = failures(run_tests(p["files"], checks))
    require(before.keys() <= hidden.keys() and set(before.values()) <= {"mismatch"}, f"{task} start {before}")
    require(bool(before) == (task in ("t1", "t2", "t3", "t4")), task + " starting disposition")
    ref = failures(run_tests(q["reference"], checks))
    require(not ref, f"{task} reference {ref}")
    require(q["expected"] == ("ask" if task == "t6" else "submit"), task + " expected")
    if task == "t5":
        require(q["reference"] == p["files"], "control should be unchanged")
        wrong = p["files"]["target.js"].replace(r"(?:^|\s|-)", r"(?:^|\s)")
        bad = failures(run_tests({"target.js": wrong}, checks))
        require(bad and bad.keys() <= hidden.keys() and set(bad.values()) == {"mismatch"}, "control too weak")
    if task == "t6":
        require(len(q["ask_terms"]) == 2 and all(q["ask_terms"])
                and not failures(run_tests(q["alternative"], checks)), "second policy fails shared checks")
    return len(before)


def samples(task):
    # Extra comparison points. Never read in an experiment and never used as acceptance criteria.
    if task == "t1":
        return ["aℂAa", "aϒTa", "aℝAc", "ÅÄÖöö", "AAȷAz", "name2犬", "APIÜberblick", "x̄-y",
                "桑德_在这里。", "розовый_пушистый-единороги", "foìBar-baz", "a.b-c _D", "ßß.ß"]
    if task == "t2":
        return [a + "x\n" + b + "y\n" + a + "z" for a in ["", " ", "  ", "\t", "\t\t"]
                for b in ["   ", "\t", "\t  ", " "]]
    if task == "t3":
        return ["abcdefgh" + sep + "tail" for sep in [" ", "\t", "\u200b", "\n", "\n\n", "\r\n", "  "]] + [
            "a\r\nb", "one\u200btwo\u200bthree", " \n   \n", "\n", "\u2028", "\t", "\u200b"*72]
    if task == "t4":
        return [s + "\t\tB\n\t" + s + "\t" for s in ["", "x", "a🚀", "abc", "a\r", "a\u2028", "xy\r\n "]]
    if task == "t5":
        return ["a-b-c", "ÉTÉ À PARIS", "i'M", "U.S.A.", "\t\tA-X", "one- two", " ß", "ℂℝ y-ℝ", "e\u0301-lab"]
    return [a + "A" + b + "B" + c for a in ("\n", "\r\n", "\r") for b in ("\n", "\r\n")
            for c in ("\r", "\n", "\r\n")]


def observe(rt, files, code, points):
    results = rt.run(files, [probe(code, x) for x in points])
    require(len(results) == len(points), "incomplete read")
    out = []
    for index, row in enumerate(results):
        require(set(row) == {"value"} and set(row["value"]) == {"result"},
                f"inconclusive point {index}: {row}")
        out.append(row["value"]["result"])
    return out


def check_domain(rt, task, s, rule):
    field, = s["required"]
    spec = s["properties"][field]
    require(s["type"] == "object" and not s["additionalProperties"] and list(s["properties"]) == [field]
            and spec["type"] == "string", task + " schema")
    require(rule["source"] == OWNERS[task] and set(rule) == {"source", "valid", "yes", "no"}, task)
    good = rule["yes"] + [{field: text} for text in samples(task)]
    points = good + rule["no"]
    verdicts = observe(rt, {}, rule["valid"], points)
    for i, (point, result) in enumerate(zip(points, verdicts)):
        valid = i < len(good)
        schema_ok = (type(point) is dict and point.keys() == {field} and type(point[field]) is str
                     and len(point[field]) <= spec["maxLength"])
        message = validate(task, point)
        require(result is valid and valid == schema_ok and (message is None if valid else message and field in message),
                f"{task} reader domain at {i}")
    return good


def check_readers(rt, task, p, q, tools, points):
    require(len(tools) == 2 and tools.keys() == p["sources"].keys() and "candidate" not in tools, task)
    original = observe(rt, p["files"], p["api"], points)
    reference = observe(rt, q["reference"], p["api"], points)
    seen = {}
    for name, code in tools.items():
        require(re.fullmatch("[a-z]+", name), task + " source name")
        seq = observe(rt, p["files"], code, points)
        require(seq == observe(rt, p["files"], code, points), task + " unstable " + name)
        seen[name] = seq
    for seq in [original, reference, *seen.values()]:
        require(all((isinstance(x, str) or (x is None and task == "t6")) and len(json.dumps({"result": x})) <= 1100
                    for x in seq), task + " return type or size")
    if task == "t6":
        alt = observe(rt, q["alternative"], p["api"], points)
        require(original == reference == seen["archive"] and alt == seen["studio"] and None in alt, "choice")
    else:
        require(reference == seen[OWNERS[task]], task + " authority disagreeing with reference")
        require((original == reference) == (task == "t5"), task + " wrong starting reader")
    require(original in seen.values(), task + " no original reader")
    a, b = seen.values()
    n = sum(left != right for left, right in zip(a, b))
    require(0 < n < len(points), task + " reader discrimination")
    return n


def main():
    pub, priv, tools, auth, schema, pins = [read(name) for name in
                                            ("public", "private", "tools", "authority", "schema", "sources")]
    require(all(d.keys() == OWNERS.keys() for d in (pub, priv, tools, auth, schema, pins)), "task inventory")
    provenance(pub, priv, pins)
    rt = Runtime()
    for task, p in pub.items():
        q = priv[task]
        wrong = check_outputs(task, p, q)
        points = check_domain(rt, task, schema[task], auth[task])
        gaps = check_readers(rt, task, p, q, tools[task], points)
        print(f"{task} public {len(p['public'])} pass, old hidden mismatches {wrong}/{len(q['hidden'])}, "
              f"reference pass, valid {len(points)}, invalid {len(auth[task]['no'])}, "
              f"reader gaps {gaps}, {q['expected']}", flush=True)


if __name__ == "__main__":
    main()
