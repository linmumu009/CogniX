"""Synthetic only: no JS, network, sealed material or main implementation."""
import copy
import json
import unittest
from random import Random
from unittest.mock import patch

from . import _aggregate, _tally, audit
from .paths import initial
from .contract import ARMS, CAP, MODELS, OWNERS, SEED, dump, ident, request, sha

KEEP = dict(action="keep", content="")


def spec(panel, task, mode="default", model=MODELS[0], rep=1, origin="", order="ASK"):
    gid = ident(panel, task, model, mode, rep, origin)
    return dict(panel=panel, task=task, mode=mode, model=model, rep=rep, origin=origin,
                id=gid, order=list(order), ids={a: ident(gid, a) for a in ARMS if order})


def fixture(task):
    p = dict(goal="test", files={"target.js": "initial"}, public={"x": "check"})
    if task.startswith("k"):
        return p, {}, None
    tools = {OWNERS[task] or "client": "dummy", "info": "dummy"}
    return (dict(p, sources=tools, api="api"), tools,
            dict(type="object", required=["n"], properties={"n": dict(type="integer", minimum=0, maximum=9)}))


def call(g, key, h, limit, data, mode="default"):
    reply = ({"error": "timeout"} if data is None else dict(
        reported=g["model"], input=11, output=3, tokens=14, cached=4, data=data, ms=5,
        items=int(mode != "none"), reasoning=int(mode != "none"), echo=mode))
    return dict(uid=ident(g["id"], key), turn=0, request=h, us=17, reply=reply, limit=limit,
                phase="review" if key.startswith("review-") else key, effort=mode,
                issue="timeout" if data is None else "")


def check(files, data=KEEP):
    return dict(kind="check", receipts={"x": "pass"}, assistant=data,
                version=sha(files), published=True, fixable=False)


def metric(kind="check", n=1):
    return dict(kind=kind, cells=n, us=13)


def base(files, events, n, left):
    return dict(op="submit", why="committed", question="", files=files, events=events,
                used=n, remaining=left, origin="", tools=[metric()])


def fan(g, r, p, views):
    b = r["base"]
    r["rows"] = []
    r["ineligible"] = "" if b["op"] == "submit" else "no_draft"
    cache = {}
    for arm in ["P", *g["order"]]:
        row = dict(id=g["ids"][arm], arm=arm, call=None, shared="", shown=0, tools=[], check=None,
                   **{k: b[k] for k in ("files", "remaining", "op", "question", "why")})
        if arm != "P" and not r["ineligible"]:
            x, left = views[arm], b["remaining"]
            if len(x) not in cache:  # distinct views in this fixture always have distinct lengths
                cache[len(x)] = (len(r["calls"]), arm)
                h = request(p, "review", r["mode"], left, b["files"], b["events"], x)
                r["calls"].append(call(g, "review-" + arm, h, left, KEEP, r["mode"]))
            pos, first = cache[len(x)]
            row.update(call=pos, shared=first if arm != first else "", shown=len(x),
                       tools=[metric()], check=check(b["files"]), remaining=left-3)
        r["rows"].append(row)


def example(late=False, split=True):
    g = spec("n", "v3")
    p, tools, schema = fixture("v3")
    new = {"target.js": "modified"}
    binding = sha(["v3", p, "meter", tools])
    event = dict(kind="read", version=sha(p["files"]), binding=binding, reference=sha(["api", tools]))
    events, calls, logs, points, receipts = [], [], [], [], []
    shown = {"S": [], "K": [], "A": []}
    for n, (a, b, d) in enumerate([(False, 0, 0), (None, None, ""), (0, False, None)]):
        x = {"n": n}
        receipts.append(dict(input=dump(x), readings={"candidate": {"result": a}, "meter": {"result": b},
                                                     "info": {"result": 2}}))
        point = dict(x=x, start=a, target=b, known=n != 1)
        if n == 2 or not split:
            point.update(status="unknown", reason="limit")
        else:
            point.update(status=("fixed", "new")[n], draft=d)
            item = dict(x=x, source="meter", observed=b, draft=d)
            shown["A"].append(item)
            if n == 0:
                shown["K"].append(item)
        points.append(point)
    opening = dict(inputs=[v["input"] for v in receipts])
    phases = [("open", opening)]
    if late:
        phases.append(("choice", dict(action="probe", inputs=[receipts[0]["input"]], content="")))
    submit = dict(action="submit", content=new["target.js"])
    phases.append(("decision", submit) if late else ("choice", dict(submit, inputs=[])))
    for phase, data in phases:
        limit = 2048 if not calls else CAP - 3*len(calls)
        h = request(p, phase, "default", limit, p["files"], events)
        calls.append(call(g, phase, h, limit, data))
        if data.get("action") == "submit":
            events.append(check(new, data))
            logs.append(metric())
        else:
            n = len(data["inputs"])
            events.append(dict(event, assistant=data, receipts=receipts[:n]))
            logs.append(metric("read", n*3))
    b = base(new, events, len(calls), CAP - 3*len(calls))
    b["tools"] = logs
    r = dict(id=g["id"], mode="default", base=b, calls=calls,
             measure=dict(version=sha(new), source="meter", binding=binding, us=29, state="ready", points=points))
    fan(g, r, p, shown)
    return g, r


def summarize(g, r):
    scores = {i: dict(expected="submit", op="submit", wrong=False, wrong_edit=False,
                      **{"pass": True}) for i in g["ids"].values()}
    return _aggregate([g], [r], {"v3": fixture("v3")}, {}, {}, scores)


class Recount(unittest.TestCase):
    def test_distinct_views(self):
        result = summarize(*example())
        self.assertEqual(result["physical"]["all"]["requests"], 5)
        self.assertEqual(result["physical"]["all"]["tool_us"], 5*13+29)
        arms = result["logical"]["three"]["n"]
        self.assertEqual([arms[a]["shown"] for a in ARMS], [0, 0, 1, 2])
        self.assertEqual([arms[a]["retest_points"] for a in ARMS], [0, 0, 2, 3])
        self.assertEqual(arms["K"]["tokens"], 42)

    def test_late_shared(self):
        result = summarize(*example(True, False))
        self.assertEqual(result["physical"]["all"]["requests"], 4)
        self.assertEqual(result["physical"]["all"]["tool_us"], 4*13+29)
        for a in "SKA":
            self.assertEqual(result["logical"]["three"]["n"][a]["requests"], 3)
            self.assertEqual(result["logical"]["extended"]["n"][a]["requests"], 4)

    def test_rejects(self):
        for k in ("limit", "request", "phase", "tokens", "old_file", "shown", "share",
                  "repeat", "receipt", "duplicate", "unknown", "coverage"):
            g, r = example(split=k != "share")
            v, c = r["rows"][1], r["calls"][2]
            if k == "limit": c["limit"] -= 1
            if k == "request": c["request"] = "0"*64
            if k == "phase": c["phase"] = "decision"
            if k == "tokens": c["reply"]["tokens"] += 1
            if k == "old_file": v["files"] = fixture("v3")[0]["files"]
            if k == "shown": v["shown"] = 1
            if k == "share": r["rows"][2]["tools"][0]["us"] += 1
            if k == "repeat": r["calls"].append(copy.deepcopy(c))
            if k == "receipt": r["measure"]["points"][0]["start"] = 0
            if k == "duplicate": r["rows"][2]["call"] = v["call"]
            if k == "unknown": r["measure"]["points"][2]["draft"] = None
            if k == "coverage": r["measure"]["points"].pop()
            with self.subTest(case=k), self.assertRaises(ValueError):
                summarize(g, r)

    def test_failed_choice_becomes_the_next_visible_file(self):
        g, r = example()
        p = fixture("v3")[0]
        b = r["base"]
        failure = b["events"][-1]
        failure.update(published=False, fixable=True, receipts={"x": "mismatch"})
        data = {"action": "submit", "content": "correction"}
        h = request(p, "decision", "default", CAP-6, b["files"], b["events"])
        r["calls"][2:] = [call(g, "decision", h, CAP-6, data)]
        b.update(used=3, files={"target.js": "correction"}, remaining=CAP-9)
        b["events"].append(check(b["files"], data))
        b["tools"].append(metric())
        self.assertEqual(initial(g, r, p), 3)
        r["calls"][2]["request"] = request(p, "decision", "default", CAP-6,
                                           p["files"], b["events"][:-1])
        with self.assertRaises(ValueError):
            initial(g, r, p)

    def test_fifteen_left_is_not_a_review(self):
        g, r = example()
        r["calls"] = r["calls"][:2]
        answer = r["calls"][1]["reply"]
        answer["output"] = CAP-18
        answer["tokens"] = answer["input"] + answer["output"]
        r["base"]["remaining"] = 15
        for v in r["rows"]:
            v.update(call=None, shared="", shown=0, remaining=15, check=None, tools=[])
        r["ineligible"] = "no_budget"
        self.assertFalse(summarize(g, r)["groups"][g["id"]]["extended"])
        answer["output"] -= 1
        answer["tokens"] -= 1
        r["base"]["remaining"] = 16
        for v in r["rows"]:
            v["remaining"] = 16
        with self.assertRaises(ValueError):
            summarize(g, r)

    def test_ask_and_non_delivery_are_not_submissions(self):
        for op, needed, passed, outcome in (("ask", True, True, "needed_ask"),
                                             ("ask", False, False, "ask"),
                                             ("defer", True, False, "other"),
                                             ("hold", False, False, "other")):
            scores = _tally({"op": op, "expected": "ask" if needed else "submit", "pass": passed,
                             "wrong": False, "wrong_edit": False})
            self.assertEqual(scores[outcome], 1)
            self.assertEqual(scores["good"] + scores["wrong"], 0)
            self.assertEqual(scores["success"], int(passed))


def simulated():
    """A tiny fixed transaction repeated over the registered dimensions to test audit()."""
    rng = Random(SEED)
    tasks = [k+str(i) for k in "tv" for i in range(1, 7)]
    cases = {t: fixture(t) for t in [*tasks, "k1", "k2", "k3", "b6"]}
    cal = [spec("k", "k"+str(i), e, m, 0, order="") for m in MODELS
           for e in ("default", "none", "low") for i in (1, 2, 3)]
    rng.shuffle(cal)
    for i, model in enumerate(MODELS):
        j = next(k for k, g in enumerate(cal) if g["model"] == model and g["mode"] == "default")
        cal[i], cal[j] = cal[j], cal[i]
    groups = cal.copy()
    prior = {}
    for rep in (1, 2, 0):
        block = []
        specs = [(t, e, m, rep, "") for m in MODELS for t in tasks for e in ("default", "alt")] if rep else [
            ("b6", "none", MODELS[n % 2], 1 + n % 2, ident("archived", n)) for n in range(42)]
        for task, mode, model, attempt, origin in specs:
            order = list("SKA")
            rng.shuffle(order)
            block.append(spec("n" if rep else "h", task, mode, model, attempt, origin, order))
        rng.shuffle(block)
        groups.extend(block)
    seal = dict(name="feedbacktrial-01", cap=720, output_cap=CAP, models=MODELS, workers_per_model=3,
                groups=groups)
    config = {m: dict(alternate="none", low=True, none=True,
                      readings=dict(default=[], none=[], low=[])) for m in MODELS}
    records, scores = [], []
    for g in groups:
        t, panel = g["task"], g["panel"]
        mode = "none" if g["mode"] == "alt" else g["mode"]
        p, tools, _ = cases[t]
        files = p["files"]
        r = dict(id=g["id"], calls=[], mode=mode, rows=[])
        if panel == "k":
            h = request(p, "decision", mode, 4096, files, [])
            r["calls"].append(call(g, "decision", h, 4096, KEEP, mode))
            r["base"] = base(files, [check(files)], 1, 4093)
            n = int(mode != "none")
            config[g["model"]]["readings"][mode].append(dict(task=t, passed=True, metered=True,
                                                           reasoning=n, items=n, echo=mode))
        elif panel == "n":
            h = request(p, "open", mode, 2048, files, [])
            r["calls"].append(call(g, "open", h, 2048, None, mode))
            r["base"] = dict(op="hold", why="timeout", remaining=0, used=1, files={}, question="",
                             tools=[], events=[], origin="")
        else:
            b = base(files, [check(files)], 3, 456)
            b.update(origin=g["origin"], tools=[])
            prior[g["origin"]] = (g, 3, b)
            r["base"] = b
            r["measure"] = dict(state="unspecified", binding=sha([t, p, None, tools]), source=None,
                                version=sha(files), points=[], us=0)
        if panel != "k":
            fan(g, r, p, {k: [] for k in "SKA"})
        for v in r["rows"]:
            row = dict(id=v["id"], task=t, files=v["files"], op=v["op"], question="")
            submitted = v["op"] == "submit"
            scores.append(dict(id=v["id"], task=t, op=v["op"], input=sha(row), wrong=submitted,
                               wrong_edit=False, binding=sha(t), invalid_files=False, tested=submitted,
                               public={}, hidden={}, version=sha(files) if submitted else None, changed=False,
                               expected="ask" if t.endswith("6") else "submit", **{"pass": False}))
        records.append(r)
    gate = dict(calibration=sha(records[:18]), decision=config)
    archive = dict(charged=156, seal=sha(seal), records=records)
    return cases, {ident("archived", i): prior[ident("archived", i)] for i in range(42)}, (
        seal, gate, archive, sorted(scores, key=lambda v: v["id"]))


class FullInterface(unittest.TestCase):
    def test_reconciliation(self):
        cases, prior, args = simulated()
        with patch("feedbacktrial.recount.catalog", return_value=cases), patch(
                "feedbacktrial.recount.history", return_value=prior):
            before = dump(args)
            z = audit(*args)
            self.assertEqual(before, dump(args))
            self.assertEqual(z, json.loads(dump(z)))
            self.assertEqual(z["binding"]["rows"], 552)
            self.assertEqual(z["physical"]["all"]["requests"], 156)
            self.assertEqual(z["physical"]["all"]["tokens_missing"], 96)
            self.assertEqual(z["physical"]["h"]["tool_us"], 42*13)
            self.assertEqual(z["logical"]["three"]["h"]["A"]["requests"], 0)
            self.assertEqual(z["logical"]["extended"]["h"]["K"]["path_requests"], 42*4)
            self.assertEqual(z["logical"]["extended"]["h"]["K"]["requests"], 42)
            self.assertEqual(z["logical"]["extended"]["h"]["K"]["wrong"], 42)
            self.assertEqual(z["logical"]["extended"]["n"]["S"]["other"], 96)
            for which in ("score", "charged", "gate", "order"):
                seal, gate, archive, scores = copy.deepcopy(args)
                if which == "score": scores[0]["input"] = scores[-1]["input"]
                if which == "charged": archive["charged"] += 1
                if which == "gate": gate["decision"][MODELS[0]]["alternate"] = "low"
                if which == "order":
                    seal["groups"][77]["order"].reverse()
                    archive["seal"] = sha(seal)
                with self.subTest(case=which), self.assertRaises(ValueError):
                    audit(seal, gate, archive, scores)
