"""Read static dependencies. Compile JS to a closed module table for disposable guest VMs."""
from __future__ import annotations
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
import json
import posixpath
import re
import subprocess
from threading import Lock

from discovery.record import encode
from engineering.runner import NODE, minimal_env
from responsibility.lab import Change, worker

HERE = Path(__file__).resolve().parent
TYPESCRIPT = "3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675"
IMPORT = re.compile(r"""(?:\bfrom\s*|\bimport\s*|\brequire\s*\(\s*)['"](\.{1,2}/[^"'\n]+)['"]""")
LOAD = re.compile(r"""require\s*\(\s*(['"])(\.{1,2}/[^"'\n]+)\1\s*\)""")


@lru_cache(maxsize=1)
def compiler():
    for base in (HERE, *HERE.parents[:2]):
        p = base / "node_modules/typescript/lib/typescript.js"
        if p.is_file():
            if sha256(p.read_bytes()).hexdigest() != TYPESCRIPT:
                raise ValueError("unexpected JS transpiler")
            return p
    raise FileNotFoundError("install TypeScript 5.9.3")


def target(path, rel):
    result = posixpath.normpath(posixpath.join(posixpath.dirname(path), rel))
    return result if result.endswith(".js") else result + ".js"


@lru_cache(maxsize=5000)
def deps(path, source):
    return tuple(dict.fromkeys(target(path, t) for t in IMPORT.findall(source)))


def closure(files, entries):
    todo = list(entries)
    seen = set()
    while todo:
        p = todo.pop()
        if p not in seen and p in files:
            seen.add(p)
            todo.extend(deps(p, files[p]))
    return sorted(seen)


class Invalid(Exception):
    """An editable syntax diagnostic, separate from a failed tool invocation."""


class Runtime:
    def __init__(self, observe=worker):
        self.observe = observe
        self.objects = {}
        self.lock = Lock()

    def compile(self, files, entries, extra=()):
        required = closure(files, entries)
        names = sorted(set(required) | set(extra))
        with self.lock:
            todo = [(n, files[n]) for n in names if (n, files[n]) not in self.objects]
            if todo:
                path = HERE / "compile.cjs"
                p = compiler()
                out = subprocess.run(
                    [
                        NODE,
                        "--permission",
                        "--allow-fs-read=" + str(path),
                        "--allow-fs-read=" + str(p),
                        str(path),
                        str(p),
                    ],
                    cwd=HERE,
                    env=minimal_env(),
                    input=encode(todo).encode(),
                    capture_output=True,
                    timeout=35,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                if out.returncode or len(out.stdout) > 8000000:
                    raise RuntimeError("transpiler failed")
                for pair, response in zip(todo, json.loads(out.stdout), strict=True):
                    if "code" in response:
                        path = pair[0]
                        response["code"] = LOAD.sub(
                            lambda m: "require(" + encode(target(path, m[2])) + ")",
                            response["code"],
                        )
                    self.objects[pair] = response
            for n in names:
                error = self.objects[n, files[n]].get("error")
                if error:
                    raise Invalid(n + " " + error)
            return {n: self.objects[n, files[n]]["code"] for n in required}

    def run(self, compiled, programs):
        c = Change("", {}, compiled, {})
        out = []
        for i in range(0, len(programs), 24):
            out.extend(self.observe(c, [(1, body) for body in programs[i : i + 24]]))
        return out


def probe(api, point):
    return (
        "const x=JSON.parse("
        + encode(encode(point))
        + ");\n"
        + "const call=(load,x)=>{\n"
        + api
        + "\n};\n"
        + "return JSON.stringify({result:await call(load,x)},(_k,v)=>v===undefined?'$undefined':"
        "typeof v==='number'&&!Number.isFinite(v)?'$'+v:v);"
    )
