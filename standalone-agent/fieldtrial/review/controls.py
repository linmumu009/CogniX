"""Matched B openings. Only registered domain predicates run, with inputs quoted as data."""
from collections import Counter
import json

from discovery.record import encode
from engineering.runner import run_tests
from .trace import amounts, display, require

ARMS = "HLS"


def domain(groups, spec):
    cases = {}
    for item in groups:
        rule = spec[item["task"]]["valid"]
        for i, row in enumerate(item["receipts"]):
            x = encode(json.loads(row["input"]))
            cases[item["id"], i] = ("const x=JSON.parse(" + encode(x) + ");\n"
                                    "const ok=(()=>{\n" + rule + "\n})();\n"
                                    "if(typeof ok!=='boolean') throw Error(); return ok;")
    flags = run_tests({}, cases)
    require(flags.keys() == cases.keys() and set(flags.values()) <= {"pass", "mismatch"},
            "domain checks inconclusive")
    return {k for k, v in flags.items() if v == "pass"}


def complete(readings):
    return all(set(r) == {"result"} and r["result"] not in
               ("$undefined", "$NaN", "$Infinity", "$-Infinity") for r in readings.values())


def classify(item, valid):
    rows = item["branches"]
    sent = {a: rows[a]["first_request"] for a in ARMS}
    issued = all(sent.values())
    payloads = item["receipts"]
    distinct, numeric, observations, measured = set(), set(), set(), set()
    for i, r in enumerate(payloads):
        if (item["id"], i) not in valid:
            continue
        distinct.add(encode(json.loads(r["input"])))
        # In JS, the JSON numeric spellings 1 and 1.0 both denote Number(1).
        num = json.dumps(json.loads(r["input"], parse_int=float), sort_keys=True)
        numeric.add(num)
        if complete(r["readings"]):
            observations.add(encode(r["readings"]))
            measured.add(num)
    passes = {a: rows[a]["pass_task"] for a in ARMS}
    return dict(group=item["id"], task=item["task"], model=item["model"], rep=item["rep"],
                prefix=item["prefix"], issued=issued, same_request=issued and len(set(sent.values())) == 1,
                hl_different=bool(sent["H"] and sent["L"] and sent["H"] != sent["L"]),
                last_valid=(item["id"], len(payloads) - 1) in valid,
                queries=len(payloads), distinct_valid=len(distinct), number_distinct=len(numeric),
                reading_vectors=len(observations), measured_inputs=len(measured), passed=passes,
                first_action_differs=len({encode(r["first_action"]) for r in rows.values()}) > 1,
                continued=any(len(r["limits"]) == 3 for r in rows.values()))


def contrasts(items):
    masks = Counter("".join(str(int(e["passed"][a])) for a in ARMS) for e in items)
    return dict(n=len(items), pass_HLS=dict(sorted(masks.items())),
                disagreement=sum(n for m, n in masks.items() if m not in ("000", "111")),
                pass_task={a: sum(e["passed"][a] for e in items) for a in ARMS},
                pair_disagreement={a+b: sum(e["passed"][a] != e["passed"][b] for e in items)
                                   for a, b in ("HL", "SH", "SL")},
                different_first_actions=sum(e["first_action_differs"] for e in items),
                continued=sum(e["continued"] for e in items))


def control(groups, spec):
    valid = domain(groups, spec)
    items = [classify(g, valid) for g in groups]
    same = [e for e in items if e["same_request"]]
    heads = [g["heads"] for g, e in zip(groups, items, strict=True) if e["same_request"]]
    metered = [h for h in heads if all("input" in c["reply"] for c in h.values())]
    metering = dict(confirmed=len(metered),
                    same_input=sum(len({h[a]["reply"]["input"] for a in ARMS}) == 1 for h in metered),
                    by_arm={a: display(amounts(dict(calls=[h[a] for h in heads], tools=[])))
                            for a in ARMS})
    multi = [e for e in items if e["hl_different"] and e["distinct_valid"] >= 2]
    numbered = [e for e in multi if e["number_distinct"] >= 2]
    return dict(groups=len(items), incomplete=sum(not e["issued"] for e in items),
                same_first=contrasts(same), same_first_metering=metering, same_without_later_calls=contrasts(
                    [e for e in same if not e["continued"]]),
                multiple_queries=sum(e["queries"] >= 2 for e in items),
                distinct_valid=sum(e["distinct_valid"] >= 2 for e in items),
                hl_different=sum(e["hl_different"] for e in items),
                hl_multi=contrasts(multi), hl_multi_number=len(numbered),
                hl_multi_last_valid=sum(e["last_valid"] for e in multi),
                hl_multi_different_readings=sum(e["measured_inputs"] >= 2 and e["reading_vectors"] >= 2
                                                for e in numbered),
                detail=items)
