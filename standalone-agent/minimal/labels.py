"""Post hoc challenge to using the model's 'contract' tag itself as delegated authority."""
import json
from checks.responsibility import ledger as green
from discovery.record import digest
from .core import stamp
from .history import ARCHIVE, HERE, ledger, replay_probes, require, tickets

GREEN = "8b3e2e17c1bc3d7481eee8eae5874166dcbd0bea4997b4c1625d1e9e529605ff"
GRADES = "507f5f98906db8187318c3bf4aa8e09f772c7431aa865a2c28945fb3ccf6f864"


def transfer():
    """Additional diagnostic on the five initial model drafts, never an input to admission."""
    archive = ledger.records()
    require(stamp(archive) == ARCHIVE, "lineage changed")
    results = {}
    for r in archive:
        trial = r["trial"]
        if not r["arms"] or trial["start"] != "sample":
            continue
        name = trial["name"]
        rounds = r["arms"]["discover"]["investigations"]
        d = {"kinds": [p["kind"] for rd in rounds for p in rd["experiments"]]}
        for label, fault in (("before", True), ("corrected", False)):
            change = tickets.get(name).change(tickets.paired(name, fault))
            d[label], _ = replay_probes(change, rounds, False)
        d["own"] = [item["status"] for rd in rounds for item in rd["results"]]
        results[trial["key"]] = d
    return results


def screen(fixed, tags):
    return {
        "fixed": fixed,
        "any": bool(tags),
        "contract": "contract" in tags,
        "legacy": "legacy" in tags,
        "fixed_or_contract": fixed or "contract" in tags,
    }


def review():
    """No code execution on the 146 starts. Recount initial alerts, before any repair."""
    records = green.records()
    grades = json.loads((green.HERE / "grades.json").read_bytes())
    require(stamp(records) == GREEN and stamp(grades) == GRADES, "green archive changed")
    totals = {}
    for row, grade in zip(records, grades["blocks"], strict=True):
        trial = row["trial"]
        key = trial["key"]
        start = grade["initial"]
        require(
            key == grade["key"]
            and grade["receipt"] == digest(row)
            and start["revision"] == row["initial"]
            and not start["public"],
            "wrong initial",
        )
        detected = set()
        for stage in row["arms"]["discover"]["investigations"]:
            for p, f in zip(stage["experiments"], stage["results"], strict=True):
                require(
                    f["binding"] == row["binding"] and f["probe"] == digest(p), "foreign result"
                )
                if f["status"] == "witness":
                    require(
                        digest(f["observations"]) == digest(f["repeated"]), "missing reproduction"
                    )
                    detected.add(p["kind"])
        gates = screen(bool(start["fixed"]), detected)
        panel = totals.setdefault(trial["panel"], dict(good=0, bad=0, blocks={}))
        group = "good" if start["pass"] else "bad"
        panel[group] += 1
        for gate, blocked in gates.items():
            block = panel["blocks"].setdefault(gate, dict(good=[], bad=[]))
            if blocked:
                block[group].append(key)
    return totals


def run():
    return {"transfers": transfer(), "archive_only": review()}


if __name__ == "__main__":
    data = run()
    require(data == json.loads((HERE / "labels.json").read_bytes()), "tag comparison changed")
    print(data["transfers"])
    for name, p in data["archive_only"].items():
        print(
            name,
            "held good / held bad",
            {g: (len(b["good"]), len(b["bad"])) for g, b in p["blocks"].items()},
        )
