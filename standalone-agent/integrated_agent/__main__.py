"""Operate on a declared JS tree in a fresh directory, with explicit proposal access."""
from __future__ import annotations
from argparse import ArgumentParser
from pathlib import Path
from discovery.record import save, digest
from decision_agent.model import parse_json
from engineering.bridge import Book, connection
from engineering.workspace import revision
from .controller import Session
from .runtime import Runtime
from .storage import Copy
from .ticket import Ticket, Surface
from .writer import location, fingerprint


class Scripted:
    def __init__(self, plans):
        self.plans = plans

    def ask(self, key, stage, index, q):
        sequence = self.plans[stage]
        reply = {"plan": sequence[index]} if index < len(sequence) else {"end": "stop"}
        return {"work": digest(q["input"]), "reply": reply}


def load_job(path):
    manifest = parse_json(path.read_text("utf8"))
    root = path.resolve().parent
    files = {}
    for name in sorted(manifest["files"]):
        p = location(root, name)
        fingerprint(p)
        if p.stat().st_size > 42000 or len(files) >= 500 or name in files:
            raise ValueError("unsupported scope")
        files[name] = p.read_bytes().decode()
    tickets = []
    for i, data in enumerate(manifest["requests"]):
        ticket = Ticket(
            data["text"], Surface(**data["surface"]), data["examples"], data["legacy"], i
        )
        if not ticket.surface.entries or not set(ticket.surface.entries) <= set(files):
            raise ValueError("missing public entry")
        ticket.job()
        tickets.append(ticket)
    if not 1 <= len(tickets) <= 8:
        raise ValueError("unsupported request count")
    return files, tickets


def main():
    p = ArgumentParser(
        description="Operate on an isolated copy. Review the JS inputs and contract first."
    )
    p.add_argument("manifest", type=Path)
    p.add_argument("--out", required=True, type=Path, help="new directory for copy and receipts")
    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument("--script", type=Path, help="offline proposal sequences, one per request")
    mode.add_argument(
        "--cognix",
        action="store_true",
        help="send the ticket, source excerpts and tool history via the saved desktop model",
    )
    p.add_argument("--max-calls", type=int)
    a = p.parse_args()
    files, tickets = load_job(a.manifest)
    if a.cognix and (not a.max_calls or not 1 <= a.max_calls <= 6 * len(tickets)):
        p.error("specify --max-calls between 1 and six times the request count")
    a.out.mkdir(parents=True, exist_ok=False)
    copy = Copy(a.out, files)
    if a.cognix:
        contract = dict(
            connection=connection(),
            call_cap=a.max_calls,
            token_stop=6_100_000,
            base=revision(files),
            tickets=[t.binding() for t in tickets],
        )
        save(a.out / "scope.json", contract)
        book = Book(a.out, contract, a.max_calls)
    else:
        book = Scripted(parse_json(a.script.read_text("utf8")))
    rt = Runtime()
    ok = False
    for i, ticket in enumerate(tickets):
        limit = min(6, a.max_calls - book.count) if a.cognix else 6
        session = Session(copy, ticket, rt, book, "work", limit)
        result = session.play()
        save(a.out / f"stage-{i}.json", result)
        print(
            "request",
            i + 1,
            result["error"] or "public contract passed",
            len(result["calls"]),
            "proposals",
        )
        ok = result["ready"] and not result["error"]
        if copy.pending:
            break
    save(a.out / "writes.json", copy.log)
    print("copy", copy.root)
    if not ok:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
