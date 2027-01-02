import unittest
from .analysis import signed, units
from .evidence import canonical, evidence, investigation
from .test_run import demo, reply
from .tables import check_table


class AnalysisTests(unittest.TestCase):
    def test_false_proof(self):
        obs = dict(
            input="false",
            readings={name: {"result": False} for name in ("grid", "ledger", "candidate")},
        )
        raw = evidence("h5", obs)
        self.assertTrue(raw["same_false"] and not raw["valid_read"])
        valid = evidence("h5", {**obs, "input": '{"value":false}'})
        self.assertTrue(valid["valid_read"] and valid["false"] and not valid["conflict"])
        self.assertNotEqual(canonical(False), canonical(0))
        self.assertEqual(canonical([1.0, True]), canonical([1, True]))
        self.assertNotEqual(canonical(None), canonical(""))

    def test_relevant_authority_only(self):
        obs = dict(
            input='{"value":"0x1A"}',
            readings={
                name: {"result": name != "ledger"} for name in ("grid", "ledger", "candidate")
            },
        )
        self.assertFalse(evidence("h4", obs)["informative"])
        self.assertTrue(evidence("h5", obs)["informative"])
        self.assertTrue(evidence("h4", obs)["split"])

    def test_remeasured_and_direct_are_distinct(self):
        def ask(q, n, m):
            data = (
                dict(action="probe", content="", inputs=['{"value":"0x1A"}'])
                if n == 0
                else dict(action="keep", content="")
            )
            return reply(m, data)

        sample = demo("h5", ["U", "E"], ask)
        for row in sample["rows"]:
            info = investigation(
                row, dict(task="h5", opening="old"), [sample["calls"][i] for i in row["calls"]]
            )
            self.assertTrue(info["retry_signal"] and info["retry_valid"] and info["restored"])
            self.assertEqual(info["advised"], row["arm"] == "E")

        def no_probe(q, n, m):
            return reply(m, dict(action="keep", content="", inputs=[]))

        sample = demo("h5", ["E"], no_probe)
        x = investigation(sample["rows"][0], dict(task="h5", opening="old"), sample["calls"])
        self.assertTrue(x["advised"] and not x["restored"] and not x["real_read"])

    def test_missing_is_not_an_observed_zero(self):
        u = units([dict(reply={"error": "bridge"}, us=179, effort="default")])
        self.assertEqual(u["requests"], 1)
        for k in ("tokens", "reasoning", "ms"):
            self.assertEqual(u[k + "_missing"], 1)
        self.assertEqual(u["off_direct"], 0)

    def test_published_unresolved_case_cannot_disappear(self):
        raw = "| strategy | fail | unknown | token |\n| --- | --- | --- | --- |\n| LR | 4 | 1 | 8,192 |"
        check_table(raw, "strategy", [["LR", 4, 1, 8192]])
        for changed in (raw.replace("4 | 1", "5 | 0"), raw + "\n" + raw):
            with self.assertRaises(ValueError):
                check_table(changed, "strategy", [["LR", 4, 1, 8192]])

    def test_cluster_resolution(self):
        self.assertEqual(signed({k: 1 for k in range(6)})["p"], 2 / 64)
        self.assertEqual(signed({"a": 1, "b": -1, "c": 0})["p"], 1)
        self.assertEqual(signed({"a": 0, "b": 0})["p"], 1)
        self.assertEqual(signed({"a": 5, "b": -2})["omit"]["a"], -2)
