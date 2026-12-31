"""Optional source extraction from the local, pinned Git objects. Replay uses only the archive."""

from functools import lru_cache
from pathlib import Path
from checks.green_review.source import RELEASES, read_upstream
from checks.green_review.compatibility import publish_or_check
from decision_agent.model import parse_json
from discovery.record import digest

HERE = Path(__file__).resolve().parent
FILE = HERE / "upstream.json"
RANGES = {
    "groups": ("commander", "tests/helpGroup.test.js", None),
    "origins": ("commander", "tests/options.dual-options.test.js", None),
    "terms": ("commander", "tests/help.commandTerm.test.js", None),
    "wraps": ("commander", "tests/help.boxWrap.test.js", None),
    "lines": ("diff", "test/diff/line.js", None),
    "folds": ("yaml", "tests/doc/foldFlowLines.ts", 84),
}


def extract():
    data = {}
    for name, (pkg, path, last) in RANGES.items():
        repo, tag, commit, _ = RELEASES[pkg]
        full = read_upstream(pkg, commit, path)
        data[name] = {
            "repo": repo,
            "package": pkg,
            "tag": tag,
            "commit": commit,
            "path": path,
            "full": digest(full),
            "last": last,
            "source": "\n".join(full.splitlines()[:last]) + "\n",
        }
    return data


@lru_cache(None)
def tests():
    return parse_json(FILE.read_text("utf8"))


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    publish_or_check(FILE, extract(), p.parse_args().create)
