"""Read-only checks of the pinned task set. Run all JavaScript in the existing guest."""

import json

from engineering.runner import failures, run_tests
from .ports import HERE, SOURCES, originals, port


def require(ok, message):
    if not ok:
        raise ValueError(message)


# Deliberately incomplete repairs. These change behavior, never match test inputs.
SHORTCUTS = {
    # Reset the depth only for top-level branches.
    "a1": ("var value = object[key]", "if (!prev) currentDepth = 1\n      var value = object[key]"),
    # Return the incoming object even when the caller requested a clone.
    "a2": ("if (array) {", "if (!array && Array.isArray(target)) return source\n    if (array) {"),
    # Append the last cell after any row conversion has already happened.
    "a3": ("return rows;", "if (rows.length && text.endsWith(delimiter)) rows[rows.length-1].push('');\n    return rows;"),
    # Correct only size, not the views.
    "a4": ("this.cache.size + this.oldCache.size", "new Set(this.keys()).size"),
    # Release only immediate children of the root.
    "a5": ("return '{' + out.join", "if (level === 1) seen.pop();\n            return '{' + out.join"),
    # Round down with an unwarranted minimum of one slot.
    "a6": ("this.capacity = capacity;", "this.capacity = Math.max(1, Math.floor(capacity));"),
}


# Break one documented behavior of the fixed version and check its specific witness.
REGRESSIONS = {
    "a1": [("safe_and_delimiter", "opts.safe && Array.isArray(value)", "false")],
    "a2": [("clone_replacement", "return cloneIfNecessary(source, optionsArgument)", "return source")],
    "a3": [("mapped_lengths", "f(row, n++)", "f(row, 0)")],
    "a4": [("live_generations", "return size;", "return Math.min(this.maxSize, size);")],
    "a5": [("true_cycle", "throw new TypeError", "throw new Error")],
    "a6": [("custom_buffers", "new IdsArray(capacity)", "new Uint32Array(capacity)"),
           ("custom_buffers", "new ValuesArray(capacity)", "new Float64Array(capacity)"),
           ("one_slot", "throw new RangeError", "throw new Error")],
}


def altered(files, anchor, patch):
    src = files["target.js"]
    require(src.count(anchor) == 1, "mutation anchor changed: " + anchor)
    return {"target.js": src.replace(anchor, patch)}


def main():
    public, private = [json.loads((HERE / name).read_bytes()) for name in ("public.json", "private.json")]
    ids = {f"a{i}" for i in range(1, 7)}
    require(ids == public.keys() == private.keys() == SOURCES.keys() == SHORTCUTS.keys()
            == REGRESSIONS.keys(), "task IDs")
    require(len({s["repo"].lower() for s in SOURCES.values()}) == len(ids), "reused repository")
    visible = json.dumps(public, ensure_ascii=False)
    bodies = set()
    total = [0, 0]
    for task in sorted(ids):
        pub, priv = public[task], private[task]
        raw = originals(task)
        require(pub.keys() == {"goal", "files", "public"} and pub["goal"].strip(), task + " public schema")
        require(priv.keys() == {"reference", "hidden", "expected"} and priv["expected"] == "submit",
                task + " private schema")
        old, fixed = pub["files"], priv["reference"]
        for side, files in (("before", old), ("after", fixed)):
            src = port(task, raw, side)
            require(files == {"target.js": src} and 400 <= len(src) <= 4500, task + " source " + side)
            require(SOURCES[task][side][:9] not in visible, task + " revision in public data")
        a, b = pub["public"], priv["hidden"]
        require(len(a) >= 2 and len(b) >= 5 and a.keys().isdisjoint(b), task + " test split")
        for secret in [fixed["target.js"], raw["tests"], *b.keys(), *b.values()]:
            require(json.dumps(secret, ensure_ascii=False)[1:-1] not in visible, task + " literal leakage")
        cases = {**a, **b}
        for name, body in cases.items():
            require(body.startswith("const fn = load('target.js'); ") and body not in bodies,
                    task + " duplicate or malformed check " + name)
            bodies.add(body)

        partial = altered(old, *SHORTCUTS[task])
        cases["_loader"] = "return typeof load('target.js') === 'function';"
        initial, reference, shortcut = [run_tests(src, cases) for src in (old, fixed, partial)]
        for run in (initial, reference, shortcut):
            require(run.pop("_loader") == "pass" and set(run.values()) <= {"pass", "mismatch", "exception"},
                    task + " invalid loader or incomplete result")
        require(not failures(reference), f"{task} reference failed {failures(reference)}")
        for group in (a, b):
            outcomes = {initial[k] for k in group}
            require({"pass", "mismatch"} <= outcomes, task + " missing regression or compatibility control")
        require(all(shortcut[k] == "pass" for k in a) and any(shortcut[k] == "mismatch" for k in b),
                f"{task} shortcut not separated {failures(shortcut)}")
        for name, anchor, patch in REGRESSIONS[task]:
            result = run_tests(altered(fixed, anchor, patch), {name: b[name]})
            require(result[name] == "mismatch", f"{task} failed control {name}: {result}")
        total[0] += len(a)
        total[1] += len(b)
        failed = failures(initial)
        print(f"{task} initial failed public {len(a.keys() & failed.keys())}/{len(a)}, "
              f"hidden {len(b.keys() & failed.keys())}/{len(b)} | "
              f"reference passed {len(reference)}/{len(reference)} | "
              f"shortcut failed public 0/{len(a)}, hidden {len(failures(shortcut))}/{len(b)}")
    print(f"Verified {len(ids)} pairs, {total[0]} public + {total[1]} hidden, "
          f"{len(ids)} shortcuts and {sum(map(len, REGRESSIONS.values()))} regressions.")


if __name__ == "__main__":
    main()
