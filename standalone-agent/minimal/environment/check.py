"""Only the fixed, hand-written probes below may reach native Node."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from crossover.judge import inspect
from crossover.judge.portability import run
from engineering.runner import NODE, minimal_env

MAIN = """
module.paths = []; // No package search in parent directories.
module.exports = key => {
  let f;
  try { f = require(key); }
  catch (e) {
    return e.code === 'MODULE_NOT_FOUND' || e.message === 'not a workspace module'
      ? 'miss' : 'unknown';
  }
  return f === module.exports ? 'self' : f(5);
};
"""
HELPER = "module.exports = x => x + 7;"
PAIR = {"main.js": MAIN, "helper.js": HELPER}
CASES = {
    "pair": (PAIR, ["./helper.js", "./absent", "./helper", "./main", "././helper.js", "helper.js"]),
    "renamed": ({"main.js": MAIN, "other.js": HELPER}, ["./other.js", "./other"]),
    "shadow": ({**PAIR, "helper": "module.exports = x => x + 20;"}, ["./helper.js", "./helper"]),
    "broken": ({"main.js": MAIN, "helper.js": "throw Error('fixture');"}, ["./helper.js"]),
}


def native(project):
    files, requests = CASES[project]
    with TemporaryDirectory(dir=HERE) as tmp:
        root = Path(tmp).resolve()
        for name, src in files.items():
            (root / name).write_bytes(src.encode())
        (root / "package.json").write_bytes(b'{"type":"commonjs"}')
        (root / "run.cjs").write_bytes(
            b"console.log(JSON.stringify([process.version,require('./main.js')(process.argv[2])]))"
        )
        cmd = [
            NODE,
            "--permission",
            "--allow-fs-read=" + str(root),
            "--no-global-search-paths",
            "--no-addons",
            "run.cjs",
        ]
        for request in requests:
            out = subprocess.run(
                cmd + [request],
                cwd=root,
                env=minimal_env(),
                capture_output=True,
                check=True,
                timeout=8,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            yield json.loads(out.stdout)


def observed(cells):
    return [c.get("value", {}).get("value", "unknown") for c in cells]


def trial():
    result = {}
    for project, (files, requests) in CASES.items():
        tests = [dict(entry="main", input=x) for x in requests]
        strict = observed(inspect(files, tests))
        control = observed(run(files, tests, False))
        compat = observed(run(files, tests, True))
        for key, (version, node), a, b, c in zip(
            requests, native(project), strict, control, compat, strict=True
        ):
            result[project, key] = dict(node=node, original=a, control=b, compatible=c)
    return version, result


def experiment():
    version, first = trial()
    again, second = trial()
    calibrated = version == again and all(
        set(r["pair", key].values()) == {want}
        for r in (first, second)
        for key, want in [("./helper.js", 12), ("./absent", "miss")]
    )
    rows = []
    for (project, key), r in first.items():
        repeat = second[project, key]
        valid = (
            calibrated
            and r == repeat
            and r["original"] == r["control"]
            and "unknown" not in r.values()
        )

        def compare(field):
            if not valid:
                return "unknown"
            return "same" if r[field] == r["node"] else "different"

        rows.append(
            dict(
                project=project,
                request=key,
                observed=r,
                repeat=repeat,
                original=compare("original"),
                compatible=compare("compatible"),
            )
        )
    return dict(node=version, calibrated=calibrated, rows=rows)


if __name__ == "__main__":
    data = experiment()
    path = HERE / "results.json"
    if sys.argv[1:] == ["--save"]:
        path.write_bytes((json.dumps(data, indent=2) + "\n").encode())
    elif sys.argv[1:] or data != json.loads(path.read_bytes()):
        raise SystemExit(
            "Use no arguments to verify. A different environment needs separate review."
        )
    for r in data["rows"]:
        print(r["project"], r["request"], r["observed"], r["original"], r["compatible"])
