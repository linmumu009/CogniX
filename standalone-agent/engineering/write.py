"""One durable, fixed-name write on the disposable work copy. No model code is run."""

import json
import os
from pathlib import Path
import sys


def publish(path: Path, text: str) -> None:
    temp = path.with_suffix(path.suffix + ".new")
    with temp.open("xb") as out:
        out.write(text.encode("utf8"))
        out.flush()
        os.fsync(out.fileno())
    os.replace(temp, path)


if __name__ == "__main__":
    batch = json.loads(sys.stdin.buffer.read())
    targets = [Path(n) for n in batch["files"]]
    if not targets or any(
        p.parent != Path(".")
        or p.suffix not in (".cjs", ".js")
        or p.is_symlink()
        or not p.is_file()
        for p in targets
    ):
        raise ValueError("not a checkout")
    # Only a single-file edit can be interrupted in the comparison.
    if batch["cut"] == "before":
        os._exit(82)
    for name, contents in batch["files"].items():
        publish(Path(name), contents)
    if batch["cut"] == "after":
        os._exit(82)
