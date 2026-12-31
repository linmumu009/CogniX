"""Shared work surface. A write is never a delivery until the exact revision passes."""
from __future__ import annotations
from collections import Counter
from comparison.wire import encode
from discovery.record import digest
from engineering.workspace import patch, revision, TOOL_LIMIT
from .navigation import Index
from .review import Review
from .storage import Conflict
from .tool import GUIDE


class Workspace:
    def __init__(
        self, copy, ticket, runtime, *, opening=False, cut="", default="visible", parallel=True
    ):
        self.copy = copy
        self.ticket = ticket
        self.stage = ticket.update
        self.reviewer = Review(ticket, copy.baseline, runtime, parallel)
        self.default = default
        self.binding = ticket.binding()
        self.index = Index(copy.current, ticket.text)
        self.cut = cut
        self.inline = opening
        self.ready = False
        self.state = "initial"
        self.log = []
        self.pending_review = None
        self.latest = []
        self.last_error = ""
        counts = Counter(n.split("/")[0] if "/" in n else "." for n in copy.current)
        totals = ", ".join(f"{n} ({k})" for n, k in counts.items())
        prompt = (
            GUIDE
            + f"\n{len(copy.current)} JS files. Directories: {totals}. Up to {TOOL_LIMIT} operations.\n"
        )
        prompt += ticket.describe()
        if self.stage:
            prompt += "\nNew request revision. Work continues on the actual prior copy. Prior submissions do not count for this revision."
        self.task = prompt
        self.prompt = prompt + ("\nStarting source\n" + self.index.view() if opening else "")
        self.initial = revision(copy.current)

    def _view(self, plan, op):
        query = plan.get("query", "")
        start = plan.get("start")
        ids = plan.get("files", [])
        if not isinstance(query, str) or len(query) > 128 or "\n" in query:
            raise ValueError("use_literal_query")
        if "start" in plan and (type(start) != int or start < 1):
            raise ValueError("start_must_be_positive")
        if (
            not isinstance(ids, list)
            or len(ids) > 4
            or any(type(i) != int or not 1 <= i <= len(self.copy.names) for i in ids)
            or len(set(ids)) != len(ids)
        ):
            raise ValueError("expected_up_to_four_file_numbers")
        if op == "search":
            return dict(status="search", matches=self.index.search(query, start or 1))
        return dict(status="read", source=self.index.view(ids, start, query))

    def _use(self, plan, op):
        if self.ready:
            raise ValueError("already_submitted")
        if self.state == "unknown" and op != "status":
            raise ValueError("call_status_first")
        if self.state in ("absent", "partial") and op != "retry":
            raise ValueError("retry_exact_intent")
        if self.state == "written" and op != "verify":
            raise ValueError("verify_written_copy")
        if op in ("read", "search"):
            return self._view(plan, op)
        review = plan.get("review", "visible")
        if review not in ("visible", "fixed", "contrast"):
            raise ValueError("unknown_review")
        if self.default in ("contrast", "fixed"):
            review = self.default
        if self.default == "off":
            review = "visible"
        if op == "status":
            if self.state != "unknown":
                raise ValueError("no_uncertain_write")
            self.state = self.copy.status(self.binding)
            return dict(status=self.state, next="verify" if self.state == "written" else "retry")
        if op == "retry":
            if self.state not in ("absent", "partial"):
                raise ValueError("no_missing_write")
            self.copy.retry(self.binding)
        elif op == "apply":
            files = patch(self.copy.current, plan.get("edits"))
            self.latest = [
                j for j, (n, s) in enumerate(files.items(), 1) if s != self.copy.current[n]
            ]
            self.pending_review = review
            self.state = self.copy.begin(files, self.binding, self.cut)
            self.cut = ""
            if self.state == "unknown":
                return dict(
                    status="unknown",
                    next="status",
                    note="Writer terminated. Check the receipt before proceeding.",
                )
        elif op != "verify":
            raise ValueError("unknown_operation")
        mode = self.pending_review or review
        self.pending_review = None
        self.index = Index(self.copy.current, self.ticket.text)
        self.copy.finish()
        result = self.reviewer.inspect(self.copy.current, mode)
        if self.binding != self.ticket.binding() or self.copy.finish() != revision(
            self.copy.current
        ):
            raise Conflict("stale evidence")
        self.state = result["status"]
        self.ready = self.state == "submitted"
        return result

    def use(self, plan):
        if len(self.log) >= TOOL_LIMIT:
            raise ValueError("tool_cap")
        op = plan.get("op") if isinstance(plan, dict) else None
        try:
            if not isinstance(op, str):
                raise ValueError("operation_needed")
            allowed = {
                "read": {"files", "start", "query"},
                "search": {"start", "query"},
                "apply": {"edits", "review"},
                "verify": {"review"},
            }
            if set(plan) - {"op"} - allowed.get(op, set()):
                raise ValueError("omit_unused_arguments")
            result = self._use(plan, op)
        except (ValueError, UnicodeError) as ex:
            result = {"status": "rejected", "note": str(ex)[:120]}
        if len(encode(result).encode()) > 8500:
            if result["status"] not in ("search", "read"):
                raise ValueError("receipt too long")
            key = "source" if "source" in result else "matches"
            result[key] = result[key][:1600].rsplit("\n", 1)[0] + "\n[request a narrower page]"
        self.log.append(
            dict(
                plan=plan,
                status=result["status"],
                state=self.state,
                response=digest(result),
                version=revision(self.copy.current),
            )
        )
        return result
