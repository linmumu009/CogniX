"""Close one stranded reservation without retrying or asserting any provider response."""
from __future__ import annotations
from datetime import datetime, timezone
import json
from checks.engineering.ledger import check
from checks.tenth.ledger import MAIN, RECORDS, locked, load, save, call_id, read, PHYSICAL
from discovery.record import digest
from .account import HERE, publish

KEY = "b21-a7ab13a-plain-1-1"
REQUEST = "6c599344c4ab497c3f2328fb0947818d7164368edbc94e187b28e0ced3cadfdd"
META = HERE / "interruption.json"


def marker(debit):
    check(debit["request"] == REQUEST and call_id({"debit": debit}) == KEY, "wrong reservation")
    return dict(
        debit=debit, reply=dict(error="interrupted_no_receipt", origin="local_gap_marker"), us=0
    )


def record_gap():
    # The sealed book consumes one terminal record per slot. The zero is a sentinel
    # for unknown elapsed time. There is no answer, token report, or inferred charge.
    contract = digest(locked())
    calls = MAIN / "calls"
    pending = calls / (KEY + ".debit")
    gap = marker(load(pending))
    check(
        gap["debit"]["contract"] == contract
        and not (RECORDS / (gap["debit"]["run"] + ".json")).exists(),
        "resolved or mismatched path",
    )
    reservations = {p.stem: load(p) for p in calls.glob("*.debit")}
    responses = {p.stem: load(p) for p in calls.glob("*.reply")}
    check(
        len(reservations) == 454
        and len(responses) == 453
        and set(reservations) - set(responses) == {KEY}
        and all(v["debit"] == reservations[k] for k, v in responses.items()),
        "booking mismatch",
    )
    meta = dict(
        key=KEY,
        contract=contract,
        registered=datetime.fromtimestamp(pending.stat().st_mtime, timezone.utc).isoformat(),
        reservations=len(reservations),
        responses=len(responses),
        reservation_digest=digest(reservations),
        response_digest=digest(responses),
        completed=len(list(RECORDS.glob("*.json"))),
        reported_tokens=sum(v["reply"].get("total_tokens", 0) for v in responses.values()),
        marker=gap,
    )
    publish(META, meta, create=True)
    save(pending.with_suffix(".reply"), gap)
    print(KEY, "closed as locally missing; no network request")


def verify_gap():
    meta = json.loads(META.read_bytes())
    charges = list(read(PHYSICAL))
    closed = charges[: meta["reservations"]]
    check(
        meta["contract"] == digest(locked())
        and closed[-1] == meta["marker"] == marker(closed[-1]["debit"]),
        "wrong marker",
    )
    check(
        digest({call_id(c): c["debit"] for c in closed}) == meta["reservation_digest"],
        "earlier reservations changed",
    )
    check(
        digest({call_id(c): c for c in closed[:-1]}) == meta["response_digest"],
        "earlier responses changed",
    )
    check(
        sum(c["reply"].get("origin") == "local_gap_marker" for c in charges) == 1,
        "unexpected marker",
    )
    return meta


if __name__ == "__main__":
    import sys

    if sys.argv[1:] == ["--record-known-gap"]:
        record_gap()
    else:
        verify_gap()


def sensitivity(rows):
    """Exclude the whole paired block. The surviving comparisons keep identical denominators."""
    from .paired import entry, paired, summary, MAIN, NAMES

    checked = verify_gap()
    affected = [
        r["trial"]["key"]
        for r in rows
        if any(c["ref"] == KEY for s in r["stages"] for c in s["calls"])
    ]
    excluded = next(r["trial"]["block"] for r in rows if r["trial"]["key"] in affected)
    check(
        all(r["trial"]["block"] == excluded for r in rows if r["trial"]["key"] in affected),
        "interruption crossed a block",
    )
    result = {"reservation": checked["key"], "affected": affected, "excluded": excluded}
    clean = [entry(r) for r in rows if r["trial"]["block"] != excluded]
    for label, batch in [("primary", [x for x in clean if x["wave"] != 3]), ("all", clean)]:
        result[label] = dict(
            totals={k: summary([v for v in batch if v["arm"] == k]) for k in NAMES},
            delta={
                k: {m: pair[m]["delta"] for m in ("ok", "calls", "total_tokens")}
                for k in NAMES
                if k != MAIN
                for pair in [paired(batch, k)]
            },
        )
    # The primary, preregistered exclusion is the one proven reservation gap above.
    # Also drop whole blocks that include any transport record without token counts.
    missing = {
        r["trial"]["key"]: [
            c["ref"] for s in r["stages"] for c in s["calls"] if "total_tokens" not in c["reply"]
        ]
        for r in rows
    }
    omitted = sorted({r["trial"]["block"] for r in rows if missing[r["trial"]["key"]]})
    complete = [entry(r) for r in rows if r["trial"]["block"] not in omitted]
    metered = {"excluded": omitted, "affected": {k: v for k, v in missing.items() if v}}
    for label, batch in [
        ("primary", [x for x in complete if x["wave"] != 3]),
        ("repeat", [x for x in complete if x["wave"] == 3]),
        ("all", complete),
    ]:
        metered[label] = {k: summary([v for v in batch if v["arm"] == k]) for k in NAMES}
    result["fully_metered_blocks"] = metered
    return result
