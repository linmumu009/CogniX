"""Independent, read-only audit of an already unblinded feedback trial."""
from collections import Counter
from itertools import product
import json
from random import Random

from .contract import ARMS, CAP, MODELS, OWNERS, SEED, catalog, dump, history, ident, natural, require, sha
from .paths import branches, endpoint, initial, views


def _plan(ordered, previous):
    """Verify the factor grid, random order, opaque identities and origin census."""
    rng = Random(SEED)
    cal = list(product(MODELS, ("default", "none", "low"), ("k1", "k2", "k3")))
    rng.shuffle(cal)
    for i, model in enumerate(MODELS):
        j = next(j for j, v in enumerate(cal) if v[:2] == (model, "default"))
        cal[i], cal[j] = cal[j], cal[i]
    keys = [("k", task, model, mode, 0, "", []) for model, mode, task in cal]
    tasks = [t for t in OWNERS if not t.startswith("b")]
    for rep in (1, 2, 0):
        if rep:
            entries = (("n", t, m, e, rep, "") for m, t, e in product(MODELS, tasks, ("default", "alt")))
        else:
            entries = (("h", g["task"], g["model"], "none", g["rep"], key)
                       for key, (g, _, _) in previous.items())
        block = []
        for spec in entries:
            order = list("SKA")
            rng.shuffle(order)
            block.append((*spec, order))
        rng.shuffle(block)
        keys.extend(block)
    for g, args in zip(ordered, keys, strict=True):
        require(tuple(g[k] for k in ("panel", "task", "model", "mode", "rep", "origin", "order")) == args,
                "sample schedule")
        uid = ident(*args[:-1])
        ids = {a: ident(uid, a) for a in ARMS} if args[-1] else {}
        require(g["id"] == uid and g["ids"] == ids, "arm identities")


def _gate(groups, records):
    config = {}
    for model in MODELS:
        modes = {k: [] for k in ("default", "none", "low")}
        for g, r in zip(groups, records, strict=True):
            if g["model"] != model:
                continue
            call, = r["calls"]
            result = call["reply"]
            counted = (result.get("reported") == model and 0 < result.get("output", 0) <= 4096 and
                       result.get("error", "") in ("", "length", "format", "incomplete"))
            modes[g["mode"]].append(dict(task=g["task"], metered=counted, passed=r["base"]["op"] == "submit",
                                         **{k: result.get(k) for k in ("reasoning", "items", "echo")}))
        def on(v):
            return v["metered"] and (v["reasoning"] or 0) > 0
        default, off, low = modes.values()
        good = sum(on(x) for x in default) >= 2
        zero = good and all(x["metered"] and x["reasoning"] == x["items"] == 0 and
                            x["echo"] in ("none", None) for x in off)
        light = good and all(x["echo"] not in ("none", "low") for x in default) and all(
            on(x) and x["echo"] == "low" for x in low)
        alt = next((k for k, ok in (("none", zero), ("low", light))
                    if ok and sum(x["passed"] for x in modes[k]) >= 2), "")
        require(zero and alt, "unverified historical or alternate setting")
        config[model] = dict(alternate=alt, none=zero, low=light, readings=modes)
    return dict(calibration=sha(records), decision=config)


def _scores(groups, records, scores, cases):
    masked = sorted((dict(id=v["id"], task=g["task"], files=v["files"], op=v["op"], question=v["question"])
                     for g, r in zip(groups, records, strict=True) for v in r["rows"]), key=lambda a: a["id"])
    result, bindings = {}, {}
    for row, s in zip(masked, scores, strict=True):
        i, t, op = row["id"], row["task"], row["op"]
        require(i not in result and (s["id"], s["task"], s["op"], s["input"]) == (i, t, op, sha(row)),
                "anonymous score binding")
        submitted, asking = op == "submit", t.endswith("6")
        changed = submitted and row["files"] != cases[t][0]["files"]
        passed = s["pass"]
        require(type(passed) is bool and s["expected"] == ("ask" if asking else "submit")
                and s["changed"] is changed and s["wrong"] is (submitted and not passed)
                and s["tested"] is submitted and s["invalid_files"] is False and
                s["version"] == (sha(row["files"]) if submitted else None), "score flags")
        require(not passed or op == s["expected"], "incorrect action marked passed")
        if not asking:
            require(passed == (submitted and not s["public"] and not s["hidden"]), "delivery verdict")
        require(s["wrong_edit"] is (changed and not passed and t in ("v5", "t5", "b4")), "regression flag")
        require(bindings.setdefault(t, s["binding"]) == s["binding"], "task binding")
        result[i] = s
    return result, dict(anonymous=sha(masked), scores=sha(scores), rows=len(masked))


def _cost(calls, tools, measured=None):
    c = Counter(requests=len(calls), us=sum(v["us"] for v in calls),
                tool_us=0, tool_cells=0, read_us=0, check_us=0, measure_us=0, measure_cells=0)
    for name in ("input", "output", "tokens", "cached", "reasoning", "ms"):
        values = [v["reply"][name] for v in calls if name in v["reply"]]
        c[name] = sum(values)
        c[name + "_missing"] = len(calls) - len(values)
    for v in calls:
        if v["issue"]:
            c["issue_" + v["issue"]] += 1
    for tool in tools:
        c[tool["kind"] + "_us"] += tool["us"]
        c["tool_us"] += tool["us"]
        c["tool_cells"] += tool["cells"]
    if measured:
        c["measure_us"] = measured["us"]
        c["measure_cells"] = len(measured["points"])
        c["tool_us"] += c["measure_us"]
        c["tool_cells"] += c["measure_cells"]
    return c


def _tally(s):
    op = s["op"]
    return dict(total=1, deliverable=int(s["expected"] == "submit"),
                good=int(op == "submit" and s["pass"]), wrong=int(s["wrong"]), ask=int(op == "ask"),
                needed_ask=int(op == "ask" and s["pass"]), other=int(op not in ("ask", "submit")),
                success=int(s["pass"]), wrong_edit=int(s["wrong_edit"]))


def _aggregate(groups, records, cases, previous, config, scores):
    totals = {k: Counter() for k in ("all", "k", "n", "h", "initial", "review", "measure", *MODELS)}
    logical = {tier: {panel: {arm: Counter() for arm in ARMS} for panel in "nh"}
               for tier in ("three", "extended")}
    info, used = {}, set()
    for g, r in zip(groups, records, strict=True):
        task, panel, model = g["task"], g["panel"], g["model"]
        case = cases[task]
        p, tools, _ = case
        b, calls = r["base"], r["calls"]
        mode = config[model]["alternate"] if g["mode"] == "alt" else g["mode"]
        require((g["id"], mode) == (r["id"], r["mode"]), "record order or mode")
        for c in calls:
            require(c["uid"] not in used, "duplicate physical request")
            used.add(c["uid"])
        if panel == "h":
            _, count, old = previous[g["origin"]]
            events = [dict(e, binding=sha([task, p, OWNERS[task], tools])) if e["kind"] == "read" else e
                      for e in old["events"]]
            endpoint(b, "submit", "committed", old["remaining"], old["files"])
            require(b["used"] == count and b["origin"] == g["origin"] and not b["tools"]
                    and dump(b["events"]) == dump(events) and events[-1]["published"]
                    and events[-1]["version"] == sha(old["files"]), "prior draft binding")
            offset = 0
        else:
            offset = initial(g, r, p)
        first = _cost(calls[:offset], b["tools"])
        if panel == "k":
            require(offset == len(calls) == 1 and not r["rows"] and "measure" not in r, "calibration scope")
        else:
            shown, known = views(task, r, case)
            rows = branches(g, r, p, shown, offset)
            available = not r["ineligible"]
            copied = sum(bool(v["shared"]) for v in r["rows"])
            require(len(calls) - offset + copied == 3 * available, "review coverage")
            info[g["id"]] = dict(panel=panel, model=model, task=task, rep=g["rep"], mode=mode,
                origin=g["origin"], used=b["used"], remaining=b["remaining"], draft=b["op"] == "submit",
                why=r["ineligible"], three=available and b["used"] == 2, extended=available,
                known=known, points=len(r.get("measure", {}).get("points", [])),
                draft_version=sha(b["files"]) if b["op"] == "submit" else None,
                prefix_calls=offset, limits=[c["limit"] for c in calls],
                left={a: v["remaining"] for a, v in rows.items()},
                index={a: v["call"] for a, v in rows.items()}, shown={a: v["shown"] for a, v in rows.items()},
                shared=copied, physical=len(calls))
            for tier, panels in logical.items():
                can = info[g["id"]][tier]
                for a, out in panels[panel].items():
                    v = rows[a if can else "P"]
                    j = v["call"]
                    out.update(first)
                    out.update(_tally(scores[v["id"]]))
                    out.update(dict(opportunity=int(can), reviews=int(j is not None),
                                    path_requests=b["used"] + int(j is not None),
                                    old_requests=b["used"] - offset,
                                    draft=int(b["op"] == "submit"),
                                    ask_required=int(scores[v["id"]]["expected"] == "ask"),
                                    required_question=int(v["op"] == "ask" and scores[v["id"]]["expected"] == "ask"),
                                    remaining=v["remaining"], shown=v["shown"],
                                    retest_points=(known if a == "K" else info[g["id"]]["points"]
                                                   if a == "A" else 0) if can else 0))
                    if j is not None:
                        out.update(_cost([calls[j]], v["tools"]))
        # Each distinct review owns exactly one tool log. Replicas carry a copy.
        review = _cost(calls[offset:], [m for v in r["rows"] if not v["shared"] for m in v["tools"]])
        measured = _cost([], [], r.get("measure"))
        for label, bill in (("initial", first), ("review", review), ("measure", measured)):
            totals[label].update(bill)
            for k in ("all", panel, model):
                totals[k].update(bill)
    return dict(physical=totals, groups=info, logical=logical)


def audit(seal, gate, archive, scores):
    """Audit the complete supplied experiment. Raise on inconsistencies. No JS or online access."""
    require(archive["seal"] == sha(seal) and seal["name"] == "feedbacktrial-01"
            and seal["models"] == MODELS and seal["workers_per_model"] == 3
            and seal["cap"] == 720 and seal["output_cap"] == CAP, "registration")
    ordered, records = seal["groups"], archive["records"]
    require(len(ordered) == len(records) == 156 and len(scores) == 552, "incomplete campaign")
    cases, previous = catalog(seal), history(seal)
    _plan(ordered, previous)
    require(dump(_gate(ordered[:18], records[:18])) == dump(gate), "calibration mismatch")
    linked, binding = _scores(ordered, records, scores, cases)
    result = _aggregate(ordered, records, cases, previous, gate["decision"], linked)
    calls = result["physical"]["all"]["requests"]
    require(calls == archive["charged"] <= 720 and natural(archive["charged"]), "charged total")
    result.update(binding=binding, charged=calls, unused=720-calls)
    return json.loads(dump(result))
