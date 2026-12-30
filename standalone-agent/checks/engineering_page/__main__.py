"""Read-only by default. Only --write updates the local HTML report."""
import argparse
from . import PAGE, dataset, render
from checks.engineering.ledger import check

if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--write", action="store_true")
    args = p.parse_args()
    data = dataset()
    page = render(data)
    if args.write:
        PAGE.write_text(page, encoding="utf8", newline="\n")
    check(PAGE.read_text("utf8") == page, "report differs from trial receipts")
    print(PAGE.name, len(data["rows"]), "checked trials", len(page.encode("utf8")), "bytes")
