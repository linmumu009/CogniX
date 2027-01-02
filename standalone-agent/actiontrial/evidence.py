"""Reconstruct observable experiments only, after anonymous scores are fixed."""
from functools import lru_cache
from discovery.record import digest, load
from .design import HERE, OLD, check
from .wire import inspect


@lru_cache(maxsize=1)
def authorities():
    out = {}
    for prefix, base in [("b", HERE / "inquiry"), ("h", OLD / "investigation")]:
        for k, x in load(base / "authority.json").items():
            if prefix == "b" or k in ("b4", "b5", "b6"):
                out[prefix + k[1:]] = x["source"]
    return out


def canonical(x):
    # Use type-aware JSON, including the difference between false, null and zero.
    if type(x) is float and x.is_integer():
        x = int(x)
    if type(x) is list:
        return ("list", tuple(map(canonical, x)))
    if type(x) is dict:
        return ("dict", tuple(sorted((k, canonical(v)) for k, v in x.items())))
    return (type(x).__name__, x)


def evidence(task, record):
    x, why, syntax = inspect(task, record["input"])
    legal = why is None
    reads = record.get("readings", {})
    target = authorities()[task]
    values = {k: v["result"] for k, v in reads.items() if "result" in v}
    others = {k: canonical(v) for k, v in values.items() if k != "candidate"}
    ready = legal and "candidate" in values and (target in others if target else len(others) >= 2)
    signal = bool(ready and target and others[target] != canonical(values["candidate"]))
    split = bool(legal and len(set(others.values())) > 1)
    diagnostic = record.get("kind") == "invalid_arguments"
    check(not diagnostic or (not reads and why is not None), "diagnostic included a reading")
    check(not legal or (reads and not diagnostic), "legal argument rejected")
    # Some malformed JSON strings have no comparable intended value.
    return dict(
        legal=legal,
        diagnostic=diagnostic,
        executed=bool(reads),
        valid_read=ready,
        issue=why or "",
        point=digest(canonical(x)) if syntax else "",
        inner=digest(canonical(next(iter(x.values())))) if legal and len(x) == 1 else "",
        raw=bool(syntax and not legal and type(x) is not dict),
        conflict=signal,
        split=split,
        informative=signal if target else split,
        same_false=bool(
            reads and len(values) == len(reads) and all(v is False for v in values.values())
        ),
        null=bool(ready and any(v is None for v in values.values())),
        false=bool(ready and any(v is False for v in values.values())),
        empty=bool(ready and any(v == "" for v in values.values())),
    )


def investigation(row, g, calls):
    task = g["task"]
    if task.startswith("a"):
        return {}
    reads = [event for event in row["events"] if event["kind"] == "read"]
    had_opening = g["opening"] != "" or bool(
        calls and calls[0]["phase"] == "open" and not calls[0]["issue"]
    )
    has_follow = any(
        c["phase"] == "choice" and not c["issue"] and c["reply"]["data"]["action"] == "probe"
        for c in calls
    )
    check(len(reads) == int(had_opening) + int(has_follow), "unbound read")

    def points(e):
        return [evidence(task, v) for v in e["receipts"]]

    initial = points(reads[0]) if had_opening else []
    follow = points(reads[-1]) if has_follow else []
    all_points = initial + follow
    # A second probe may be the first real measurement if the opening was truncated.
    first = initial or follow
    not_valid = [v for v in initial if not v["legal"]]
    diagnosed = any(v["diagnostic"] for v in initial)
    eligible = bool(not_valid and any(c["phase"] == "choice" for c in calls))
    prior_values = {v["point"] for v in not_valid if v["raw"]}
    repeated = {v["point"] for v in initial if v["valid_read"]}
    next_reads = [v for v in follow if v["valid_read"]]
    matching = [v for v in next_reads if v["inner"] in prior_values]
    fresh = [v for v in next_reads if v["point"] not in repeated]
    after = bool(eligible and next_reads)
    fixed = bool(eligible and matching)
    return dict(
        has_opening=had_opening,
        open_all=bool(initial and all(v["legal"] for v in initial)),
        open_some=any(v["legal"] for v in initial),
        open_readable=any(v["valid_read"] for v in initial),
        open_error=bool(not_valid),
        open_diagnostic=diagnosed,
        first_legal=bool(first and first[0]["legal"]),
        first_read=bool(first and first[0]["valid_read"]),
        eligible=eligible,
        advised=bool(eligible and diagnosed),
        retry=bool(eligible and has_follow),
        retry_valid=after,
        retry_new=bool(eligible and fresh),
        restored=fixed,
        changed_only=bool(after and not fixed and fresh),
        retry_signal=any(v["informative"] for v in next_reads) and eligible,
        retry_conflict=any(v["conflict"] for v in next_reads) and eligible,
        same_signal=any(v["informative"] for v in matching) and eligible,
        explore=has_follow,
        real_read=any(v["valid_read"] for v in all_points),
        split=any(v["split"] for v in all_points),
        signal=any(v["informative"] for v in all_points),
        conflict=any(v["conflict"] for v in all_points),
        first_signal=any(v["informative"] for v in initial),
        only_late_error=bool(not not_valid and any(not v["legal"] for v in follow)),
        false=any(v["false"] for v in all_points),
        null=any(v["null"] for v in all_points),
        empty=any(v["empty"] for v in all_points),
        points=len(all_points),
        legal=sum(v["legal"] for v in all_points),
        measured=sum(v["valid_read"] for v in all_points),
        executed=sum(v["executed"] for v in all_points),
        invalid_false=sum(not v["legal"] and v["same_false"] for v in all_points),
        diagnostics=sum(v["diagnostic"] for v in all_points),
        unique_valid=len({v["point"] for v in all_points if v["valid_read"]}),
        initial=initial,
        follow=follow,
    )
