"""One fixed online book. Every other command is local only."""
from argparse import ArgumentParser
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from checks.engineering.ledger import check, text_hash
from discovery.record import digest, load, save
from engineering.bridge import Book, connection, safe
from integrated_agent.runtime import compiler
from model_agent.loop import Agent
from model_agent.protocol import request
from .tasks import CASES, setup

HERE = Path(__file__).resolve().parent
HOME = HERE.parents[1]
LIVE = HOME / "runs/twelve"
SEAL = HERE / "seal.json"
RECORDS = HERE / "records.json"
TURNS = 3
CAP = 12


def protocol():
    files = [HERE / "PROTOCOL.md", HOME / "tests/test_model_agent.py",
             HOME / "engineering/bridge.py", HOME / "engineering/desktop.cjs",
             HOME / "checks/engineering_v8.py", HOME / "checks/engineering_v8.js",
             HOME / "checks/green_review/engines.py", HOME / "checks/eleven/seal.json"]
    for folder in (HOME / "model_agent", HOME / "deliberation", HERE):
        files.extend(folder.glob("*.py"))
    return dict(turns=TURNS, cap=CAP, route=["aliyun", "qwen4-max", "openai-responses"],
                cases=[(name, setup(name)[0].binding()) for name in CASES],
                files={p.relative_to(HOME).as_posix(): text_hash(p) for p in files})


def seal():
    check(not LIVE.exists() and not RECORDS.exists(), "study already started")
    compiler()
    check(len(CASES) * TURNS == CAP, "wrong allocation")
    for name in CASES:
        contract, allowed, lookup = setup(name)
        check(safe(request(contract, TURNS, contract.budget, "", [], [])), "unsafe question")
        for r in contract.task.public:
            x = r["input"]
            check(allowed(x["s"]) and all(lookup(k, x) == (v, r["output"])
                  for k, v in contract.sources.items()), "invalid calibration")
    save(SEAL, protocol())
    print("sealed", digest(load(SEAL)))


def locked():
    signature = digest(load(SEAL))
    check(digest(protocol()) == signature, "changed pilot")
    return signature


def trial(name, ask):
    calls = []

    def decide(q):
        i = len(calls)
        check(i < TURNS and safe(q), "invalid proposal request")
        call = ask(name, i, q)
        check(call["request"] == digest(q) and safe(call), "mismatched or unsafe call")
        calls.append(call)
        return call["reply"]

    with TemporaryDirectory() as tmp:
        out = Path(tmp) / name
        result = Agent(*setup(name), out).run(decide, TURNS)
        events = [json.loads(s) for s in (out / "steps.jsonl").read_text("utf8").splitlines()]
        check(result == load(out / "result.json"), "write mismatch")
        if result["submitted"]:
            from engineering.workspace import revision
            from deliberation.work import ENTRY
            files = {ENTRY: (out / "src-copy" / ENTRY).read_text("utf8")}
            check(revision(files) == result["delivery"]["version"], "wrong file")
    return dict(name=name, calls=calls, events=events, result=result)


def service_error(row):
    error = row["calls"][-1]["reply"].get("error")
    return error and error not in ("format", "parallel", "length", "incomplete")


def collect():
    signature = locked()
    check(not RECORDS.exists(), "pilot closed")
    scope = dict(connection=connection(), call_cap=CAP, token_stop=200000, protocol=signature)
    book = Book(LIVE, scope, CAP)
    rows = []

    def ask(name, index, q):
        paid = book.ask(name, 0, index, q)
        return dict(request=paid["debit"]["request"], reply=paid["reply"])

    for name in CASES:
        row = trial(name, ask)
        rows.append(row)
        print(name, row["result"]["reason"], "requests", book.count, flush=True)
        if service_error(row):
            break
    check(book.count == sum(len(row["calls"]) for row in rows) <= CAP, "extra debit")
    record = dict(seal=signature, rows=rows)
    check(safe(record), "unsafe record")
    save(RECORDS, record)
    print("closed", book.count, "tokens", book.tokens, digest(record))


def replay():
    record = load(RECORDS)
    check(record["seal"] == locked() and safe(record), "invalid record")
    rows = record["rows"]
    check([r["name"] for r in rows] == list(CASES[:len(rows)]) and rows, "invalid schedule")
    check(not any(service_error(r) for r in rows[:-1])
          and (len(rows) == len(CASES) or service_error(rows[-1])), "incomplete pilot")
    for row in rows:
        again = trial(row["name"], lambda name, i, q: row["calls"][i])
        check(digest(row) == digest(again), "different outcome for " + row["name"])
        print(row["name"], row["result"]["reason"], row["result"]["lookups"], "reads")
    print("verified", sum(len(r["calls"]) for r in rows), "calls", digest(record))
    return record


def main():
    p = ArgumentParser(description=__doc__)
    p.add_argument("action", choices=["seal", "collect", "replay", "score", "verify"])
    p.add_argument("--cognix", action="store_true")
    p.add_argument("--max-calls", type=int)
    a = p.parse_args()
    if a.action == "collect":
        if not a.cognix or a.max_calls != CAP:
            p.error("collection requires --cognix --max-calls 12")
        collect()
        return
    if a.cognix or a.max_calls is not None:
        p.error("offline action")
    if a.action == "seal":
        seal()
        return
    record = replay()
    if a.action != "replay":
        from .score import score
        score(record, create=a.action == "score")


if __name__ == "__main__":
    main()
