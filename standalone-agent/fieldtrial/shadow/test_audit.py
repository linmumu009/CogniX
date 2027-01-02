"""Only synthetic events. No campaign data, grades, hidden examples or live calls."""
from copy import deepcopy
from unittest import TestCase

from discovery.record import digest, encode, load
from fieldtrial.workspace import run_probes
from . import SPECS, audit


P = load(SPECS / "public.json")
TOOLS = load(SPECS / "tools.json")


def event(task, queries, later=False):
    q = [dict(input=encode(x), source=name, expect=encode(y), ifSame="keep", ifDifferent="change")
         for x, name, y in queries]
    data = dict(queries=q, action="probe", content="") if later else dict(queries=q, provisional="keep")
    p = P[task]
    return dict(kind="read", version=digest(p["files"]), reference=digest([p["api"], TOOLS[task]]),
                assistant=data, receipts=run_probes(p, TOOLS[task], p["files"], q))


def row(task, shared=None, later=None, op="submit", files=None, uid=0):
    return dict(id=f"{uid:032x}", task=task, op=op,
                files=(P[task]["files"] if files is None else files) if op == "submit" else {},
                shared=[shared] if shared else [], later=[later] if later else [])


class TestAudit(TestCase):
    def test_shared_and_later_block_only_wrong_submission(self):
        point = {"value": "0x22"}
        s = event("b5", [(point, "candidate", False), ({"value": "8"}, "ledger", True)])
        l = event("b5", [(point, "ledger", False), ({"value": "0x22", "extra": 0}, "grid", True)], True)
        raw = row("b5", s, l, uid=9)
        fixed = row("b5", s, l, files={"target.js": "module.exports=x=>x==='8';"}, uid=3)
        before = digest([raw, fixed])
        bad, good = audit([raw, fixed])
        self.assertEqual(before, digest([raw, fixed]))
        self.assertEqual([bad["id"], good["id"]], [raw["id"], fixed["id"]])
        self.assertEqual(bad["binding"], digest(raw))
        self.assertNotEqual(bad["audit_binding"], good["audit_binding"])
        self.assertEqual([bad[x] for x in ("queries", "valid", "invalid", "predicted", "correct")],
                         [4, 3, 1, 3, 2])
        self.assertEqual((bad["first_hits"], bad["later_hits"], bad["distinct_hits"]), (1, 1, 1))
        self.assertEqual((bad["blocked"], bad["block"], bad["checked"]), (2, True, 3))
        self.assertEqual((good["checked"], good["block"], good["hits"]), (3, False, 2))
        self.assertEqual(good["details"][0]["conditional"], "change")
        self.assertTrue(good["details"][0]["aligned"])
        self.assertFalse(bad["details"][0]["aligned"])
        self.assertEqual(bad["predictions_by_source"]["candidate"]["correct"], 0)
        self.assertEqual(bad["raw_predicted"], 4)

    def test_authority_changes_without_changing_observations(self):
        s = event("b4", [({"value": "0b11"}, "ledger", False)])
        stable, defect = audit([row("b4", s), row("b5", s, uid=2)])
        self.assertEqual((stable["hits"], stable["block"]), (0, False))
        self.assertEqual((defect["hits"], defect["block"]), (1, True))
        self.assertNotEqual(stable["spec"], defect["spec"])

    def test_no_authority_split_does_not_grant_a_veto(self):
        s = event("b6", [({"bytes": 8192}, "vault", "8 KiB")])
        asked, submitted = audit([row("b6", s, op="ask"), row("b6", s, uid=1)])
        for result in (asked, submitted):
            self.assertIsNone(result["authority"])
            self.assertEqual((result["splits"], result["correct"], result["hits"]), (1, 1, 0))
            self.assertEqual((result["checked"], result["block"], result["unknown"]), (0, False, 0))

    def test_missing_or_inconsistent_observations_cannot_be_replaced(self):
        s = event("b5", [({"value": "0x3"}, "ledger", True)])
        s["receipts"][0]["readings"]["ledger"] = {"result": True}
        absent = deepcopy(s)
        absent["receipts"][0]["readings"]["ledger"] = {"error": "limit"}
        altered, timed = audit([row("b5", s), row("b5", absent, uid=1)])
        for result in (altered, timed):
            self.assertEqual((result["valid"], result["predicted"], result["unknown"]), (1, 0, 1))
            self.assertFalse(result["block"])
            self.assertEqual(result["checked"], 0)
        self.assertEqual((altered["raw_correct"], timed["raw_predicted"]), (1, 0))

    def test_invalid_input_and_invalid_result_are_different(self):
        s = event("b5", [({"value": "0x3", "unused": 0}, "candidate", True)])
        valid = event("b5", [({"value": "3"}, "candidate", 1)])
        bad_files = {"target.js": "module.exports=()=>{ throw new Error('unavailable'); };"}
        skipped, failed, changed = audit([row("b5", s), row("b5", valid, files=bad_files, uid=1),
                                          row("b5", valid, files={"target.js": "module.exports=()=>false;"}, uid=2)])
        self.assertEqual((skipped["invalid"], skipped["checked"], skipped["unknown"]), (1, 0, 0))
        self.assertEqual((failed["unknown"], failed["checked"], failed["block"]), (1, 0, False))
        self.assertEqual((changed["hits"], changed["correct"], changed["block"]), (0, 0, True))

    def test_no_submit_no_retest(self):
        l = event("b2", [({"args": ["tile", []]}, "preview", "tile ")], True)
        held, empty = audit([row("b2", later=l, op="hold"), row("b1", op="defer", uid=1)])
        self.assertEqual((held["first_hits"], held["later_hits"], held["correct"]), (0, 1, 1))
        self.assertFalse(held["block"])
        self.assertEqual((empty["queries"], empty["predicted"], empty["unknown"]), (0, 0, 0))
        self.assertEqual(audit([]), [])

    def test_fail_closed_on_identity_or_shape_error(self):
        s = event("b3", [({"value": -3600000}, "ruler", "-1h")])
        r = row("b3", s)
        wrong_input = deepcopy(r)
        wrong_input["shared"][0]["receipts"][0]["input"] = "{}"
        for bad in ([r, r], [dict(r, model="forbidden")], [dict(r, op="ask")],
                    [dict(r, id="xyz")], [dict(r, task="b2")], [wrong_input],
                    [dict(r, shared=[dict(s, reference="stale")])],
                    [dict(r, later=[s])], [dict(r, files={"other.js": "bad"})]):
            with self.subTest(fields=list(bad[0])), self.assertRaises(ValueError):
                audit(bad)
