"""In-memory invented transcripts only. Never read a campaign archive during these tests."""
from copy import deepcopy
import unittest

from discovery.record import digest
from ..contract import request, schedule
from ..workspace import history_view
from . import MODELS, compare, recompute
from .controls import control
from .trace import verify


def fixture():
    groups = schedule()
    time = "2027-01-02T00:00:00+00:00"
    seal = dict(registered=time, groups=groups, models=list(MODELS), workers_per_model=3,
                cap=344, output_cap=8192, name="fieldtrial-01", effort="provider default")
    archive = dict(seal=digest(seal), started=time, ended=time, records=[], charged=0)
    tasks, tools, spec, rows = {}, {}, {}, []
    for g in groups:
        task = g["task"]
        b, ask = task.startswith("b"), task == "b6"
        p = dict(files={"target.js": "old"}, public={"test": "x"}, goal=task)
        if b:
            p.update(input="JSON", sources={"s": "source"}, api="x")
            tools[task] = {"s": "mock"}
            spec[task] = dict(valid="return typeof x==='number' && x>0;")
        tasks[task] = p, dict(expected="ask" if ask else "submit", hidden={"other": "x"},
                              reference=p["files"] if task=="b4" else {"target.js": "fixed"})

        def build(plan, prefix=None):
            arm, uid = plan.get("arm"), plan["id"]
            files = p["files"]
            path = dict(id=uid, events=[], calls=[], tools=[], question="", files={},
                        remaining=prefix["remaining"] if prefix else 8192)
            prior = prefix["events"] if prefix else []

            def call(phase, cap, data=None, issue="", view=None):
                wire = request(p, phase, cap, files=files, history=view, arm=arm)
                reply = dict(input=100, output=10, tokens=110, reported=g["model"], ms=3)
                reply.update({"error": issue} if issue else {"data": data})
                path["calls"].append(dict(phase=phase, limit=cap, request=digest(wire), us=5,
                                          reply=reply, issue=issue))
                archive["charged"] += 1
                path["remaining"] -= 10

            def observe(phase, points, view=None):
                queries = [dict(input=x, source="s", expect="1", ifSame="ask", ifDifferent="keep")
                           for x in points]
                data = dict(queries=queries)
                if phase == "investigate":
                    data.update(provisional="keep")
                else:
                    data.update(action="probe", content="")
                call(phase, 2048 if phase == "investigate" else 4096, data, view=view)
                readings = [dict(input=x, readings={"candidate": {"result": x}, "s": {"result": 2}})
                            for x in points]
                path["events"].append(dict(kind="read", version=digest(files), assistant=data,
                                           reference=digest(["x", tools[task]]), receipts=readings))
                path["tools"].append(dict(kind="read", cells=2*len(points), us=7))

            def check(data, ok):
                nonlocal files
                if data["action"] == "submit":
                    files = {"target.js": data["content"]}
                path["events"].append(dict(kind="check", assistant=data, version=digest(files),
                                           published=ok, fixable=not ok,
                                           receipts={"test": "pass" if ok else "mismatch"}))
                path["tools"].append(dict(kind="check", cells=1, us=7))

            if not arm:
                if task == "b1":
                    call("investigate", 2048, issue="format")
                else:
                    x = {"b2": "1", "b4": "1.0", "b5": "-1"}.get(task, "2")
                    observe("investigate", ["1", x])
                path.update(op="prefix", reason="format" if task == "b1" else "observed")
                return path
            view = history_view(arm, prior)
            if arm == "S":
                observe("optional", ["3"], view)
                view = history_view(arm, prior + path["events"])
            if arm == "R":
                failed = dict(action="submit", content="broken")
                call("decision", 6144, failed)
                check(failed, False)
                view = history_view(arm, path["events"])
            if arm in "FP":
                view = {"note": "prepare"} if arm == "P" else None
                call("note", 2048, view, "" if view else "length")
            op = "defer" if arm in "LD" else "ask" if ask else "keep" if b else "submit"
            data = dict(action=op, content={"submit": "new", "ask": "which?"}.get(op, ""))
            if arm in "LH":
                data["queries"] = []
                call("optional", 4096, data, view=view)
            else:
                call("decision", path["remaining"], data, view=view)
            if op in ("keep", "submit"):
                check(data, True)
                path.update(op="submit", files=files, reason="committed")
            elif op == "ask":
                path.update(op=op, question=data["content"], reason="clarify")
            else:
                path.update(op=op, reason="model_deferred")
            anon = dict(task=task, id=uid, op=path["op"], files=path["files"], question=path["question"])
            submitted, wrong = path["op"] == "submit", arm == "F"
            score = dict(id=uid, task=task, op=path["op"], input=digest(anon), binding=digest(tasks[task]),
                         version=digest(files) if submitted else None, expected=tasks[task][1]["expected"],
                         wrong=wrong, changed=op=="submit", wrong_edit=False, held=not ask and not submitted,
                         public={}, hidden={"other": "mismatch"} if wrong else {}, tested=submitted,
                         invalid_files=False, clarification=dict(coverage=True, intent=True) if op=="ask" else None)
            score["pass"] = arm not in "LDF"
            rows.append((anon, score))
            return path

        shared = build(g) if b else None
        archive["records"].append(dict(id=g["id"], shared=shared, rows=[build(r, shared) for r in g["rows"]]))
    rows.sort(key=lambda pair: pair[0]["id"])
    main, anchors = [[r for r in rows if r[0]["task"].startswith("k") == k] for k in (False, True)]
    scores, calibration = [[s for r,s in group] for group in (main, anchors)]
    scoring = dict(rows=digest([r for r,s in main]), anchors=digest([r for r,s in anchors]),
                   scores=digest(scores), calibration=digest(calibration))
    return seal, archive, scores, calibration, scoring, tasks, tools, spec


class ReviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = fixture()
        cls.checked, cls.extra = recompute(*cls.data)

    def test_numbers_from_design(self):
        c, x = self.checked, self.extra
        self.assertEqual(c["physical"]["requests"], 296)
        self.assertEqual(c["physical"]["tokens"], 296 * 110)
        self.assertEqual(c["physical"]["unknown"]["cached"], 296)
        self.assertEqual(c["shared"]["cells"], 80)
        self.assertEqual(x["logical"]["requests"], 344)
        self.assertEqual(c["panels"]["a"]["total"]["F"]["wrong"], 24)
        self.assertEqual(c["panels"]["a"]["total"]["R"]["accepted"], 24)
        self.assertEqual(c["panels"]["b"]["total"]["H"]["cost"]["requests"], 48)
        self.assertEqual(c["panels"]["b"]["total"]["S"]["correct_ask"], 4)
        self.assertEqual(c["panels"]["b"]["total"]["S"]["cost"]["per_delivery"]["tokens"], 330)
        ctrl = x["controls"]
        self.assertEqual(ctrl["same_first"]["pass_HLS"], {"101": 4})
        self.assertEqual(ctrl["same_first"]["disagreement"], 4)
        self.assertEqual(ctrl["same_first_metering"]["same_input"], 4)
        self.assertEqual(ctrl["same_first_metering"]["by_arm"]["H"]["tokens"], 440)
        self.assertEqual(ctrl["hl_multi"]["n"], 12)
        self.assertEqual(ctrl["hl_multi_number"], 8)

    def test_analysis_is_only_a_target(self):
        report = deepcopy(self.checked)
        report["unrelated"] = True
        compare(report, self.checked)
        for obj, key in ((report["physical"], "tokens"), (report["shared"], "requests"),
                         (report["panels"]["a"]["total"]["D"], "accepted"), (report["rows"][0], "id")):
            old = obj[key]
            obj[key] = None
            with self.assertRaisesRegex(ValueError, key):
                compare(report, self.checked)
            obj[key] = old

    def test_detect_tampering(self):
        for field, bad in (("reported", "other"), ("cached", 101), ("output", 8193),
                           ("tokens", True), ("request", "other"), ("limit", 1), ("us", -1),
                           ("remaining", 0), ("id", "other"), ("charged", 300), ("scores", "other"),
                           ("pass", None), ("version", "other")):
            with self.subTest(field=field):
                data = deepcopy(self.data)
                path = data[1]["records"][0]["rows"][0]
                call = path["calls"][0]
                for obj in (data[4], data[1], path, call, call["reply"], data[3][0]):
                    if field in obj or field == "cached" and obj is call["reply"]:
                        obj[field] = bad
                        break
                with self.assertRaises(ValueError):
                    recompute(*data)

    def test_http_is_not_paid_zero(self):
        seal, archive, _, _, _, tasks, _, _ = self.data
        g = seal["groups"][0]
        path = deepcopy(archive["records"][0]["rows"][0])
        path.update(op="hold", reason="http-429", files={}, events=[], tools=[], remaining=0)
        path["calls"][0].update(issue="http-429", reply={"error": "http-429", "ms": 1})
        cost = verify(path, path["id"], "K", g["model"], tasks[g["task"]][0], {})
        self.assertEqual((cost["requests"], cost["missing_tokens"]), (1, 1))

    def test_unfunded_is_not_an_identical_request(self):
        branches = {arm: dict(first_request=None, first_action=None, pass_task=False,
                              limits=[2048]) for arm in "HLS"}
        result = control([dict(id="g", task="b1", model="example", rep=1, branches=branches,
                               prefix="http-429", receipts=[], heads={})], {"b1": {"valid": ""}})
        self.assertEqual((result["incomplete"], result["same_first"]["n"]), (1, 0))

    def test_b_request_identity_and_scope(self):
        for fault in ("prefix", "sibling", "residual", "read", "extra", "absent", "local_id",
                      "overrun", "reasoning"):
            with self.subTest(fault=fault):
                data = deepcopy(self.data)
                i = next(i for i, g in enumerate(data[0]["groups"]) if g["task"] == "b3")
                group = data[1]["records"][i]
                prefix = group["shared"]
                paths = {r["arm"]: x for r, x in zip(data[0]["groups"][i]["rows"], group["rows"])}
                head = paths["H"]["calls"][0]
                if fault == "prefix":
                    head["request"] = prefix["calls"][0]["request"]
                elif fault == "sibling":
                    head["request"] = paths["L"]["calls"][0]["request"]
                elif fault == "residual":
                    paths["S"]["calls"][1]["limit"] = 8182
                elif fault == "read":
                    prefix["events"][0]["receipts"].reverse()
                elif fault == "extra":
                    paths["H"]["calls"].append(head)
                elif fault == "absent":
                    paths["H"]["calls"].clear()
                elif fault == "overrun":
                    head["reply"].update(output=4097, tokens=4197)
                elif fault == "reasoning":
                    head["reply"]["reasoning"] = 11
                else:
                    paths["H"]["id"] = paths["L"]["id"]
                with self.assertRaises(ValueError):
                    recompute(*data)
