"""Tiny invented transcripts only. Never open a live or historical archive."""
from copy import deepcopy
from unittest import TestCase

from . import aggregate, grade, group, interruptions
from .__main__ import openings
from .ledger import ARMS, HISTORY, MODELS, calibration, costs, digest, ident, report, usage
from .paths import packet

PUBLIC = dict(goal="example", files={"target.js": "old"}, public={"one": "test"})
PROBE = dict(PUBLIC, input="x", api="sample", sources={"reader": "R"})
SCHEMA = {"type": "object"}
GATE = dict(alternate="", investigation="default")


def sample(panel, suffix="1"):
    spec = dict(id="unit", task=panel+suffix, model=MODELS[0], opening="", rows=[
        dict(id=arm, arm=arm) for arm in ARMS[panel]])
    return spec, dict(id="unit", rows=[], calls=[])


def call(record, arm, phase, limit, reply, log=(), files=None, mode="default"):
    p = PROBE if arm in ("U", "E", "S") else PUBLIC
    view = [{k: e[k] for k in ("assistant", "receipts", "kind")} for e in log]
    key = packet(p, files or p["files"], view, phase, mode, limit, SCHEMA if arm=="S" else None)
    uid = ident("unit", arm, "start" if phase == "open" else "answer")
    turn = sum(c["uid"] == uid for c in record["calls"])
    c = dict(uid=uid, turn=turn, phase=phase, request=key, us=8, limit=limit,
             effort=mode, issue=reply.get("error", ""),
             reply=dict(reported=MODELS[0], input=10, output=2, tokens=12, items=1, **reply))
    record["calls"].append(c)
    return len(record["calls"]) - 1


def path(record, arm, indices, balance, events):
    tools = []
    for e in events:
        if e["kind"] == "check":
            tools.append(dict(kind="check", cells=1, us=5))
        elif "readings" in e["receipts"][0]:
            tools.append(dict(kind="read", cells=2, us=3))
    row = dict(id=arm, arm=arm, calls=indices, remaining=balance, events=events, tools=tools,
               files={}, question="", op="defer", reason="model_deferred")
    record["rows"].append(row)
    return row


def reading(data, reject=False):
    result = dict(input="false", readings={"candidate": {"result": False}, "reader": {"result": 0}})
    if reject:
        result = dict(input="false", kind="invalid_arguments", reason="expected object")
    return dict(kind="read", version=digest(PROBE["files"]), assistant=data, reference="ref",
                receipts=[result])


def branches(split):
    g, record = sample("b")
    action = dict(inputs=["false"])
    a = call(record, "U", "open", 2048, dict(data=action))
    choice = dict(data=dict(action="defer", content="", inputs=[]))
    u, e = [reading(action)], [reading(action, split)]
    b = call(record, "U", "choice", 4096, choice, u)
    c = call(record, "E", "choice", 4096, choice, e) if split else b
    path(record, "U", [a, b], 8188, u)
    path(record, "E", [a, c], 8188, e)
    d = call(record, "S", "open", 2048, dict(error="length"))
    f = call(record, "S", "choice", 4096, choice)
    path(record, "S", [d, f], 8188, [])
    return g, record


class Counts(TestCase):
    def test_path_and_physical_totals(self):
        pair = branches(False)
        rows = [dict(id=arm, task="b1", op="defer", question="", files={}) for arm in "ESU"]
        scores = [dict(id=row["id"], task="b1", op="defer", expected="submit", input=digest(row),
                       public={}, hidden={}, held=True, wrong=False, wrong_edit=False, changed=False,
                       tested=False, version=None, invalid_files=False, clarification=None,
                       **{"pass": False}) for row in rows]
        result = aggregate([pair], scores, {MODELS[0]: GATE}, {"b1": PROBE}, {"b1": SCHEMA}, {})
        self.assertEqual(result["anonymous"], digest(rows))
        self.assertEqual(result["physical"]["requests"], 4)
        self.assertEqual(result["shared"]["requests"], 2)
        self.assertEqual(result["logical"]["requests"], 6)
        self.assertEqual(result["physical"]["tool_us"], result["logical"]["tool_us"])
        self.assertEqual(result["panels"]["b"][MODELS[0]]["all"]["held"], 3)
        self.assertEqual(result["per_model"][MODELS[0]]["unknown"]["reasoning"], 4)

    def test_shared_and_split(self):
        for split in (True, False):
            g, r = branches(split)
            paid, shared, summary = group(g, r, GATE, PROBE, SCHEMA)
            self.assertEqual(paid["requests"], 4 + split)
            self.assertEqual(shared["requests"], 2 - split)
            self.assertEqual((paid + shared)["tokens"], 72)
            self.assertEqual((paid["tool_runs"], shared["tool_runs"]), (2-split, 0))
            self.assertEqual(summary["split_at_choice"], int(split))
            r["rows"][1]["calls"][1] = 1 if split else 2
            with self.assertRaisesRegex(ValueError, "shared"):
                group(g, r, GATE, PROBE, SCHEMA)

    def test_extra_or_wrong_payment(self):
        for field in ("uid", "request", "limit", "turn", "effort", "unused"):
            g, r = branches(True)
            if field == "unused":
                r["calls"].append(deepcopy(r["calls"][0]))
            else:
                r["calls"][0][field] = False
            with self.subTest(field=field), self.assertRaises(ValueError):
                group(g, r, GATE, PROBE, SCHEMA)

    def test_repair_requires_known_failure(self):
        g, r = sample("a")
        for arm, cap in (("DF", 8192), ("DR", 6144)):
            events, indices = [], []
            files = PUBLIC["files"]
            for i, content in enumerate(("bad", "fixed")):
                data = dict(action="submit", content=content)
                indices.append(call(r, arm, "decision", 8190 if i else cap, dict(data=data), events, files))
                files = {"target.js": content}
                events.append(dict(kind="check", assistant=data, version=digest(files),
                                   receipts={"one": "pass" if i else "mismatch"},
                                   published=bool(i), fixable=not i))
            path(r, arm, indices, 8188, events).update(op="submit", files=files, reason="committed")
        self.assertEqual(group(g, r, GATE, PUBLIC)[0]["requests"], 4)
        with self.assertRaises(ValueError):
            group(g, r, dict(GATE, alternate="none"), PUBLIC)
        for row in r["rows"]:
            first = row["events"][0]
            for status in ("pass", "limit"):
                first.update(receipts={"one": status}, fixable=False, published=status == "pass")
                with self.assertRaisesRegex(ValueError, "outcome"):
                    group(g, r, GATE, PUBLIC)
            first.update(receipts={"one": "mismatch"}, fixable=True, published=False)

    def test_historical_balance(self):
        g, r = sample("h", "5")
        event = reading({"queries": [{"input": "false"}]})
        old = dict(remaining=8000, event=event)
        for arm in ("U", "E"):
            log = [reading(event["assistant"], arm == "E")]
            i = call(r, arm, "choice", 4096, dict(data=dict(action="defer", content="", inputs=[])), log)
            path(r, arm, [i], 7998, log)
        self.assertEqual(group(g, r, GATE, PROBE, old=old)[0]["requests"], 2)
        with self.assertRaisesRegex(ValueError, "balance"):
            group(g, r, GATE, PROBE, old=dict(old, remaining=8001))
        old["event"]["receipts"][0]["readings"]["candidate"]["result"] = 0
        with self.assertRaisesRegex(ValueError, "historical"):
            group(g, r, GATE, PROBE, old=old)

    def test_prior_openings(self):
        records = []
        for i, uid in enumerate(HISTORY):
            data = {"queries": [{"input": "false"}]}
            c = dict(phase="investigate", limit=2048, issue="",
                     reply=dict(data=data, input=5, output=10+i, tokens=15+i))
            prior = dict(id=uid, op="prefix", remaining=8182-i, events=[reading(data)], calls=[c])
            records.append(dict(id=uid, shared=prior))
        expected = [8182, 8181, 8180, 8179]
        self.assertEqual([v["remaining"] for v in openings(records).values()], expected)
        records[1]["shared"]["remaining"] += 1
        with self.assertRaisesRegex(ValueError, "opening"):
            openings(records)

    def test_over_cap_and_unknown(self):
        g, r = sample("a")
        for arm, cap in (("DF", 8192), ("DR", 6144)):
            i = call(r, arm, "decision", cap, dict(error="length"))
            r["calls"][i].update(issue="over_cap")
            r["calls"][i]["reply"].update(output=cap+1, tokens=cap+11)
            path(r, arm, [i], 0, []).update(op="hold", reason="over_cap")
        paid = report(group(g, r, GATE, PUBLIC)[0])
        self.assertEqual((paid["output"], paid["over_cap"]), (14338, 2))
        self.assertEqual(paid["unknown"]["reasoning"], 2)
        r["calls"][0]["reply"]["reasoning"] = True
        with self.assertRaises(ValueError):
            usage(r["calls"][0], MODELS[0])

    def test_calibration_evidence(self):
        pairs = []
        for effort in ("default", "none", "low"):
            for i in range(1, 3 if effort == "low" else 4):
                reply = dict(output=10, reported="m", items=0)
                if effort != "none":
                    reply.update(items=1, reasoning=8, echo="low" if effort == "low" else "high")
                pairs.append((dict(model="m", task="k"+str(i), rows=[dict(arm=effort, id=i)]),
                              dict(calls=[dict(effort=effort, reply=reply)], rows=[dict(id=i, op="submit")])))
        self.assertEqual(calibration(pairs, "m")["none_evidence"], "item-switch")
        pairs[2][1]["calls"][0]["reply"] = {"error": "bridge"}
        self.assertEqual(calibration(pairs, "m")["alternate"], "low")
        for _, record in pairs[3:6]:
            record["calls"][0]["reply"]["reasoning"] = 0
        self.assertEqual(calibration(pairs, "m")["none_evidence"], "direct")
        self.assertEqual(calibration(pairs, "m")["investigation"], "none")

    def test_startup(self):
        pairs, lost = [], []
        for model, task, us in zip(MODELS, ("k3", "k1"), (259838, 258690)):
            c = dict(uid=task, us=us, turn=0, request="opaque", reply={"error": "bridge"})
            lost.append(dict(c, task=task, model=model))
            pairs.append((dict(task=task, model=model, rep=0), dict(calls=[dict(c, effort="default")])))
        interruptions(pairs, lost[::-1])
        self.assertEqual(report(costs([dict(c, issue="bridge") for c in lost]))["unknown"]["tokens"], 2)
        with self.assertRaises(ValueError):
            interruptions(pairs, lost[1:])

    def test_ask_is_not_delivery(self):
        anon = dict(id="a", op="ask", task="h6", files={}, question="Which client?")
        s = dict(id="a", op="ask", task="h6", version=None, tested=False, input=digest(anon),
                 expected="ask", clarification=dict(intent=True, coverage=True), invalid_files=False,
                 wrong=False, wrong_edit=False, held=False, changed=False, public={}, hidden={})
        s["pass"] = True
        outcome = grade(anon, s, {})
        self.assertTrue(outcome["correct_ask"] and not outcome["accepted"])
        anon["question"] = "Something else?"
        with self.assertRaises(ValueError):
            grade(anon, s, {})
