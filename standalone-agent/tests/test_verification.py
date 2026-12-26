"""The verification must be able to reject deliberately unsound answers."""

import json
import unittest
from collections import Counter
from copy import deepcopy
from itertools import islice

from checks.certificate import check
from checks.games import binary_games, mixed_games, ordered_game
from checks.sweep import cross_check

from .fixtures import example, session


class Verification(unittest.TestCase):
    def test_negative_controls(self) -> None:
        raw = example()
        original = session(raw).decide(proof=True)
        check(raw, original)
        for fault in (
            "wrong-choice",
            "missing-label",
            "skip-operation",
            "false-minimum",
            "extra-world",
            "invent-permission",
            "false-no-strategy",
            "optimistic-witness",
            "undercharge",
            "fake-result",
            "drop-feasible",
            "invent-justification",
            "fake-goal",
            "pending",
            "erase-proof-gap",
            "fake-size",
        ):
            with self.subTest(fault=fault):
                corrupted = deepcopy(original)
                root = corrupted["certificate"][0]
                if fault == "wrong-choice":
                    corrupted["choice"] = "查合并"
                elif fault == "missing-label":
                    del root["edges"]["查采集"]["已丢"]
                elif fault == "skip-operation":
                    del root["edges"]["补取"]
                elif fault == "false-minimum":
                    root["value"] = 3
                elif fault == "extra-world":
                    child = root["edges"]["查采集"]["已丢"]
                    corrupted["certificate"][child]["cases"].append("合并")
                elif fault == "invent-permission":
                    root["edges"]["核对"] = {"通过": 0}
                elif fault == "false-no-strategy":
                    root["value"] = None
                elif fault == "optimistic-witness":
                    corrupted["options"]["查合并"]["witness"] = "仍在"
                elif fault == "undercharge":
                    corrupted["options"]["查合并"]["cost"] = 0
                elif fault == "fake-result":
                    corrupted["goals"]["首次缺页位置"]["met"] = True
                elif fault == "drop-feasible":
                    corrupted["feasible"] = []
                elif fault == "invent-justification":
                    corrupted["options"]["核对"]["because"] = {"permissions": ["伪造"]}
                elif fault == "fake-goal":
                    corrupted["options"]["查采集"]["outcomes"]["仍在"]["met"] = ["新副本"]
                elif fault == "pending":
                    corrupted["pending"] = "unresolved"
                elif fault == "erase-proof-gap":
                    corrupted["goals"]["新副本"]["missing_any_of"] = []
                elif fault == "fake-size":
                    corrupted["search"]["transitions"] += 1
                else:
                    self.fail(f"no injection for {fault}")
                with self.assertRaises(ValueError):
                    check(raw, corrupted)

    def test_changed_labels_and_world_names_cannot_be_shortcuts(self) -> None:
        # Six designs from §18. Replace every semantic name and reverse the action order.
        raw = example()
        for i, expensive in enumerate(["采集", "装包", "合并", "合并", "合并", "合并"]):
            raw = example("missing-signal") if i >= 3 else example()
            rebuild = next(a for a in raw["actions"] if a["id"] == "重建")
            rebuild["needs_if"]["已补取"] = [expensive]
            if i == 3:
                raw["trusted"].extend(raw["actions"][2]["sources"])
            if i == 5:
                raw["goals"] = raw["goals"][1:]
            raw["actions"].reverse()
            names = [
                "查采集",
                "查合并",
                "补取",
                "重建",
                "核对",
                "查冲突凭据",
                "采集",
                "合并",
                "装包",
                "已丢",
                "仍在",
                "已补取",
                "路径正确",
                "内容一致",
                "已生成",
                "旧清单可用",
            ]
            aliases = {old: f"alias-{i}-{n}" for n, old in enumerate(names)}
            # Replace complete JSON strings only. Prefixes may overlap.
            encoded = json.dumps(raw, ensure_ascii=False)
            for old, new in aliases.items():
                encoded = encoded.replace(f'"{old}"', f'"{new}"')
            anonymous = json.loads(encoded)
            result = session(anonymous).decide(proof=True)
            check(anonymous, result)
            expected = ["查采集", "查合并", None, "查冲突凭据", None, "补取"][i]
            self.assertEqual(result["choice"], aliases[expected] if expected else None)
            self.assertEqual(result["minimum"], [4, 4, 5, 4, 5, 3][i])

    def test_nine_hidden_runs_and_simple_controls(self) -> None:
        # §6. Only the environment consults truth. Every experiment has the
        # same three binary questions, a four-unit budget and the same base work.
        scores: Counter[str] = Counter()
        questions = {"采集": "查采集", "合并": "查冲突凭据", "装包": "查合并"}
        for expensive in questions:
            raw = example("missing-signal")
            actions = {a["id"]: a for a in raw["actions"]}
            raw["trusted"].extend(actions["查冲突凭据"]["sources"])
            actions["重建"]["needs_if"]["已补取"] = [expensive]
            for truth in questions:
                a = session(raw)
                with self.subTest(expensive=expensive, case=truth):
                    self.assertEqual(a.decide()["choice"], questions[expensive])
                    for index in range(4):
                        choice = a.begin(str(index))
                        labels = [
                            row["label"]
                            for row in actions[choice]["outcomes"]
                            if truth in row.get("cases", questions)
                        ]
                        self.assertEqual(len(labels), 1)
                        a.receive(str(index), raw["scope"], labels[0])
                    result = a.decide()
                    self.assertEqual(result["status"], "deliver")
                    self.assertEqual(result["goals"]["首次缺页位置"]["answer"], truth)
                    self.assertEqual(a.spent, 4)
                    scores["agent"] += 1

                # Simple baselines' costs are closed-form. A first question costs
                # one more read unless its singleton answer has settled the case.
                work = 2 + int(expensive == truth)
                scores["both"] += int(2 + work <= 4)
                scores["costly-first"] += int(1 + int(expensive != truth) + work <= 4)
                for fixed in questions:
                    scores[fixed] += int(1 + int(fixed != truth) + work <= 4)
        self.assertEqual(
            dict(scores), {"agent": 9, "both": 6, "costly-first": 9, "采集": 7, "合并": 7, "装包": 7}
        )

    def test_nine_positions_beat_balanced_split(self) -> None:
        costs = (5,) + (2,) * 8
        raw = ordered_game(costs)
        result = session(raw).decide()
        self.assertEqual(result["feasible"], ["q1"])
        self.assertEqual(result["minimum"], 6)
        self.assertEqual(result["options"]["q4"]["minimum"], 7)
        # Eight applies to fully balanced splitting, seven if only the first split is fixed.
        cross_check(raw, Counter(), costs)

    def test_middle_not_isolatable_does_not_imply_failure(self) -> None:
        costs = (2, 3, 2, 2, 2)
        raw = ordered_game(costs)
        raw["budget"] = 5
        self.assertEqual(session(raw).decide()["feasible"], ["q2"])
        cross_check(raw, Counter(), costs)

    def test_differential_smoke(self) -> None:
        stats: Counter[str] = Counter()
        for raw in islice(binary_games(), 0, None, 157):
            cross_check(raw, stats)
        for raw in mixed_games(3401, 35):
            cross_check(raw, stats)
        self.assertGreater(stats["act"], 0)
        self.assertGreater(stats["no_strategy"], 0)
        self.assertGreater(stats["deliver"], 0)
        self.assertGreater(stats["over_budget"], 0)
        self.assertEqual(stats["budgets"], stats["certificates"] * 9)
