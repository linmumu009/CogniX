"""Standalone local comparison. Only structured outcomes and readings are embedded."""
from discovery.record import encode, load
from .analysis import grouped
from .design import HERE, BATCH, ARMS, check, bank

KEEP = """id arm good wrong ask held op why wrong_edit reviewed shared shown remaining
tokens requests length reasoning fixed regress persist conflict revised extra_fail
ms unknown input output""".split()


def payload(data, archive, readings, unseen):
    groups = grouped(data["rows"])
    src = {r["id"]: r for r in archive["records"]}
    cases = bank()
    result = []
    for arms in groups:
        p = arms["P"]
        r = src[p["group"]]
        item = {
            k: p[k]
            for k in (
                "group",
                "model",
                "mode",
                "panel",
                "rep",
                "task",
                "repo",
                "draft",
                "need",
                "evidence",
                "eligible",
                "exposed",
                "known_hit",
                "used",
                "available",
            )
        }
        item["owner"] = cases[p["task"]].source
        item["original"] = p["origin"][:9]
        item["end"] = {}
        item["points"] = [
            {k: v[k] for k in ("x", "start", "target", "known")}
            for v in r.get("measure", {}).get("points", [])
        ]
        for a in ARMS:
            t = arms[a]
            u = {k: t[k] for k in KEEP}
            u["question"] = next(e["question"] for e in r["rows"] if e["id"] == u["id"])
            outcome = unseen["outcomes"].get(u["id"])
            if outcome:
                u["probe"] = dict(
                    n=outcome["n"],
                    first=outcome["first"],
                    failed=sum(outcome[k] for k in ("differences", "errors", "unknown")),
                )
            observed = readings[p["group"]].get(t["binding"], {})
            u["final"] = [
                {k: v[k] for k in ("draft", "status") if k in v} for v in observed.get("points", [])
            ]
            item["end"][a] = u
        result.append(item)
    return dict(physical=data["physical"]["all"], groups=result)


def render(data, archive, readings, unseen):
    raw = (
        encode(payload(data, archive, readings, unseen))
        .replace("<", r"\u003c")
        .replace(">", r"\u003e")
        .replace("&", r"\u0026")
    )
    text = (HERE / "view.html.in").read_text("utf8")
    check(text.count("@@VIEW_DATA@@") == 1, "ambiguous template")
    return text.replace("@@VIEW_DATA@@", raw)


def verify(create=False):
    text = render(
        *(load(BATCH / (name + ".json")) for name in ("analysis", "records", "points", "unseen"))
    )
    path = HERE / "RESULTS.html"
    if create and not path.exists():
        with path.open("x", encoding="utf8", newline="\n") as stream:
            stream.write(text)
    check(text == path.read_text("utf8"), "changed display")
    print("display verified", len(text.encode("utf8")), flush=True)


if __name__ == "__main__":
    verify(create=True)
