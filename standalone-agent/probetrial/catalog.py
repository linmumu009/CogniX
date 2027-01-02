"""Make task packages. The executor takes no grade labels, edits, witnesses or private tests."""
from copy import deepcopy
from pathlib import Path
from string import ascii_letters, digits, punctuation
from discovery.record import digest, encode, load
from .machine import program
from .domain import Domain, check

HERE = Path(__file__).resolve().parent
BATCH = HERE / "batch"
PAST = HERE.parent / "feedbacktrial"
BANKS = ("text", "values")
PROFILES = {"new": 16, "archive": 8, "mirror": 8}
# Only express public calls whose argument shapes match the old experiment API.
PUBLIC_ARGUMENTS = {
    "t1": ["north-west gate"],
    "t2": ["root\n  sub\n    leaf", "alpha\nbeta"],
    "t3": [],
    "t4": ["\t\tentry", " a  b "],
    "t5": ["blue river", ""],
    "v1": [[[7, 1, 2]], [[], [], []], [[2], [2, 3]]],
    "v2": [[0, 2, 3, 4, 5], [1, 0, 7, 9], [2, 0, 3, 4, 6]],
    "v3": [],
    "v4": [[3, 1, 3, 8], [7], [9, 1, 2, 7]],
    "v5": [[3, 2, 3, 1], [4, 4], []],
}
TEXT = ascii_letters + digits + punctuation + " \t\r\nΩéß中あ🙂\u0301\u200b\u2028"


def edited(source, edits):
    for a, b in edits:
        check(a and a != b and source.count(a) == 1, "non-unique patch")
        source = source.replace(a, b, 1)
    return source


def item(key, contract, schema, public, prior, programs):
    d = Domain(schema)
    points = public + prior
    check(len({d.rank(x) for x in points}) == len(points), "duplicate old input")
    check(d.size >= len(points) + 6, "too few unseen values")
    return dict(
        id=key,
        contract=digest(contract),
        schema=schema,
        public=public,
        prior=prior,
        programs=programs,
    )


def fresh():
    plans, labels = {}, {}
    for part in BANKS:
        path = HERE / part
        public, readers, candidates = [
            load(path / (n + ".json")) for n in ("public", "readers", "cases")
        ]
        check(public.keys() == readers.keys() == candidates.keys(), "unmatched bank")
        for task, p in public.items():
            check(len(p["public"]) == len(p["prior"]) == 3, "unbalanced prefix")
            source = readers[task]["source"]
            versions = set()
            for c in candidates[task]:
                content = edited(source, c["edits"])
                h = digest(content)
                key = digest(["new", task, c["tag"], h])[:16]
                check(h not in versions and key not in plans, "duplicate revision")
                versions.add(h)
                plans[key] = item(
                    key,
                    p["contract"],
                    p["schema"],
                    p["public"],
                    p["prior"],
                    [program(content), program(source)],
                )
                check(
                    type(c["valid"]) is bool and (c["witness"] is None) == c["valid"],
                    "missing witness",
                )
                labels[key] = dict(
                    repo=p["repo"],
                    task=task,
                    bank=part,
                    tag=c["tag"],
                    valid=c["valid"],
                    original=content == source,
                    witness=c["witness"],
                    why=c["why"],
                )
    return plans, labels


def old_schema(schema, visible):
    s = deepcopy(schema)
    s.pop("required")
    check(s.pop("additionalProperties") is False, "open dictionary")
    k = next(iter(s["properties"]))
    d = s["properties"][k]
    if d["type"] == "string":
        d["minLength"] = 0
        d["alphabet"] = "".join(dict.fromkeys(TEXT + "".join(x[k] for x in visible)))
    return s


def archive():
    from feedbacktrial.design import bank

    cases = bank("tv")
    old = PAST / "batch"
    original = load(old / "records.json")
    stats = load(old / "analysis.json")
    extra = load(old / "unseen.json")
    check(digest(original) == stats["archive"], "altered old trace")
    scores = {r["id"]: r for r in stats["rows"] if r["panel"] == "n"}
    plans, labels, exclusions = {}, {}, []
    for r in original["records"]:
        if not r.get("rows") or r["rows"][0]["id"] not in scores:
            continue
        p = scores[r["rows"][0]["id"]]
        check(p["arm"] == "P", "old prefix")
        t = p["task"]
        c = cases[t]
        if not p["draft"] or not c.source:
            exclusions.append(
                dict(
                    group=p["group"],
                    task=t,
                    model=p["model"],
                    reason="no_draft" if not p["draft"] else "no_authority",
                )
            )
            continue
        seen = [pt["x"] for pt in r["measure"]["points"]]
        raw = load(PAST / ("text" if t.startswith("t") else "values") / "schema.json")[t]
        field = next(iter(raw["properties"]))
        public = [
            {field: x}
            for x in PUBLIC_ARGUMENTS[t]
            if encode({field: x}) not in {encode(x) for x in seen}
        ]
        schema = old_schema(raw, public + seen)
        distinct = {}
        for u in sorted(r["rows"], key=lambda v: "PSKA".index(v["arm"])):
            if u["op"] != "submit":
                continue
            x = scores[u["id"]]
            version = digest(u["files"])
            check(version == x["binding"], "old version")
            if version in distinct:
                labels[distinct[version]]["arms"] += x["arm"]
                continue
            key = digest(["archive", r["id"], version])[:16]
            distinct[version] = key
            programs = [
                dict(files=u["files"], api=c.public["api"]),
                dict(files=c.public["files"], api=c.tools[c.source]),
            ]
            plans[key] = item(key, c.public["goal"], schema, public, seen, programs)
            more = extra["outcomes"][x["id"]]
            stronger = bool(
                x["both"] and not (more["differences"] + more["errors"] + more["unknown"])
            )
            labels[key] = dict(
                repo=c.repo,
                task=t,
                bank=p["model"],
                mode=p["mode"],
                rep=p["rep"],
                valid=x["good"],
                stronger=stronger,
                initial=x["arm"] == "P",
                arms=x["arm"],
                origin=x["id"],
                group=p["group"],
                previous=p["conflict"],
                old=x["conflict"],
                escaped=p["conflict"] and x["wrong"] and not x["conflict"],
            )
    check(len(exclusions) == 41 and sum(x["initial"] for x in labels.values()) == 55, "old scope")
    return plans, labels, exclusions


def collect(panel):
    if panel == "new":
        plans, labels = fresh()
        return plans, labels, []
    if panel == "mirror":
        plans, labels = fresh()
        mirror, grades = {}, {}
        for k, label in labels.items():
            if label["valid"]:
                continue
            key = digest(["mirror", k])[:16]
            mirror[key] = dict(plans[k], id=key, programs=list(reversed(plans[k]["programs"])))
            grades[key] = dict(label, valid=True, original=True, twin=k)
        return mirror, grades, []
    check(panel == "archive", "unknown evidence bank")
    return archive()
