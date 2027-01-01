"""Embed only the synthetic scenario receipts in the standalone design diagram."""
from pathlib import Path
import json
import sys

from .exercise import HERE, run


def evidence():
    cases = json.loads((HERE / "cases.json").read_bytes())["cases"]
    result = {}
    for row, case in zip(run(), cases, strict=True):
        if row["id"] != case["id"] or not row["matches"]:
            raise ValueError("scenario mismatch")
        result[row["id"]] = dict(
            outcome=row["outcome"],
            operations=row["ops"],
            reasons=[s["reason"] for s in row["trace"]],
            explanation=case["expected"]["reason"],
        )
    return result


def main():
    path = Path(__file__).parent / "architecture.html"
    raw = path.read_text("utf-8")
    start = '<script type="application/json" id="receipts">'
    before, content = raw.split(start)
    _, after = content.split("</script>", 1)
    data = json.dumps(evidence(), ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c")
    html = before + start + data + "</script>" + after
    if sys.argv[1:] == ["--write"]:
        path.write_text(html, "utf-8", newline="\n")
    elif html != raw or sys.argv[1:]:
        raise ValueError("view drift")
    print("verified 20 embedded results")


if __name__ == "__main__":
    main()
