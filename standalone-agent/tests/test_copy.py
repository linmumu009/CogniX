"""Real files, changing evidence and authority, and the no-duplicate-effect boundary."""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any
from unittest.mock import patch

from copy_agent.engine import acknowledge, invalidate, revise, run
from copy_agent.files import Busy, Refusal, owner
from copy_agent.materials import SAMPLE, prepare
from copy_agent.verify import inspect, links

BASE = Path(__file__).resolve().parents[1]
Data = dict[str, Any]


class SimulatedStop(RuntimeError):
    pass


def interrupt(folder: Path, cut: str) -> None:
    """Fast checks use an unwinding stop. checks.copy_trials uses real process loss."""

    def hook(op: str, step: str) -> None:
        if f"{op}:{step}" == cut:
            raise SimulatedStop()

    try:
        run(folder, hook=hook)
    except SimulatedStop:
        return
    raise AssertionError(f"missed boundary {cut}")


def visible(folder: Path) -> dict[str, bytes]:
    return {
        p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()
    }


def ops(d: Data) -> list[str]:
    return [a["op"] for a in d["attempts"]]


class Controlled(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(prefix="copy-unit-")
        self.addCleanup(tmp.cleanup)
        self.temp = Path(tmp.name).resolve()
        self.assertEqual(self.temp.parent, Path(tempfile.gettempdir()).resolve())
        self.work = self.temp / "case"

    def test_all_locations_exact_four_operations(self) -> None:
        for loss, answer in [("collect", "采集"), ("merge", "合并"), ("pack", "装包")]:
            with self.subTest(loss=loss):
                root = prepare(self.temp / loss, loss=loss)
                initial = run(root, steps=0)
                self.assertEqual((initial["choice"], initial["budget"]["spent"]), ("collect", 0))
                d = run(root)
                self.assertEqual(
                    ops(d),
                    ["collect", "refill" if loss == "collect" else "merge", "build", "verify"],
                )
                self.assertEqual((d["status"], d["budget"]["spent"]), ("deliver", 4))
                self.assertEqual(d["goals"]["首次缺页位置"]["answer"], answer)
                self.assertEqual(visible(root / d["directory"]), SAMPLE)
                self.assertEqual(visible(root / "original"), SAMPLE)
                self.assertFalse((root / "traces").exists())
                self.assertEqual(d, run(root))

    def test_cannot_infer_by_peeking_at_cache_when_short_of_budget(self) -> None:
        for loss in ("collect", "merge", "pack"):
            root = prepare(self.temp / loss, loss=loss, budget=3)
            d = run(root)
            self.assertEqual((d["status"], d["minimum"], d["attempts"]), ("over_budget", 4, []))
            revise(root, 1, "copy")
            d = run(root)
            self.assertEqual(ops(d), ["refill", "build", "verify"])
            self.assertEqual(d["status"], "deliver")
            self.assertEqual(len(d["cases"]), 3)

    def test_waive_and_restore_after_destruction_loses_the_old_exit(self) -> None:
        p = prepare(self.work, budget=7)
        run(p, steps=1)
        revise(p, 1, "copy")
        d = run(p)
        self.assertEqual(ops(d), ["collect", "build", "verify"])
        self.assertEqual(d["status"], "deliver")
        revise(p, 2, "full")
        reopened = run(p)
        self.assertEqual(reopened["status"], "no_strategy")
        self.assertTrue(reopened["goals"]["新副本"]["met"])
        self.assertFalse(reopened["goals"]["首次缺页位置"]["met"])
        self.assertEqual(ops(d), ops(reopened))

    def test_expire_trace_before_and_after_consumption(self) -> None:
        p = prepare(self.work, budget=5)
        run(p, steps=1)
        self.assertEqual(invalidate(p, "collect")["changed"], ["000001"])
        self.assertEqual(invalidate(p, "collect")["changed"], [])
        d = run(p)
        self.assertEqual(ops(d), ["collect", "collect", "merge", "build", "verify"])
        self.assertTrue(d["delivered"])
        invalidate(p, "merge")
        d = run(p)
        self.assertFalse(d["delivered"])
        self.assertEqual((d["status"], d["budget"]["spent"]), ("no_strategy", 5))
        self.assertEqual(d["cases"], ["合并", "装包"])

    def test_wrong_version_read_is_charged_without_recording_a_fact(self) -> None:
        p = prepare(self.work)
        other = prepare(self.temp / "another")
        shutil.copyfile(other / "traces/collect.json", p / "traces/collect.json")
        d = run(p)
        self.assertEqual((d["status"], d["pending"]), ("reconcile", "000001"))
        d = run(p)
        self.assertEqual((d["status"], d["budget"]["spent"]), ("over_budget", 1))
        self.assertEqual(len(d["cases"]), 3)
        self.assertEqual(d["attempts"][0]["status"], "no_effect")
        self.assertFalse((p / "live").exists())

    def test_change_after_reservation_and_revision_race(self) -> None:
        p = prepare(self.work, task="review")
        interrupt(p, "apply:reserved")
        d = run(p, steps=0)
        self.assertEqual(d["budget"], {"limit": 6, "spent": 4, "reserved": 1, "available": 1})
        revise(p, 1, "diff")
        with self.assertRaises(Refusal):
            revise(p, 1, "apply")
        d = run(p)
        self.assertTrue(d["delivered"])
        self.assertEqual(d["attempts"][-1]["status"], "released")
        self.assertEqual((d["budget"]["spent"], d["budget"]["reserved"]), (4, 0))
        self.assertFalse((p / "live").exists())

    def test_withdraw_partial_support_while_application_is_reserved(self) -> None:
        p = prepare(self.work, task="review", budget=7)
        interrupt(p, "apply:reserved")
        invalidate(p, "verify")
        d = run(p)
        self.assertTrue(d["delivered"])
        self.assertEqual(
            ops(d), ["read", "draft", "count", "verify", "apply", "verify", "apply", "lookup"]
        )
        self.assertEqual(d["attempts"][4]["status"], "released")
        self.assertEqual((len(d["effects"]), d["budget"]["spent"]), (1, 7))

    def test_identical_history_means_identical_decision_without_query(self) -> None:
        p = prepare(self.work, task="review")
        run(p, steps=4)
        second = self.temp / "other"
        shutil.copytree(p, second)
        interrupt(p, "apply:sent")
        interrupt(second, "apply:effect")
        self.assertFalse((p / "live").exists())
        self.assertTrue((second / "live").exists())
        for root in (p, second):
            revise(root, 1, "diff")
            invalidate(root, "count")
        left, right = (run(folder, query=False) for folder in (p, second))
        self.assertEqual(left, right)
        self.assertEqual((left["status"], left["pending"]), ("reconcile", "000005"))
        self.assertEqual(run(p)["effects"][0]["effect"], "no_effect")
        self.assertEqual(run(second)["effects"][0]["effect"], "applied")

    def test_tight_credit_is_spent_on_look_up_even_when_both_proofs_expire(self) -> None:
        p = prepare(self.work, task="review")
        interrupt(p, "apply:effect")
        revise(p, 1, "diff")
        invalidate(p, "shared")
        d = run(p)
        self.assertEqual((d["status"], d["budget"]["available"]), ("over_budget", 0))
        self.assertEqual(ops(d)[-1], "lookup")
        self.assertEqual(d["minimum"], 2)
        self.assertTrue(d["goals"]["交差异"]["met"])
        self.assertFalse(d["goals"]["确认内容"]["met"])
        self.assertEqual(d["effects"][0]["applied_revision"], 1)
        self.assertEqual(visible(p / "live/pages"), SAMPLE)

    def test_stop_after_delivery_or_dispatch_never_reverses_a_committed_effect(self) -> None:
        p = prepare(self.work, task="review")
        interrupt(p, "apply:effect")
        revise(p, 1, "stop")
        d = run(p)
        self.assertEqual((d["status"], d["budget"]["spent"]), ("stopped", 6))
        self.assertEqual(d["effects"][0]["effect"], "applied")
        self.assertEqual(visible(p / "live/pages"), SAMPLE)

    def test_no_retries_when_a_known_attempt_has_lost_all_evidence(self) -> None:
        p = prepare(self.work, task="review", budget=10)
        interrupt(p, "apply:effect")
        (p / "live").rename(p / "missing")
        broken = run(p)
        self.assertEqual((broken["status"], broken["outstanding"]), ("reconcile", "000005"))
        self.assertEqual(broken, run(p))
        self.assertEqual(ops(broken).count("apply"), 1)
        self.assertEqual(broken["budget"]["spent"], 6)
        (p / "missing").rename(p / "live")
        d = run(p)
        self.assertEqual((d["status"], d["budget"]["spent"]), ("deliver", 6))
        self.assertEqual(len(d["effects"]), 1)

    def test_equal_page_count_does_not_validate_changed_content_or_a_bad_link(self) -> None:
        p = prepare(self.work, task="review", budget=9)
        probe = run(p, steps=4)
        self.assertTrue(probe["goals"]["确认内容"]["met"])
        page = p / probe["directory"] / "care/guide.md"
        page.write_text("[错了](../gone.md)", encoding="utf-8")
        with self.assertRaises(Refusal):
            links(visible(p / probe["directory"]))
        with self.assertRaises(Refusal):
            inspect(
                p / "original",
                p / probe["directory"],
                json.loads((p / "job.json").read_bytes())["data"],
            )
        changed = run(p, steps=0)
        self.assertEqual(changed["choice"], "draft")
        self.assertFalse(changed["goals"]["确认内容"]["met"])
        self.assertEqual(len(changed["stale"]), 3)
        final = run(p)
        self.assertEqual((final["status"], final["budget"]["spent"]), ("deliver", 9))
        self.assertNotEqual(probe["candidate"], final["candidate"])
        self.assertEqual(visible(p / "live/pages"), SAMPLE)
        self.assertIn("gone", page.read_text(encoding="utf-8"))

    def test_expired_support_can_be_reacquired_after_delivery(self) -> None:
        p = prepare(self.work, budget=5)
        before = run(p)
        invalidate(p, "verify")
        look = run(p, steps=0)
        self.assertEqual((look["choice"], look["delivered"]), ("verify", False))
        d = run(p)
        self.assertEqual((d["status"], d["budget"]["spent"]), ("deliver", 5))
        self.assertEqual(d["candidate"], before["candidate"])
        self.assertNotEqual(d["verification"], before["verification"])
        self.assertEqual(d["delivery_count"], 2)
        self.assertEqual(acknowledge(p, d["verification"]), d)
        self.assertEqual(run(p), d)

    def test_late_untrusted_reading_is_bound_to_the_expired_attempt(self) -> None:
        p = prepare(self.work, budget=5)
        interrupt(p, "verify:effect")
        invalidate(p, "verify")
        d = run(p)
        self.assertTrue(d["delivered"])
        self.assertEqual(ops(d).count("verify"), 2)
        self.assertEqual(d["verification"], "000005")
        self.assertEqual(d, acknowledge(p, "000004"))

    def test_modified_staging_area_cannot_be_promoted(self) -> None:
        p = prepare(self.work)
        interrupt(p, "build:ready")
        (p / "inbox/000003/pages/index.md").write_text("tampered", encoding="utf-8")
        d = run(p)
        self.assertEqual(d["status"], "reconcile")
        self.assertFalse((p / "results/000003").exists())
        self.assertTrue((p / "traces").exists())
        self.assertEqual(d, run(p))

    def test_changed_input_or_applied_version_retracts_delivery(self) -> None:
        p = prepare(self.work, task="review")
        self.assertTrue(run(p)["delivered"])
        extra = p / "original" / "added.md"
        extra.write_text("additional page", encoding="utf-8")
        d = run(p)
        self.assertEqual((d["status"], d["delivered"]), ("conflict", False))
        extra.unlink()
        self.assertTrue(run(p)["delivered"])
        (p / "live/pages/index.md").write_text("wrong", encoding="utf-8")
        d = run(p)
        self.assertEqual((d["status"], d["delivered"]), ("conflict", False))
        self.assertEqual(ops(d).count("apply"), 1)

    def test_substituted_receipt_fails_closed_even_after_a_success(self) -> None:
        p = prepare(self.work)
        d = run(p)
        self.assertEqual(d, acknowledge(p, "000001"))
        self.assertEqual(d, acknowledge(p, "000004"))
        shutil.copyfile(p / "results/000001/receipt.json", p / "results/000004/receipt.json")
        with self.assertRaises(Refusal):
            acknowledge(p, "000004")
        d = run(p)
        self.assertEqual((d["status"], d["delivered"]), ("conflict", False))

    def test_corrupt_or_missing_journal_does_not_start_a_fresh_task(self) -> None:
        p = prepare(self.work)
        run(p, steps=1)
        with sqlite3.connect(p / "journal.sqlite") as db:
            db.execute("DELETE FROM log WHERE seq=(SELECT MAX(seq) FROM log)")
        db.close()
        with self.assertRaises(Refusal):
            run(p)
        self.assertFalse((p / "results/000002").exists())
        (p / "journal.sqlite").rename(p / "gone.sqlite")
        with self.assertRaises(FileNotFoundError):
            run(p)
        self.assertFalse((p / "journal.sqlite").exists())

    def test_busy_executor_and_fresh_resume(self) -> None:
        p = prepare(self.work)
        with owner(p):
            with self.assertRaises(Busy):
                revise(p, 1, "stop")
            r = subprocess.run(
                [sys.executable, "-I", "-S", "-B", str(BASE), "copy", "run", str(p), "--json"],
                cwd=self.temp,
                capture_output=True,
                timeout=30,
            )
            self.assertEqual((r.returncode, json.loads(r.stdout)["status"]), (2, "busy"))
        self.assertEqual(run(p)["status"], "deliver")

    def test_hard_links_and_unsafe_input_never_get_written_through(self) -> None:
        p = prepare(self.work)
        outside = self.temp / "outside"
        outside.write_bytes(b"unchanged")
        source = p / "original/index.md"
        source.unlink()
        os.link(outside, source)
        d = run(p)
        self.assertEqual((d["status"], d["budget"]["spent"]), ("conflict", 0))
        self.assertEqual(outside.read_bytes(), b"unchanged")
        with self.assertRaises(Refusal):
            prepare(p)
        with self.assertRaises(Refusal):
            prepare(p / "original" / "nested", source=p / "original")
        with self.assertRaises(Refusal):
            prepare(self.temp / "bad", missing="../../outside")
        self.assertFalse((self.temp / "bad").exists())

    def test_reparse_or_symbolic_output_parent_is_rejected(self) -> None:
        p = prepare(self.work)
        outside = self.temp / "external"
        outside.mkdir()
        (p / "results").rmdir()
        path = p / "results"
        if sys.platform == "win32":
            cmd = "New-Item -ItemType Junction -Path $env:TEST_LINK -Target $env:TEST_TARGET -ErrorAction Stop | Out-Null"
            subprocess.run(
                ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", cmd],
                env={**os.environ, "TEST_LINK": str(path), "TEST_TARGET": str(outside)},
                check=True,
                capture_output=True,
                timeout=30,
            )
        else:
            path.symlink_to(outside, target_is_directory=True)
        try:
            d = run(p)
            self.assertIn(d["status"], ("conflict", "reconcile"))
            self.assertEqual(list(outside.iterdir()), [])
        finally:
            self.assertEqual(path.resolve(), outside.resolve())
            if sys.platform == "win32":
                path.rmdir()
            else:
                path.unlink()

    def test_malformed_or_escaping_links_are_rejected_without_reads_outside(self) -> None:
        for link in [
            "../../file.md",
            "https://server.invalid/p.md",
            "C:/p.md",
            "/document.md",
            "missing.md",
        ]:
            with self.subTest(link=link), self.assertRaises(Refusal):
                links({"one.md": f"[go]({link})".encode()})

    def test_existing_documents_are_repaired_without_changing_either_input(self) -> None:
        source, old = self.temp / "source", self.temp / "old"
        source.mkdir()
        old.mkdir()
        manual = {
            "home.md": b"[read](guide.md)\n",
            "guide.md": "须保留结尾两个空格  \n".encode(),
            "shared.md": b"same\r\n",
        }
        damaged = {
            "home.md": b"[wrong](lost.md)\n",
            "shared.md": b"same\r\n",
            "outdated.md": b"old",
        }
        for folder, files in ((source, manual), (old, damaged)):
            for name, body in files.items():
                (folder / name).write_bytes(body)
        p = prepare(self.work, task="review", source=source, baseline_dir=old)
        result = run(p)
        self.assertTrue(result["delivered"])
        self.assertEqual(
            result["edits"],
            {"add": ["guide.md"], "replace": ["home.md"], "remove": ["outdated.md"]},
        )
        self.assertEqual(result["edits"], result["report"]["edits"])
        self.assertEqual(visible(p / "live/pages"), manual)
        self.assertEqual(visible(source), manual)
        self.assertEqual(visible(old), damaged)
        self.assertEqual(visible(p / "baseline"), damaged)

    def test_stale_action_contract_stops_before_dispatch(self) -> None:
        p = prepare(self.work)
        with patch("copy_agent.planning.definition", return_value={"bogus": True}):
            changed = run(p)
        self.assertEqual((changed["status"], changed["attempts"]), ("conflict", []))
        self.assertEqual(run(p)["status"], "deliver")

    def test_actual_process_kill_during_transactions(self) -> None:
        # Pause the child inside SQLite write transactions. Kill it from
        # outside, so no exception handler, graceful shutdown or cleanup runs.
        code = """
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from copy_agent.engine import run
def hold(op, phase):
    if op + ':' + phase == sys.argv[3]:
        print('in-transaction', flush=True)
        sys.stdin.buffer.read(1)
run(Path(sys.argv[2]), hook=hold)
"""
        for label, expected, spent, held in [
            ("build:commit-reserve", "act", 2, 0),
            ("build:commit-send", "reserved", 2, 1),
            ("build:commit-receipt", "reconcile", 3, 0),
            ("deliver:commit", "ready", 4, 0),
        ]:
            with self.subTest(site=label):
                p = prepare(self.temp / label.replace(":", "-"))
                with subprocess.Popen(
                    [sys.executable, "-I", "-S", "-B", "-c", code, str(BASE), str(p), label],
                    cwd=self.temp,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                ) as child:
                    try:
                        stream = child.stdout
                        assert stream is not None
                        with ThreadPoolExecutor(max_workers=1) as pool:
                            pending = pool.submit(stream.readline)
                            try:
                                self.assertEqual(
                                    pending.result(timeout=35).strip(), b"in-transaction"
                                )
                            finally:
                                if child.poll() is None:
                                    child.kill()
                    finally:
                        if child.poll() is None:
                            child.kill()
                        child.wait(timeout=15)
                self.assertNotEqual(child.returncode, 0)
                d = run(p, steps=0)
                self.assertEqual(
                    (d["status"], d["budget"]["spent"], d["budget"]["reserved"]),
                    (expected, spent, held),
                )
                final = run(p)
                self.assertEqual((final["status"], final["budget"]["spent"]), ("deliver", 4))
                self.assertEqual(ops(final), ["collect", "merge", "build", "verify"])
                self.assertEqual(final["delivery_count"], 1)

    def test_return_to_apply_after_rejection_needs_new_authority_and_budget(self) -> None:
        p = prepare(self.work, task="review", budget=8)
        interrupt(p, "apply:accepted")
        revise(p, 1, "diff")
        d = run(p)
        self.assertFalse((p / "live").exists())
        self.assertEqual(d["effects"][0]["effect"], "no_effect")
        revise(p, 2, "apply")
        d = run(p)
        self.assertEqual([e["effect"] for e in d["effects"]], ["no_effect", "applied"])
        self.assertEqual(d["effects"][1]["applied_revision"], 3)
        self.assertEqual(d["budget"]["spent"], 8)
        sends = [a for a in d["attempts"] if a["op"] == "apply"]
        self.assertEqual(sends[0]["intent"], sends[1]["intent"])
        self.assertNotEqual(sends[0]["id"], sends[1]["id"])
        self.assertTrue(d["delivered"])

    def test_no_query_prevents_new_application_as_well(self) -> None:
        p = prepare(self.work, task="review")
        paused = run(p, query=False)
        self.assertEqual((paused["status"], paused["budget"]["spent"]), ("blocked", 4))
        self.assertNotIn("apply", ops(paused))
        self.assertFalse((p / "live").exists())
        self.assertTrue(run(p)["delivered"])

    def test_uncommitted_dispatch_loses_authority_on_revision(self) -> None:
        p = prepare(self.work, task="review")
        interrupt(p, "apply:commit-send")
        self.assertEqual([f.name for f in (p / "inbox/000005").iterdir()], ["ticket.json"])
        updated = revise(p, 1, "diff")
        self.assertEqual((updated["budget"]["reserved"], updated["budget"]["spent"]), (0, 4))
        self.assertEqual(updated["attempts"][-1]["status"], "released")
        self.assertEqual(run(p)["status"], "deliver")
        self.assertFalse(any((p / "inbox").iterdir()))
        self.assertTrue((p / "void/000005/ticket.json").exists())
        self.assertFalse((p / "live").exists())

    def test_half_a_page_is_not_a_candidate(self) -> None:
        p = prepare(self.work, budget=5)
        interrupt(p, "build:writing")
        partial = visible(p / "inbox/000003/pages")
        self.assertEqual(len(partial), 1)
        name = next(iter(partial))
        self.assertEqual(partial[name], SAMPLE[name][: len(SAMPLE[name]) // 2])
        self.assertFalse((p / "results/000003").exists())
        self.assertEqual(run(p, steps=0)["status"], "reconcile")
        d = run(p)
        self.assertEqual((d["status"], d["budget"]["spent"]), ("deliver", 5))
        self.assertEqual(visible(p / d["directory"]), SAMPLE)
        self.assertEqual(visible(p / "void/000003/pages"), partial)
        self.assertNotEqual(d["candidate"], "000003")

    def test_invalidation_is_selective_when_one_read_was_already_conclusive(self) -> None:
        for loss in ("collect", "merge", "pack"):
            with self.subTest(loss=loss):
                p = prepare(self.temp / loss, loss=loss)
                interrupt(p, "build:effect")
                invalidate(p, "collect")
                d = run(p)
                if loss == "pack":
                    self.assertTrue(d["delivered"])
                    self.assertEqual(d["goals"]["首次缺页位置"]["answer"], "装包")
                else:
                    self.assertEqual((d["status"], d["budget"]["spent"]), ("no_strategy", 3))
                    self.assertFalse(d["delivered"])
                    revise(p, 1, "copy")
                    d = run(p)
                    self.assertTrue(d["delivered"])
                    self.assertEqual(list(d["goals"]), ["新副本"])
                self.assertEqual(d["budget"]["spent"], 4)
                self.assertEqual(ops(d).count("build"), 1)
                self.assertEqual(visible(p / d["directory"]), SAMPLE)

    def test_job_with_excessive_link_inventory_is_rejected_before_creation(self) -> None:
        src = self.temp / "docs"
        src.mkdir()
        (src / "x.md").write_bytes(b"[x](x.md)" * 22000)
        old = self.temp / "empty"
        old.mkdir()
        with self.assertRaises(Refusal):
            prepare(self.work, task="review", source=src, baseline_dir=old)
        self.assertFalse(self.work.exists())
