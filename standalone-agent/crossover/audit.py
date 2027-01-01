"""Cross-check all joins and derived artifacts without desktop access or network."""
from pathlib import Path
from tempfile import TemporaryDirectory

from discovery.record import digest, encode, load
from .__main__ import BATCH, combine, locked, reconstruct
from .analysis.summarize import run
from .protocol import CAP, MODELS, check
from .supplement import EXTRA_CHECKS, alternatives, diagnostic, paired_files


def verify_companions(rows, grades, v8, portable):
    check([r["id"] for r in portable] == [g["id"] for g in grades], "portability pairing")
    for g,p in zip(grades,portable,strict=True):
        check(p["binding"] == g["binding"] and p["version"] == g["version"]
              and all(g[k] == v for k,v in p["original"].items()), "different original score")
        check(p["changed"] == (g["ok"] != p["compatible"]["ok"]), "invalid effect")
    submitted = [a for a in rows if a["op"] == "submit"]
    for a,v in zip(submitted, v8["rows"], strict=True):
        check(v["id"] == a["id"] and v["version"] == digest(a["files"]), "wrong V8 submission")
    return dict(v8_rows=len(submitted), differing_items=sum(len(r["differ"]) for r in v8["rows"]),
                portability_changes=sum(p["changed"] for p in portable))


def main():
    seal, archive = locked(), load(BATCH/"records.json")
    anon, results = reconstruct(seal, archive)
    grades = load(BATCH/"grades.json")
    scored = combine(seal, results, grades)
    check(load(BATCH/"scored.json") == scored, "scores changed")
    primary = {g["id"]:g for g in scored}
    check([a["id"] for a in anon] == [g["id"] for g in grades], "anonymous order")
    calls = [(g, c["reply"]) for g in scored for c in results[g["id"]]["calls"]]
    paid = sum(g["calls"] for g in scored)
    check(paid == len(calls) == archive["debited"] <= CAP, "usage discrepancy")
    stats = {}
    for m in MODELS:
        answers = [c for g,c in calls if g["model"]==m]
        stats[m] = dict(calls=len(answers),
                        alias_mismatch=sum(c.get("reported",m) != m for c in answers),
                        alias_missing=sum("reported" not in c for c in answers))
        for k in ("input","output","cached","reasoning","tokens","ms"):
            stats[m][k] = [sum(c.get(k,0) for c in answers),sum(k not in c for c in answers)]
    other = load(BATCH/"secondary.json")
    check(other["scores"] == digest(scored) and other["stages"] == diagnostic(scored)
          and other["pairs"] == paired_files(scored) and other["alternatives"] == alternatives(scored)
          and other["stress"]["bank"] == digest(load(EXTRA_CHECKS)), "secondary drift")
    extra = other["stress"]["rows"]
    check([g["id"] for g in extra] == [a["id"] for a in anon if not a["task"].startswith("k")],
          "extra coverage")
    for e in extra:
        g = primary[e["id"]]
        check(e["initial"] == g["ok"] and e["version"] == g["version"]
              and e["combined"] == (g["ok"] and not e["extra_failed"]), "extra mismatch")
    portability = load(BATCH/"portability.json")
    paired = verify_companions(anon, grades, load(BATCH/"v8.json"), portability)
    compatible = load(BATCH/"compatible-extra.json")
    for row, p in zip(compatible, (p for p in portability if p["version"]), strict=True):
        check(row["id"] == p["id"] and row["version"] == p["version"] and
              row["original"] == p["original"]["ok"] and row["compatible"] == p["compatible"]["ok"]
              and row["combined"] == (row["compatible"] and not row["extra_failed"]),
              "compatibility join mismatch")
    paired.update(compatible_cases=sum(r["test_count"] for r in compatible),
                  compatible_pass=sum(r["combined"] for r in compatible))
    with TemporaryDirectory() as tmp:
        target = Path(tmp)/"rebuilt"
        run(BATCH/"scored.json", target)
        for f in ("REPORT.md","summary.json"):
            check((target/f).read_bytes() == (BATCH/"analysis"/f).read_bytes(), "report drift")
    print(encode(dict(calls=paid, models=stats, archive=digest(archive), **paired)))


if __name__ == "__main__":
    main()
