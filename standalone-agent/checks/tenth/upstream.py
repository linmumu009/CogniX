"""Run upstream assertion bodies in the same closed VM, with module imports adapted."""
from __future__ import annotations
import re
from functools import lru_cache
from discovery.record import encode
from .sources import HERE, catalog, tree

SHIM = (HERE / "assertions.js").read_text("utf8")
EXTRA = {
    "bea6028": """const inc=load('functions/inc.js');
 for(const [v,r,w,o,i,b] of module.exports) strict(inc(v,r,o,i,b),w);""",
    "range-include": """const sat=load('functions/satisfies.js');
 for(const [r,v,o] of module.exports) strict(sat(v,r,o),true);""",
    "range-parse": """const valid=load('ranges/valid.js');
 for(const [r,w,o] of module.exports) strict(valid(r,o),w);""",
}


def adapt(h, p, t):
    k = catalog()[0][h]["project"]
    if k == "semver":
        if p.startswith("test/fixtures/"):
            cmd = EXTRA[h if h != "9c8692a" else p.split("/")[-1][:-3]]
            t = t.replace("require('../../internal/constants')", "load('internal/constants.js')")
            return "const module={};\n" + t + "\n" + cmd
        t = re.sub(r"^const .*? = require\('tap'\)\s*$", "", t, flags=re.M)
        return re.sub(
            r"require\('\.\./\.\./([\w./-]+)'\)",
            lambda m: "load(" + encode(m[1].removesuffix(".js") + ".js") + ")",
            t,
        )
    if k == "ramda":
        t = re.sub(r"^var \w+ = require\([^\n]+$", "", t, flags=re.M)
        # Two fast-check randomized properties need a different runner.
        if "fc.anything(" in t:
            t = t[: t.index("  const anythingInstanceArb =")] + "\n});\nskipped+=2;\n"
        imports = sorted(set(re.findall(r"\bR\.(\w+)", t)))
        return (
            "const R={"
            + ",".join(f"{v}:load('source/{v}.js').default" for v in imports)
            + "};\n"
            + t
        )
    if k == "format":
        if "require(" in t:
            return "const format=load('src/index.js'), d3=format;\n" + t[t.index('tape("') :]
        t = re.sub(r'^import .*?from "vitest";$', "", t, flags=re.M)
        return re.sub(
            r'^import (.*?) from "../src/index.js";$',
            r"const \1=load('src/index.js');",
            t,
            flags=re.M,
        )
    # Resolve only the selected exports; internmap and unrelated APIs are outside the slice.
    index = tree(h)["src/index.js"]
    aliases = {}
    for names, path in re.findall(r'export \{(.*?)\} from "\./(.*?)"', index):
        for part in names.split(","):
            a = part.strip().split(" as ")
            aliases[a[-1]] = f"load('src/{path}').{a[0]}"
    names = re.search(r'import \{(.*?)\} from "\.+/.*?src/index.js";', t)[1].split(", ")
    imports = "\n".join("const " + n + "=" + aliases[n] + ";" for n in names)
    return imports + "\n" + re.sub(r"^import .*?;$", "", t, flags=re.M)


@lru_cache(maxsize=64)
def suites(h, fix=True, v8=False):
    def select(t):
        if h == "73413b9" and not v8:
            # QuickJS uses a different decimal tie rule here. Both assertions are required in V8.
            t = re.sub(r"^  test.equal\(f\(-?12345000000\), .+;$", "  ++skipped;", t, flags=re.M)
        return t

    return {
        p: SHIM
        + "\n{\n"
        + adapt(h, p, select(t))
        + "\n}\nreturn JSON.stringify({count,suites,skipped,failures});"
        for p, t in tree(h, fix, True).items()
    }


def execute(runtime, h, files, fix=True):
    programs = suites(h, fix)
    entries = sorted(
        set(re.findall(r"""load\(['"]([^"']+\.js)['"]\)""", "\n".join(programs.values())))
    )
    compiled = runtime.compile(files, entries)
    rows = runtime.run(compiled, list(programs.values()))
    return {k: r.get("value", r) for k, r in zip(programs, rows, strict=True)}
