"""Re-evaluate retained trials offline, optionally rebuilding all copies."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

from comparison.broker import load, question, save
from comparison.domain import fixture, prompt
from comparison.episode import Trial, simple
from comparison.fixed import MODES, compare
from comparison.native import CLIENTS, ROOT
from comparison.recovery import CASES, snapshots
from comparison.study import files, generate
from comparison.wire import encode
from copy_agent.files import Data, stamp
from proposal_agent.ledger import answer_ok

from .field_truth import as_list, audit_repair, can_pay, keys, witness
from .study_audit import check, check_copy, numbering

FIELD = ROOT / "checks" / "field"
Fixed = list[Data]
Row = tuple[Data, Data]
HEX = r"[0-9a-f]{64}"
# From the manifest committed in b535cbf, before the first retained request.
FROZEN = "9577593d0a7aba9a1473cc0da2192368c6eebe1975101bee236f6fc20fc87705"


def read_lines(p: Path) -> Fixed:
    return [json.loads(s) for s in p.read_bytes().splitlines()]


def export_lines(p: Path, items: Fixed) -> None:
    data = "".join(encode(x) + "\n" for x in items)
    check(
        not re.search(
            r"(?i)(?:[a-z]:[/\\]|https?://|api.?key|authorization|bearer\s|USERPROFILE|appdata|sk-[a-z0-9_-]{16,})",
            data,
        ),
        "unexpected text",
    )
    with p.open("xb") as f:
        f.write(data.encode())


def verify_fixed(sealed: Data, fixed: Fixed, journals: Fixed, exercise: bool) -> None:
    expected = [(s, m) for s in sealed["tasks"]["decisions"] for m in MODES]
    check([(x["seed"], x["type"]) for x in fixed] == expected, "decision denominator")
    for x in fixed:
        can_pay(x)
        if exercise:
            new = compare(x["seed"], x["type"])
            for arm in ("agent", "greedy", "specialist"):
                new[arm]["us"] = x[arm]["us"]
            check(new == x, "different policy on replay")
    check(
        len(journals) == 16 and [x["case"] for x in journals] == list(range(16)),
        "journal denominator",
    )
    for r, c in zip(journals, CASES, strict=True):
        check(
            tuple(r[k] for k in ("mode", "expiry", "phase", "query", "want")) == c,
            "changed recovery scenario",
        )
    if exercise:
        check(snapshots() == journals, "different action at crash boundary")


def charge_check(
    case: Data, row: Data, seen: dict[str, Data], home: Path | None, root_key: Data | None
) -> None:
    arm = row["arm"]
    native = arm in CLIENTS
    calls = row["calls"]
    check(row["id"] == case["id"] and arm in case["order"], "foreign trial")
    common = {
        "id",
        "arm",
        "calls",
        "attempts",
        "history",
        "readings",
        "final",
        "reasons",
        "protocol",
        "decision_us",
        "status",
        "copy",
        "verified",
        "verify_us",
        "duration_us",
        "fixture_us",
        "plan",
    }
    check(
        set(row)
        == (common | ({"records", "checked_pairs", "witness"} if row["verified"] else set())),
        "unexpected trial fields",
    )
    for k in ("duration_us", "decision_us", "verify_us", "fixture_us", "attempts", "readings"):
        check(type(row[k]) is int and row[k] >= 0, "invalid counter")
    check(row["duration_us"] >= row["decision_us"] + row["verify_us"], "overlap in timers")
    check(len(calls) <= 3 and (arm != "simple" or not calls), "extra model draws")
    check(row["duration_us"] >= row["verify_us"] >= 0 and row["decision_us"] >= 0, "missing timers")
    if row["verified"]:
        check(row["duration_us"] - row["verify_us"] <= 310_000_100, "late proposal")
    if arm == "simple":
        check(not row["history"] and not row["protocol"], "hidden assistance")
    elif not native:
        check(calls and not row["protocol"], "wrong run path")
    history: list[tuple[str, Data]] = []
    tool_events = []
    prior_read = False
    for i, event in enumerate(calls, 1):
        check(
            set(event)
            == {
                "request",
                "question",
                "reply",
                "wall_us",
                "context",
                "instruction_digest",
                "reuse",
            },
            "unknown event data",
        )
        reference = event["request"]
        check(
            all(re.fullmatch(HEX, event[k]) for k in ("request", "question", "instruction_digest")),
            "digest format",
        )
        physical = {k: v for k, v in event.items() if k != "reuse"}
        tag = arm if native else "paired"
        origin = {"key": (case["id"], tag, i), "record": physical}
        check(
            type(event["reuse"]) is bool
            and type(event["context"]) is int
            and 0 <= event["context"] <= 54000,
            "invalid request metadata",
        )
        if event["reuse"]:
            check(not native and seen.get(reference) == origin, "bad reuse")
        else:
            check(reference not in seen, "duplicate debit")
            seen[reference] = origin
        if not native:
            query = question(
                prompt(fixture(case["seed"], case["family"]).card),
                history,
                "",
                not prior_read and len(history) < 2,
            )
            check(
                event["context"] == 0
                and event["instruction_digest"] == stamp("")
                and stamp(query) == event["question"],
                "different same-model input",
            )
        if home and root_key:
            debit = load(home / "calls" / (reference + ".debit"))
            check(
                debit
                == {
                    **root_key,
                    "instance": case["id"] + "/" + tag,
                    "turn": i,
                    "question": event["question"],
                }
                and stamp(debit) == reference,
                "misattributed request",
            )
            check(
                load(home / "calls" / (reference + ".answer")) == physical, "misattributed answer"
            )
        r = event["reply"]
        check(
            set(r)
            <= {"kind", "value", "error", "ms", "total_tokens", "input_tokens", "output_tokens"},
            "surplus provider fields",
        )
        check(r.get("output_tokens", 0) <= 4608 and event["wall_us"] > 0, "model budget")
        check(
            all(
                type(r[k]) is int and r[k] >= 0
                for k in ("input_tokens", "output_tokens", "total_tokens", "ms")
                if k in r
            ),
            "bad usage",
        )
        if all(k in r for k in ("input_tokens", "output_tokens", "total_tokens")):
            check(r["input_tokens"] + r["output_tokens"] == r["total_tokens"], "inconsistent usage")
        tool_events.append("turn")
        if "error" in r:
            check(
                not row["verified"]
                and row["final"] is None
                and row["status"] in (r["error"], "timeout")
                and "kind" not in r
                and "value" not in r
                and i == len(calls)
                and re.fullmatch(r"[a-z0-9-]{1,24}", r["error"]),
                "discarded error",
            )
            continue
        check(answer_ok("numeric", r["value"]), "invalid proposal channel")
        if r["kind"] == "probe":
            check(not prior_read, "repeated measurement requested")
            if len(history) >= len(row["history"]):
                check(not row["verified"] and i == len(calls), "lost tool receipt")
                continue
            arg, result = row["history"][len(history)]
            check(arg == encode(r["value"]), "tool input substituted")
            tool_events.append("tool")
            history.append((arg, result))
            prior_read = "actual" in result
        else:
            check(r["kind"] == "final" and i == len(calls), "premature final")
            check(
                row["final"] == r["value"] or (not row["verified"] and row["final"] is None),
                "changed answer",
            )
    if arm != "simple":
        if row["status"] in {"no_measurement", "delivered"} or row["status"].startswith("invalid_"):
            check(
                calls
                and calls[-1]["reply"].get("kind") == "final"
                and row["final"] == calls[-1]["reply"]["value"],
                "unbacked final",
            )
        elif row["status"] not in (
            {"timeout", "client", "protocol", "transcript"} if native else {"timeout", "rejected"}
        ):
            check(calls and calls[-1]["reply"].get("error") == row["status"], "unknown failure")
        check(len(history) == len(row["history"]), "unexpected tool call")
        if native and row["status"] not in {"client", "protocol", "transcript", "timeout"}:
            check(
                row["protocol"] == tool_events and all(x["context"] > 0 for x in calls),
                "client did not round trip",
            )
    check(sum(e["wall_us"] for e in calls) <= row["duration_us"] + 10000, "discarded model wait")


def inspect_live(case: Data, home: Path, row: Data) -> None:
    task = fixture(case["seed"], case["family"])
    site = home / f'{case["id"]}-{row["arm"]}'
    scope = {"case": case, "arm": row["arm"], "task": case["seal"]}
    check(load(site / "manifest.json") == scope, "wrong run binding")
    folder = site / "evidence"

    def fact(name: str) -> Data:
        data = load(folder / (name + ".json"))
        check(data["scope"] == stamp(scope), "receipt scope")
        return data

    if row["readings"]:
        check(fact("debit")["cost"] == 1, "measurement not charged")
        row["plan"] = fact("prediction")["plan"]
        a, b, probe, _ = row["plan"]
        world = task.arms[case["side"]]
        forecasts = [numbering(probe, keys(k, task.card["shape"][0])) for k in (a, b)]
        read = numbering(probe, world.before)
        check(
            fact("prediction")["forecasts"] == forecasts and fact("reading")["actual"] == read,
            "invalid predictions or reading",
        )
        if row["history"]:
            recorded = row["history"][-1][1]
            check(
                fact("reading")["actual"] == recorded["actual"]
                and fact("prediction")["forecasts"] == recorded["forecasts"],
                "lost prediction",
            )
            if row["arm"] == "checked":
                check(
                    fact("belief")
                    == {
                        "scope": stamp(scope),
                        "remaining": [as_list(world.before)],
                        "withdrawn": [as_list(task.arms[1 - case["side"]].before)],
                        "witness": witness(forecasts[0], read),
                    },
                    "lost correction",
                )
    else:
        check(not list(folder.iterdir()), "unattributed evidence")
        row["plan"] = None
    expected_files = {"prediction", "reading", "debit"} if row["readings"] else set()
    if row["arm"] == "checked" and row["readings"]:
        expected_files.add("belief")
    if row["verified"]:
        expected_files.update({"approval", "book-copy"})
    check(
        {p.name for p in folder.iterdir()} == {i + ".json" for i in expected_files},
        "unexpected receipt",
    )
    if row["arm"] == "simple":
        check(row["plan"] == simple(task.card), "not simple")
    if row["verified"]:
        check(
            fact("approval")
            == {
                "scope": stamp(scope),
                "belief": row["final"][1],
                "witness": row["witness"],
                "repair": row["final"][-1],
            },
            "approval differs",
        )
        spec = load(site / "copies/book/review/job.json")
        check(
            fact("book-copy")
            == {"scope": stamp(scope), "source": row["copy"]["digest"], "job": spec["id"]}
            and spec["source"] == row["copy"]["digest"]
            and spec["task"] == "review"
            and spec["budget"] == 6,
            "copy drift",
        )
        check({p.name for p in (site / "copies").iterdir()} == {"book"}, "extra installed job")
        check(
            check_copy(site, task.arms[case["side"]], {"id": "book", "copy": row["copy"]})
            == row["records"],
            "files differ",
        )
    else:
        check(
            not (folder / "approval.json").exists() and not list((site / "copies").iterdir()),
            "installed rejected proposal",
        )


def replay(case: Data, row: Data, site: Path) -> Data:
    """Recompute every local decision from the recorded proposal stream.

    A transport failure is an observation. A grading failure must be rediscovered.
    Timings in a replay exclude provider time and are not used in the comparison.
    """
    task = fixture(case["seed"], case["family"])
    trial = Trial(site, task, case, row["arm"])
    if row["arm"] == "simple":
        trial.deterministic()
    else:
        for arg, facts in row["history"]:
            check(trial.receive(json.loads(arg)) == facts, "changed response")
        trial.final = row["final"]
        if row["status"] == "timeout":
            trial.error = "timeout"
        elif row["calls"] and "error" in row["calls"][-1]["reply"]:
            trial.error = row["calls"][-1]["reply"]["error"]
        elif row["arm"] in CLIENTS:
            if row["status"] in {"client", "protocol", "transcript"}:
                trial.error = row["status"]
        elif trial.attempts == 2 and trial.experiment is None:
            trial.error = "rejected"
    actual = trial.finish()
    for k in (
        "arm",
        "id",
        "status",
        "verified",
        "copy",
        "readings",
        "attempts",
        "reasons",
        "final",
        "records",
        "checked_pairs",
        "witness",
    ):
        check(actual.get(k) == row.get(k), "replay " + k)
    return actual


def rebuild(entry: Row) -> bool:
    """Fresh files and ledger; no model, Electron or CLI invocation."""
    case, row = entry
    with TemporaryDirectory(prefix="field-replay-") as tmp:
        return bool(replay(case, row, Path(tmp).resolve() / "run")["verified"])


def verify(
    home: Path | None = None, archive: Path = FIELD, partial: bool = False, recheck: bool = False
) -> tuple[Fixed, Fixed, Fixed]:
    sealed = load(archive / "sealed.json")
    check(stamp(sealed) == FROZEN, "unexpected frozen manifest")
    spec = sealed["tasks"]
    check(
        generate(spec["seed"]) == spec and files() == sealed["conditions"]["sources"],
        "frozen workload changed",
    )
    cases = spec["cases"]
    keys = None
    if home:
        check(load(home / "sealed.json") == sealed, "local cohort differs")
        fixed_file = load(home / "fixed.json")
        fixed, journals = fixed_file["decisions"], fixed_file["journals"]
        rows = []
        for case in cases:
            for arm in case["order"]:
                p = home / f'{case["id"]}-{arm}' / "result.json"
                if partial and not p.exists():
                    continue
                row = load(p)
                inspect_live(case, home, row)
                rows.append(row)
        selected = load(home / "binding.json")
        check(
            "/".join(selected[k] for k in ("provider", "model", "protocol"))
            == sealed["conditions"]["model"],
            "wrong model",
        )
        check(load(home / "conditions.json") == sealed["conditions"], "settings drift")
        keys = {
            "route": selected["route"],
            "contract": stamp({**spec, "seal": stamp(sealed)}),
        }
    else:
        fixed = read_lines(archive / "decisions.jsonl")
        journals = read_lines(archive / "recovery.jsonl")
        rows = read_lines(archive / "repairs.jsonl")
        record = load(archive / "index.json")
        check(record == index(sealed, fixed, journals, rows), "archive digest")
    verify_fixed(sealed, fixed, journals, recheck)
    roster = [(case["id"], arm) for case in cases for arm in case["order"]]
    check(
        [(r["id"], r["arm"]) for r in rows] == roster[: len(rows)]
        and (partial or len(rows) == len(roster) == 90),
        "paired denominator",
    )
    seen: dict[str, Data] = {}
    seen_cases: dict[str, str] = {}
    setup: dict[str, int] = {}
    spent = 0
    groups: dict[tuple[str, int, str], str] = {}
    for row in rows:
        ident = row["id"]
        case = cases[int(ident[1:]) - 1]
        check(
            setup.setdefault(ident, row["fixture_us"]) == row["fixture_us"], "common setup changed"
        )
        charge_check(case, row, seen, home, keys)
        for turn, event in enumerate(row["calls"]):
            if not event["reuse"]:
                check(spent < spec["usage_stop"], "extra request beyond stop threshold")
                spent += event["reply"].get("total_tokens", 0)
            if row["arm"] in ("plain", "checked"):
                match = (ident, turn, event["question"])
                check(
                    groups.setdefault(match, event["request"]) == event["request"],
                    "resampled prefix",
                )
        audit_repair(case, row, row["plan"])
        if row["arm"] in ("plain", "checked") and row["calls"]:
            first = row["calls"][0]
            check(
                seen_cases.setdefault(ident, first["request"]) == first["request"],
                "unpaired first question",
            )
    if home and not partial:
        check(
            {x.name for x in (home / "calls").iterdir()}
            == {k + suffix for k in seen for suffix in (".debit", ".answer")},
            "unaccounted provider activity",
        )
        check(
            {x.name for x in home.iterdir() if x.is_dir()}
            == {"calls", *[i + "-" + a for i, a in roster]},
            "extra trial",
        )
    check(len(seen) <= spec["call_cap"], "exceeded provider allowance")
    return fixed, journals, rows


def index(sealed: Data, fixed: Fixed, journals: Fixed, rows: Fixed) -> Data:
    # The journal cases also consume the two example manuals. These are in
    # the freeze commit, outside the source hash list in sealed.json.
    manuals = ROOT / "examples/manual"
    journal_inputs = {
        p.relative_to(manuals)
        .as_posix(): hashlib.sha256(p.read_bytes().replace(b"\r\n", b"\n"))
        .hexdigest()
        for p in sorted(manuals.rglob("*"))
        if p.is_file()
    }
    return {
        "frozen": stamp(sealed),
        "journal_inputs": journal_inputs,
        "decisions": stamp(fixed),
        "journals": stamp(journals),
        "repairs": stamp(rows),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--live", type=Path, help="read-only check of a local trial directory")
    ap.add_argument("--partial", action="store_true")
    ap.add_argument(
        "--export", action="store_true", help="publish only sanitized evidence into checks/field"
    )
    ap.add_argument(
        "--rebuild", action="store_true", help="re-run the finite decisions and rebuild the copies"
    )
    ap.add_argument("--jobs", type=int, choices=range(1, 5), default=1)
    args = ap.parse_args()
    check(not args.partial or (args.live and not args.export), "partial results cannot be released")
    home = args.live.resolve() if args.live else None
    fixed, journals, rows = verify(home, partial=args.partial, recheck=args.rebuild)
    manifest = load(FIELD / "sealed.json")
    if args.export:
        check(bool(home), "export needs the original receipts")
        export_lines(FIELD / "decisions.jsonl", fixed)
        export_lines(FIELD / "recovery.jsonl", journals)
        export_lines(FIELD / "repairs.jsonl", rows)
        save(FIELD / "index.json", index(manifest, fixed, journals, rows))
    if args.rebuild:
        tasks = {c["id"]: c for c in manifest["tasks"]["cases"]}
        with ThreadPoolExecutor(max_workers=args.jobs) as pool:
            flags = list(pool.map(rebuild, [(tasks[r["id"]], r) for r in rows]))
        check(sum(flags) == sum(r["verified"] for r in rows), "fresh files")
        print("Rebuilt copies", sum(flags), flush=True)
    print(
        json.dumps(
            {
                "decisions": len(fixed),
                "journals": len(journals),
                "attempts": len(rows),
                "delivered": sum(r["verified"] for r in rows),
                "physical_requests": sum(not e["reuse"] for r in rows for e in r["calls"]),
                "digest": stamp(rows),
            }
        )
    )


if __name__ == "__main__":
    main()
