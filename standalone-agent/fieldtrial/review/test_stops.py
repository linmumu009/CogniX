"""Synthetic interruptions. All file access in the CLI test uses an in-memory fixture."""
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from discovery.record import digest, encode
from . import recompute
from .__main__ import run
from .stops import PINNED, check_stops
from .test_review import fixture


def paths(archive):
    for group in archive["records"]:
        if group["shared"]:
            yield group["shared"]
        yield from group["rows"]


def snapshot(archive, n=None):
    calls = [([p["id"], i], {k: c[k] for k in ("us", "reply", "request")})
             for p in paths(archive) for i, c in enumerate(p["calls"])][:n]
    calls.sort()
    return dict(count=len(calls), seal=archive["seal"], keys=[k for k, c in calls],
                receipts=digest(calls), timed_out=[k for k, c in calls if c["reply"].get("error") == "timeout"])


def interrupted():
    data = fixture()
    seal, archive, scores, calibration, scoring, tasks, _, _ = data
    grades = {s["id"]: s for s in scores + calibration}
    anonymous, cuts = {}, {}
    turns = {"K": 0, "D": 0, "F": 0, "P": 1, "R": 1, "H": 0, "L": 0, "S": 1}

    def cut(path, arm):
        i = turns.get(arm, 0)
        before = int(i and arm in ("R", "S"))
        path.update(calls=path["calls"][:i+1], events=path["events"][:before],
                    tools=path["tools"][:before], remaining=0, files={}, question="",
                    op="prefix" if arm == "prefix" else "hold", reason="timeout")
        path["calls"][i].update(issue="timeout", us=180001000, reply=dict(error="timeout", ms=180000))
        cuts[arm] = path

    for g, group in zip(seal["groups"], archive["records"], strict=True):
        task = g["task"]
        shared = task == "b3" and "prefix" not in cuts
        if shared:
            cut(group["shared"], "prefix")
        for r, path in zip(g["rows"], group["rows"], strict=True):
            arm = r["arm"]
            if shared:
                path.update(op="hold", reason="prefix_unfunded", calls=[], events=[], tools=[],
                            remaining=0, files={}, question="")
                cuts["dependent"] = path
            elif arm not in cuts and (arm == "K" or task in ("a1", "b1")):
                cut(path, arm)
            uid = path["id"]
            anon = dict(task=task, **{k: path[k] for k in ("id", "files", "question", "op")})
            anonymous[uid] = anon
            if path["op"] == "hold":
                grades[uid].update(op="hold", held=tasks[task][1]["expected"] == "submit",
                                   input=digest(anon), tested=False, changed=False, version=None,
                                   hidden={}, wrong=False, clarification=None, **{"pass": False})
    archive["charged"] = sum(len(p["calls"]) for p in paths(archive))
    scoring.update(rows=digest([anonymous[s["id"]] for s in scores]),
                   anchors=digest([anonymous[s["id"]] for s in calibration]),
                   scores=digest(scores), calibration=digest(calibration))
    return data, cuts


class StopTests(TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample = interrupted()

    def test_all_arms_and_prefix(self):
        data, cuts = self.sample
        first, last = snapshot(data[1], 1), snapshot(data[1])
        first["groups"] = {"not_started": 55, "saved": 1}
        checked, extra = recompute(*data, stops=[first, last])
        self.assertEqual(extra["stops"]["timeouts"], 9)
        self.assertEqual(checked["physical"]["requests"], 291)
        self.assertEqual(checked["physical"]["unknown"]["tokens"], 9)
        self.assertEqual(checked["physical"]["tokens"], 282 * 110)
        self.assertEqual(extra["logical"]["unknown"]["tokens"], 11)
        self.assertEqual(checked["shared"]["unknown"]["output"], 1)
        self.assertEqual(extra["controls"]["incomplete"], 1)
        self.assertIsNone(checked["panels"]["a"]["total"]["P"]["cost"]["per_delivery"]["tokens"])
        self.assertEqual(sum(r["reason"] == "prefix_unfunded" for r in checked["rows"]), 3)
        self.assertEqual(cuts["F"]["calls"][0]["phase"], "note")

    def test_snapshot_authentication(self):
        data, _ = self.sample
        archive = data[1]
        pause = snapshot(archive)
        for field, bad in (("seal", ""), ("count", 0), ("timed_out", pause["timed_out"][1:]),
                           ("keys", pause["keys"][::-1]), ("receipts", ""), ("groups", {"partial": 2})):
            with self.subTest(field=field), self.assertRaises(ValueError):
                check_stops(archive, [{**pause, field: bad}])
        for stops in ([], [snapshot(archive, 1)], [pause, pause], [pause, snapshot(archive, 1)]):
            with self.assertRaises(ValueError):
                check_stops(archive, stops)
        with patch.dict(PINNED, {archive["seal"]: {pause["count"]: digest(pause)}}):
            with self.assertRaisesRegex(ValueError, "pinned"):
                check_stops(archive, [{**pause, "groups": {"complete": 56}}])

    def test_every_earlier_receipt_is_bound(self):
        archive = self.sample[0][1]
        pause = snapshot(archive, 2)
        for field, bad in (("us", 6), ("request", "changed"), ("reply", {"error": "format"})):
            other = deepcopy(archive)
            other["records"][1]["rows"][0]["calls"][0][field] = bad
            with self.assertRaisesRegex(ValueError, "receipt digest"):
                check_stops(other, [pause, snapshot(other)])

    def test_malformed_even_if_listed(self):
        for fields in ({"ms": 178999}, {"ms": 200000}, {"ms": 180000.0}, {"reported": "qwen4-max"},
                       {"tokens": 0}, {"input": 0}, {"output": 0}, {"data": {}}, {"us": 179994999}):
            data, cuts = deepcopy(self.sample)
            c = cuts["K"]["calls"][0]
            (c if "us" in fields else c["reply"]).update(fields)
            reason = "invalid meter" if type(fields.get("ms")) is float else "unverified timeout"
            with self.subTest(fields=fields), self.assertRaisesRegex(ValueError, reason):
                recompute(*data, stops=[snapshot(data[1])])

    def test_no_reuse_or_retry(self):
        for arm, fault in (("F", "remaining"), ("S", "remaining"), ("prefix", "remaining"),
                           ("F", "retry"), ("dependent", "retry"), ("dependent", "reason")):
            data, cuts = deepcopy(self.sample)
            path = cuts[arm]
            if fault == "retry":
                path["calls"].append(data[1]["records"][1]["rows"][0]["calls"][0])
                data[1]["charged"] += 1
            else:
                path[fault] = 1 if fault == "remaining" else "timeout"
            with self.subTest(arm=arm, fault=fault), self.assertRaisesRegex(ValueError, "terminal state"):
                recompute(*data, stops=[snapshot(data[1])])

    def test_entry_reads_stops_before_comparing_analysis(self):
        data, _ = deepcopy(self.sample)
        seal, archive, _, _, _, tasks, tools, spec = data
        files = {"investigation/authority.json": spec, "investigation/tools.json": tools}
        for panel, folder in zip("abk", ("work", "investigation", "anchor")):
            for i, key in enumerate(("public", "private")):
                files[f"{folder}/{key}.json"] = {k: t[i] for k, t in tasks.items() if k.startswith(panel)}
        seal["hashes"] = {k: sha256(encode(v).encode()).hexdigest() for k, v in files.items()}
        archive["seal"] = digest(seal)
        pause = snapshot(archive)
        expected, _ = recompute(*data, stops=[pause])
        for k, value in zip(("seal", "records", "scores", "calibration", "scoring", "analysis"),
                            (*data[:5], expected), strict=True):
            files[f"batch/{k}.json"] = value
        root = Path("synthetic")
        name = f"batch/stops/{pause['count']:03d}.json"
        files[name] = pause

        def read(path, *args):
            return encode(files[path.relative_to(root).as_posix()])

        with patch.object(Path, "read_text", read), patch.object(Path, "glob", return_value=[root/name]) as glob:
            self.assertEqual(run(root, detail=True)["stops"]["timeouts"], 9)
            glob.return_value = []
            with self.assertRaisesRegex(ValueError, "unregistered timeout"):
                run(root, detail=True)
