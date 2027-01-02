"""Read-only exhaustive verification of the four finite public domains."""

from argparse import ArgumentParser
from hashlib import sha256
from itertools import product
import json
import re

from integrated_agent.runtime import Runtime, probe
from .upstream import HERE, SPECS, fetch_local, pins


SIZE = {"f1": 781, "f2": 800, "f3": 780, "f4": 343}


def check(condition, message):
    if not condition:
        raise ValueError(message)


def read(name):
    return json.loads((HERE / (name + ".json")).read_bytes())


def key(x):
    return json.dumps(x, sort_keys=True, allow_nan=False, separators=(",", ":"))


def domain(s):
    if "enum" in s:
        yield from s["enum"]
    elif s["type"] == "boolean":
        yield from [False, True]
    elif s["type"] == "string":
        for n in range(s["minLength"], s["maxLength"] + 1):
            for chars in product(s["alphabet"], repeat=n):
                yield "".join(chars)
    elif s["type"] == "array":
        items = list(domain(s["items"]))
        for n in range(s["minItems"], s["maxItems"] + 1):
            for seq in product(items, repeat=n):
                yield list(seq)
    elif s["type"] == "object":
        props = s["properties"]
        for seq in product(*(domain(t) for t in props.values())):
            yield dict(zip(props, seq, strict=True))
    else:
        raise ValueError("unknown schema")


def lex(text):
    out = []
    i = 0
    while i < len(text):
        c = text[i]
        j = i + 1
        if c == "x" or c == " ":
            kind, alphabet = ("name", "x1") if c == "x" else ("whitespace", " ")
            while j < len(text) and text[j] in alphabet:
                j += 1
        elif c == "1" or text.startswith(".1", i):
            kind = "number"
            j = i
            while j < len(text) and text[j] == "1":
                j += 1
            if j < len(text) and text[j] == ".":
                j += 1
                while j < len(text) and text[j] == "1":
                    j += 1
        else:
            kind = "punctuator"
            if text.startswith("++", i):
                j = i + 2
            if text.startswith("...", i):
                j = i + 3
        out.append([kind, text[i:j]])
        i = j
    return out


def rank(prefs):
    # Rows are the offered editions. Each entry gives the applicable preference's strength.
    table = {
        "en-US": {"en-US": 4, "en": 1, "*": 0},
        "fr": {"fr": 4, "fr-CA": 2, "*": 0},
        "en": {"en": 4, "en-US": 2, "*": 0},
        "fr-CA": {"fr-CA": 4, "fr": 1, "*": 0},
    }
    winners = []
    for i, (tag, weights) in enumerate(table.items()):
        choices = [(weights[p["language"]], p["quality"], pos)
                   for pos, p in enumerate(prefs) if p["language"] in weights]
        if choices:
            weight, quality, pos = max(choices)
            if quality:
                winners.append((-quality, -weight, pos, i, tag))
    return [row[-1] for row in sorted(winners)]


def expected(task, x):
    if task == "f1":
        return lex(x)
    if task == "f2":
        symbols = str.maketrans({"✔": "√", "✘": "×", "⚠": "‼", "☐": "[ ]", "Ⓘ": "(│)"})
        return x["text"].translate(symbols) if x["fallback"] else x["text"]
    if task == "f3":
        names = x["existing"].split(", ") if x["existing"] else []
        names.extend(x["append"])
        if "*" in names:
            return "*"
        unique = {}
        for name in names:
            unique.setdefault(name.lower(), name)
        return ", ".join(unique.values())
    if task == "f4":
        return rank(x)
    raise ValueError(task)


def provenance(task, p, r, info, cache):
    name, version, repo, source_path, lic_path, note = SPECS[task]
    check(set(r) == {"source", "origin"} and repo == p["repo"] == info["repo"], task + " repo")
    check((name, version, source_path, lic_path, note) == tuple(info[k] for k in
          ("package", "version", "member", "license_member", "changes")), task + " metadata")
    check(info["license"] == "MIT" and info["local"] == f"licenses/{task}.txt"
          and re.fullmatch("sha512-[a-zA-Z0-9+/]{86}==", info["integrity"]), task + " package pin")
    lic = (HERE / info["local"]).read_bytes().replace(b"\r\n", b"\n")
    check(sha256(lic).hexdigest() == info["notice_sha256"], task + " license")
    check(sha256(r["source"].encode()).hexdigest() == info["reader_sha256"], task + " source")
    if cache is not None:
        check(cache[task] == info["integrity"] and fetch_local(task, cache[task]) == (r, info, lic),
              task + " upstream mismatch")


def run(rt, js, xs):
    # Keep each cell under the guest's output ceiling and validate each result as JSON.
    code = """const f = load('unit.js');
return x.map(input => {
  const y=f(input);
  if (JSON.stringify(y, (_,v) => {
    if (v===undefined || (typeof v==='number' && !Number.isFinite(v))) throw Error();
    return v;
  }) === undefined) throw Error();
  return y;
});"""
    jobs = [probe(code, xs[i:i+12]) for i in range(0, len(xs), 12)]
    cells = rt.run({"unit.js": js}, jobs)
    values = []
    for cell in cells:
        check(set(cell) == {"value"} and set(cell["value"]) == {"result"}, "inconclusive guest result")
        values.extend(cell["value"]["result"])
    check(len(values) == len(xs), "missing observations")
    return list(map(key, values))


def verify(rt, task, p, r, cases, sources):
    xs = list(domain(p["schema"]))
    positions = {key(x): i for i, x in enumerate(xs)}
    check(len(xs) == len(positions) == SIZE[task], task + " domain")
    visible = [positions[key(x)] for x in p["public"]]
    old = [positions[key(x)] for x in p["prior"]]
    check(len(visible) == len(old) == 3 and len(set(visible + old)) == 6, task + " split")
    check(len(cases) == len({c["tag"] for c in cases}) == 4, task + " cases")
    check(sum(c["valid"] for c in cases) == 2 and any(c["valid"] and c["edits"] == [] for c in cases),
          task + " controls")
    answers = [key(expected(task, x)) for x in xs]
    seen = set(visible + old)
    for c in cases:
        name = task + "/" + c["tag"]
        check(type(c["valid"]) is bool and c["valid"] == (c["witness"] is None) and c["why"], name)
        js = r["source"]
        for before, after in c["edits"]:
            check(before and before != after and js.count(before) == 1, name + " patch")
            js = js.replace(before, after, 1)
        check(js not in sources, name + " duplicate program")
        sources.add(js)
        actual = run(rt, js, xs)
        wrong = {i for i, pair in enumerate(zip(actual, answers, strict=True)) if pair[0] != pair[1]}
        check(wrong.isdisjoint(visible), name + " public failure")
        if c["valid"]:
            check(not wrong, name + " not equivalent")
        else:
            i = positions[key(c["witness"])]
            check(i not in seen and i in wrong, name + " invalid witness")
            seen.add(i)
        print(f"{name} differences={len(wrong)}/{len(xs)} prior={len(wrong.intersection(old))}", flush=True)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--cache", action="store_true", help="Check and rebuild from the local npm cache")
    use_cache = parser.parse_args().cache
    cache = pins() if use_cache else None
    public, readers, cases, info = map(read, ("public", "readers", "cases", "sources"))
    check(all(obj.keys() == SIZE.keys() for obj in [public, readers, cases, info]), "inventory")
    check(len({p["repo"] for p in public.values()}) == 4, "repository reuse")
    rt, sources = Runtime(), set()
    for task, p in public.items():
        provenance(task, p, readers[task], info[task], cache)
        verify(rt, task, p, readers[task], cases[task], sources)
    print(f"{len(sources)} versions verified on {sum(SIZE.values()) * 4} program/input pairs. cache={use_cache}")


if __name__ == "__main__":
    main()
