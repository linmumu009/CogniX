"""Local target. Atomic directory installation couples an effect to its receipt.

Before host dispatch the target allocates a private slot. A slot can move once,
either to a committed location or to a fenced, never-to-be-installed location.
Absence of all locations is *not* authoritative evidence of non-execution.
"""

from __future__ import annotations

import os
import re
from collections.abc import Callable
from pathlib import Path

from .files import (
    MAX_PAGE,
    Data,
    Tree,
    check_node,
    contained,
    digest,
    identity,
    index,
    install,
    make_pages,
    pages,
    put_record,
    read,
    record,
    require,
    stamp,
    write_new,
)
from .materials import MAX_DIFF, changes, repair
from .verify import inspect

Hook = Callable[[str, str], None]


def ticket_of(attempt: Data) -> Data:
    return {k: v for k, v in attempt.items() if k not in ("status", "result")}


class Target:
    def __init__(self, root: Path, job: Data) -> None:
        self.root = root
        self.job = job

    def tree(self, name: str) -> Tree:
        return pages(contained(self.root, self.root / name))

    def location(self, key: str, bucket: str = "results") -> Path:
        require(re.fullmatch(r"\d{6}", key) and bucket in {"results", "inbox", "void"}, "无效的尝试编号")
        return contained(self.root, self.root / bucket / key)

    def committed(self, ticket: Data) -> Path:
        if ticket["op"] == "apply":
            return contained(self.root, self.root / "live")
        return self.location(ticket["id"])

    def allocate(self, ticket: Data) -> None:
        key = ticket["id"]
        slot = self.location(key, "inbox")
        require(
            not self.committed(ticket).exists() and not self.location(key, "void").exists(),
            "已有终局，不可重复派发",
        )
        if not slot.exists():
            slot.mkdir()
        check_node(slot, folder=True)
        if not list(slot.iterdir()):
            put_record(self.root, slot / "ticket.json", ticket)
        require(
            record(self.root, slot / "ticket.json") == ticket
            and {p.name for p in slot.iterdir()} == {"ticket.json"},
            "预留位置已被使用",
        )

    def retire_unused(self, ticket: Data) -> None:
        """A crash before dispatch may leave an empty or ticket-only slot."""
        slot = self.location(ticket["id"], "inbox")
        if not slot.exists():
            return
        check_node(slot, folder=True)
        contents = {item.name for item in slot.iterdir()}
        require(
            not contents
            or (contents == {"ticket.json"} and record(self.root, slot / "ticket.json") == ticket),
            "未派发的预留位置有异常内容",
        )
        install(self.root, slot, self.location(ticket["id"], "void"))

    def locate(self, ticket: Data) -> tuple[str, Path]:
        choices = {
            "pending": self.location(ticket["id"], "inbox"),
            "committed": self.committed(ticket),
            "void": self.location(ticket["id"], "void"),
        }
        seen = [name for name, p in choices.items() if p.exists()]
        require(len(seen) == 1, "目标端记录缺失或互相冲突，无法确认效果")
        where = seen[0]
        slot = choices[where]
        check_node(slot, folder=True)
        require(record(self.root, slot / "ticket.json") == ticket, "目标端的尝试、对象或版本不符")
        return where, slot

    def receipt(self, ticket: Data, slot: Path) -> Data:
        required = {"accepted.json", "receipt.json", "ticket.json"}
        if ticket["op"] in ("build", "draft", "apply"):
            required.add("pages")
        if ticket["op"] in ("build", "draft"):
            required.add("change.diff")
        if ticket["op"] == "refill":
            required.add("recovered.md")
        require({p.name for p in slot.iterdir()} == required, "受理位置包含异常内容或缺失回执")
        require(record(self.root, slot / "accepted.json") == {"ticket": stamp(ticket)}, "受理记录与尝试不符")
        outcome = record(self.root, slot / "receipt.json")
        require(outcome["ticket"] == stamp(ticket) and outcome["status"] == "confirmed", "回执归属不符")
        return outcome

    def confirm_record(self, attempt: Data) -> None:
        ticket = ticket_of(attempt)
        where, slot = self.locate(ticket)
        require(
            where == "committed" and self.receipt(ticket, slot) == attempt["result"], "目标回执和本地记录不一致"
        )

    def close(self, ticket: Data) -> Data:
        where, slot = self.locate(ticket)
        if where == "pending":
            # The single local owner has ruled out a concurrent installer.
            # Move the entire uncommitted slot out of reach of future installs.
            install(self.root, slot, self.location(ticket["id"], "void"))
        else:
            require(where == "void", "不能撤销已经生效的写入")
        return {"status": "no_effect", "ticket": stamp(ticket)}

    def check_inputs(self) -> None:
        for field, folder in (("source", "original"), ("baseline", "baseline")):
            require(identity(self.tree(folder)) == self.job[field], f"{folder} 的范围或内容已变化，需新委托")

    def draft_valid(self, key: str, result: Data) -> bool:
        slot = self.location(key)
        if not slot.is_dir():
            return False
        try:
            actual = pages(slot / "pages")
            diff = read(slot / "change.diff", MAX_DIFF)
            return bool(identity(actual) == result["tree"] and digest(diff) == result["diff"])
        except FileNotFoundError:
            return False

    def check_live(self, ticket: Data) -> None:
        where, slot = self.locate(ticket)
        require(where == "committed", "缺失已登记的生效版本")
        proof = self.receipt(ticket, slot)
        require(
            proof["tree"] == ticket["tree"] == identity(pages(slot / "pages")),
            "生效版本发生变化，保留原记录，禁止重发",
        )

    def _lookup(self, ticket: Data, original: Data) -> Data:
        require(original["op"] == "apply" and original["id"] == ticket["ref"], "查单目标不符")
        where, slot = self.locate(original)
        if where == "committed":
            proof = self.receipt(original, slot)
            require(proof["tree"] == original["tree"], "收到的版本与申请不符")
            return {
                "label": "已执行",
                "effect": "applied",
                "original": stamp(original),
                "applied_revision": original["revision"],
                "tree": proof["tree"],
            }
        self.close(original)
        return {"label": "未执行", "effect": "no_effect", "original": stamp(original)}

    def _produce(self, ticket: Data, slot: Path, original: Data | None, hook: Hook) -> Data:
        op = ticket["op"]
        job = self.job

        def partial() -> None:
            hook(op, "writing")

        if op == "lookup":
            require(original is not None, "缺失原提交")
            assert original is not None
            lookup = self._lookup(ticket, original)
            partial()
            return lookup
        self.check_inputs()
        if op in ("collect", "merge"):
            trace = record(self.root, self.root / "traces" / (op + ".json"))
            require(
                trace["job"] == job["id"]
                and trace["stage"] == op
                and stamp(trace) == job["traces"][op],
                "清单版本、来源或内容不符",
            )
            partial()
            return {"label": "仍在" if job["missing"] in trace["paths"] else "已丢", "trace": trace}
        if op == "refill":
            page = self.tree("original")[job["missing"]]
            write_new(slot / "recovered.md", page, partial)
            return {"label": "成功", "page": digest(page)}
        if op == "read":
            manifest = index(self.tree("original"))
            partial()
            return {"label": "已读", "paths": manifest}
        if op in ("build", "draft"):
            if op == "build":
                source = self.tree("cache")
                require(identity(source) == job["cache"], "采集缓存已变化")
                if ticket["refill"]:
                    page = read(self.location(ticket["refill"]) / "recovered.md", MAX_PAGE)
                    require(digest(page) == job["index"][job["missing"]], "补取的内容不符")
                    source[job["missing"]] = page
            else:
                source = self.tree("original")
            # The first page can be interrupted mid-write in the private inbox.
            before = self.tree("baseline")
            source, edits = repair(before, source)
            make_pages(slot / "pages", source, partial)
            patch = changes(before, source)
            write_new(slot / "change.diff", patch)
            return {
                "label": "成功" if op == "build" else "已生成",
                "tree": identity(source),
                "diff": digest(patch),
                "edits": edits,
            }
        candidate = self.location(ticket["draft"]) / "pages"
        if op == "count":
            actual = pages(candidate)
            require(len(actual) == len(job["index"]), "实际页数不符")
            partial()
            return {"label": "页数相符", "count": len(actual)}
        if op == "verify":
            report = inspect(self.root / "original", candidate, job)
            # Independently classify actual byte changes by the two reopened inventories.
            old = index(self.tree("baseline"))
            now = report["paths"]
            observed = {
                "add": sorted(now.keys() - old.keys()),
                "remove": sorted(old.keys() - now.keys()),
                "replace": sorted(p for p in old.keys() & now.keys() if old[p] != now[p]),
            }
            draft = record(self.root, self.location(ticket["draft"]) / "receipt.json")
            require(observed == draft["edits"], "实际差异与候选记录不符")
            report["edits"] = observed
            partial()
            return {"label": "通过" if job["task"] == "packing" else "符合", "report": report}
        require(op == "apply" and original is None, "未知操作")
        ready = pages(candidate)
        require(identity(ready) == ticket["tree"] == job["source"], "提交前候选已改变")
        make_pages(slot / "pages", ready, partial)
        return {"label": "已安装", "tree": identity(ready)}

    def _retire(self) -> None:
        # The two readings from the old run cease to be capabilities. They
        # remain as a private audit archive, never as a new search option.
        old, archive = self.root / "traces", self.root / "retired"
        if os.path.lexists(old):
            check_node(old, folder=True)
            require({p.name for p in old.iterdir()} == {"collect.json", "merge.json"}, "清单目录异常")
            for p in old.iterdir():
                check_node(p, folder=False)
            install(self.root, old, archive)
        check_node(archive, folder=True)

    def perform(
        self,
        ticket: Data,
        hook: Hook,
        *,
        original: Data | None = None,
        recovering: bool = False,
        current: bool = True,
    ) -> Data:
        """Resume a paid lookup or collect the original receipt, never reissue a write."""
        op = ticket["op"]
        where, slot = self.locate(ticket)
        if where == "void":
            return self.close(ticket)
        if where == "pending":
            sealed = slot / "receipt.json"
            if recovering and op != "lookup" and (not current or not sealed.exists()):
                return self.close(ticket)
            if not sealed.exists():
                accepted = slot / "accepted.json"
                if not accepted.exists():
                    put_record(self.root, accepted, {"ticket": stamp(ticket)})
                require(record(self.root, accepted) == {"ticket": stamp(ticket)}, "受理凭证不一致")
                hook(op, "accepted")
                details = self._produce(ticket, slot, original, hook)
                put_record(
                    self.root, sealed, {"ticket": stamp(ticket), "status": "confirmed", **details}
                )
                hook(op, "ready")
            proof = self.receipt(ticket, slot)
            if op != "lookup":
                self.check_inputs()
            if op in ("draft", "build", "apply"):
                require(identity(pages(slot / "pages")) == proof["tree"], "暂存页面被替换")
                if op != "apply":
                    require(
                        digest(read(slot / "change.diff", MAX_DIFF)) == proof["diff"], "暂存差异被替换"
                    )
                else:
                    require(
                        identity(pages(self.location(ticket["draft"]) / "pages")) == ticket["tree"],
                        "提交前候选已改变",
                    )
            if op == "refill":
                require(digest(read(slot / "recovered.md")) == proof["page"], "暂存的原件不符")
            dest = self.committed(ticket)
            install(self.root, slot, dest)
            hook(op, "effect")
            slot = dest
        proof = self.receipt(ticket, slot)
        if op == "build":
            self._retire()
            hook(op, "retired")
        return proof
