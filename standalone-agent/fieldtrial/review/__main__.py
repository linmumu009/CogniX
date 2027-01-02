"""Read the sealed fieldtrial-01 files after grading. Emit JSON to stdout only."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path

from decision_agent.model import parse_json
from discovery.record import load
from . import compare, recompute, require


def run(root, detail=False):
    base = root / "batch"
    seal = load(base / "seal.json")

    def registered(path):
        text = (root / path).read_text("utf8")
        require(sha256(text.encode()).hexdigest() == seal["hashes"][path], "changed " + path)
        return parse_json(text.lstrip("\ufeff"))

    tasks = {}
    for folder in ("work", "investigation", "anchor"):
        p, h = (registered(folder + "/" + k + ".json") for k in ("public", "private"))
        require(p.keys() == h.keys() and not tasks.keys() & p.keys(), folder + " task keys")
        tasks.update({k: (p[k], h[k]) for k in p})
    tools, spec = (registered("investigation/" + k + ".json") for k in ("tools", "authority"))
    records, scores, calibration, scoring = (load(base / (k + ".json")) for k in
                                             ("records", "scores", "calibration", "scoring"))
    stops = []
    for path in sorted((base / "stops").glob("*.json")):
        stop = load(path)
        require(type(stop["count"]) is int and path.name == f"{stop['count']:03d}.json",
                "pause filename")
        stops.append(stop)
    expected, extra = recompute(seal, records, scores, calibration, scoring, tasks, tools, spec,
                                stops=stops)
    compare(load(base / "analysis.json"), expected)
    if not detail:
        del extra["controls"]["detail"], expected["rows"]
    return dict(analysis_matches=True, **expected, **extra)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--detail", action="store_true", help="include per-path and B group checks")
    args = parser.parse_args()
    print(json.dumps(run(Path(__file__).resolve().parents[1], args.detail), allow_nan=False))


if __name__ == "__main__":
    main()
