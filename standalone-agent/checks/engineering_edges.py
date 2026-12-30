"""Exploratory caller-boundary checks. Never promote or demote a formal result."""

from __future__ import annotations

import argparse
from collections import Counter
from pathlib import Path
from typing import Callable

from decision_agent.model import parse_json
from discovery.record import digest
from engineering.runner import Data, run_tests, failures
from engineering.workspace import revision
from checks.engineering.audit import records
from checks.engineering.design import RECEIPTS, SUMMARY, scopes
from checks.engineering.ledger import locked, write_json, text_hash, check
from checks.engineering.origins import snapshot
from checks.engineering.witness import witness
from checks.engineering_review.source import sources
from checks.engineering_review.review import RESULT, outputs
from checks.engineering_review.compatibility import prepare

DEST = RESULT.parent / "edges.json"
FILES = dict[str, str]
Run = Callable[[FILES, FILES], FILES]
TURN = "conversation-turn.js"
SYNC = "conversation-sync.js"


def queue() -> FILES:
    # Same fixture as the legacy nativeDelivery test. A head is delivered.
    # Only the host should have authority over the remaining tail.
    pre = (
        sources()["turn_setup"]
        + """
    const Turn=load('conversation-turn.js');
    const {chat,current,reply}=fixture();
    const item={id:'later',text:'Still queued'},tail=[item];
    reply.queuedFollowup={id:'input'};
    reply.queuedTail=tail;
    const e={type:'nativeDelivery',runId:'run',mode:'follow_up',originalReplyId:'a',inputId:'input',
      questionId:'q2',replyId:'a2',text:'Next prompt',previousResult:{type:'done'}};
    const got=Turn.apply(chat,current,e,1234);
    """
    )
    return {
        "head": pre + "return got?.previous===reply&&!reply.queuedFollowup;",
        "tail_value": pre + "return same(reply.queuedTail,[{id:'later',text:'Still queued'}]);",
        "tail_item": pre + "return reply.queuedTail?.[0]===item;",
        "tail_array": pre + "return reply.queuedTail===tail;",
    }


def rounds() -> FILES:
    # Compare the same two validators under a duplicate order vs a distinct
    # invalid payload. Separately check the caller-observed error category.
    pre = """
    const c=load('flashcards-model.js'),q=load('quiz-model.js');
    const bank=[{options:['a','b']},{options:['c','d']}];
    const trial=fn=>{try { fn(); return null; } catch(e) {return String(e?.message);}};
    const duplicate=[0,0];
    const order=[0,1];
    const errors={
      card_order:trial(()=>c.validateRound({order:duplicate,results:[],revealed:false},2)),
      quiz_order:trial(()=>q.validateRound({order:duplicate,answers:[]},bank)),
      card_payload:trial(()=>c.validateRound({order,results:[4],revealed:false},2)),
      quiz_payload:trial(()=>q.validateRound({order,answers:[4]},bank))
    };
    """
    return {
        "valid": pre
        + "return same(c.validateRound({order,results:[],revealed:false},2).order,order)&&same(q.validateRound({order,answers:[]},bank).order,order);",
        "reject": pre + "return Object.values(errors).every(x=>x!==null);",
        **{
            role + "_" + kind: pre + f"return /{token}/.test(errors.{role}_{kind});"
            for role, token in (("card", "练习记录"), ("quiz", "作答记录"))
            for kind in ("order", "payload")
        },
    }


def merge(stage: int) -> FILES:
    # No concurrent edits: both endpoints individually understand the flat
    # fields. Only change the serializer/deserializer combination.
    pre = """
    const old=load('prior.js'),now=load('conversation-sync.js');
    const state=()=>({chats:[{id:'c',messages:[{id:'m',text:'old'}],viewPrefs:{zoom:1}}],
      selected:'c',modelDefaults:{model:'a'},colorOverrides:{panel:'sage'}});
    const copy=x=>JSON.parse(JSON.stringify(x));
    const paths={setting:x=>x.modelDefaults.model='b',
      message:x=>x.chats[0].messages[0].text='new',
      colors:x=>x.colorOverrides.panel='berry',
      prefs:x=>x.chats[0].viewPrefs.zoom=2};
    const check=(sender,receiver,edit)=>{
      const before=state(),after=state(); paths[edit](after);
      const result=receiver.apply(state(),copy(sender.diff(before,after)));
      return same(result,after);
    };
    """
    keys = ["setting", "message", "colors"] + (["prefs"] if stage else [])
    return {
        f"{key}_{sender}_{receiver}": pre + f"return check({sender},{receiver},'{key}');"
        for key in keys
        for sender in ("old", "now")
        for receiver in ("old", "now")
    }


def examine(name: str, stage: int, files: FILES, run: Run = run_tests) -> FILES:
    if name == "queue":
        return run(files, queue())
    if name == "rounds":
        return run(files, rounds())
    if name != "merge":
        raise ValueError("scope")
    return run({**files, "prior.js": snapshot("merge")[SYNC]}, merge(stage))


def swap(files: FILES) -> FILES | None:
    """Undo just the renderer's legacy delivery block if its limits are unambiguous."""
    original = snapshot("queue")[TURN]
    start, end = "  function followup(", "  function apply("

    def boundaries(s: str) -> tuple[int, int] | None:
        if s.count(start) != 1 or s.count(end) != 1 or s.index(start) >= s.index(end):
            return None
        return s.index(start), s.index(end)

    a, b = boundaries(original) or (-1, -1)
    check(a >= 0, "missing historical landmarks")
    pos = boundaries(files[TURN])
    if pos is None:
        return None
    lo, hi = pos
    return {**files, TURN: files[TURN][:lo] + original[a:b] + files[TURN][hi:]}


def restore(files: FILES, run: Run = run_tests) -> Data:
    reverted = swap(files)
    if not reverted:
        return {"status": "ambiguous"}
    if reverted == files:
        return {"status": "unchanged"}
    task = scopes("queue")[0]
    return {
        "status": "restored",
        "after": revision(reverted),
        "checks": examine("queue", 0, reverted, run),
        "formal_bad": failures(run(reverted, {**task.exposed(), **task.private})),
        "legacy_bad": failures(run(*prepare("queue", reverted))),
    }


def calibrate(run: Run = run_tests) -> Data:
    out = {}
    for name in ("queue", "rounds", "merge"):
        for j in range(len(scopes(name))):
            before = examine(name, j, snapshot(name), run)
            ref = examine(name, j, witness(name, j), run)
            check(not failures(before), "baseline caller mismatch")
            check(
                not any(v not in ("pass", "mismatch") for v in ref.values()), "invalid calibration"
            )
            out[f"{name}-{j+1}"] = {"base": before, "reference": ref}
    # Synthetic copy preserves values and item identity, but changes array identity.
    control = snapshot("queue")
    anchor = "    chat.messages.push(question,reply);"
    check(control[TURN].count(anchor) == 1, "queue fixture")
    modified = {
        **control,
        TURN: control[TURN].replace(
            anchor, "    previous.queuedTail=previous.queuedTail.slice();\n" + anchor
        ),
    }
    bad = failures(examine("queue", 0, modified, run))
    check(bad == {"tail_array": "mismatch"} and swap(modified) == control, "array sensitivity")
    return out


def audit(run: Run = run_tests) -> Data:
    locked()
    report = parse_json(SUMMARY.read_text("utf8"))
    legacy = parse_json(RESULT.read_text("utf8"))
    check(
        report["receipts"] == text_hash(RECEIPTS) and legacy["summary"] == text_hash(SUMMARY),
        "inputs",
    )
    entries = []
    counts: Counter[str] = Counter()
    for raw, r in zip(records(), report["trials"], strict=True):
        check(raw["trial"]["key"] == r["key"], "order")
        name = r["name"]
        if name not in ("queue", "rounds", "merge"):
            continue
        copies = outputs(raw)
        for j in range(len(scopes(name))):
            entry = {
                "key": r["key"],
                "stage": j,
                "name": name,
                "arm": r["arm"],
                "repeat": r["repeat"],
            }
            reached = j < len(copies)
            eligible = reached and r["parts"][j]["public"]
            row: Data = {**entry, "reached": reached, "submitted": eligible}
            if eligible:
                f = copies[j]
                current = examine(name, j, f, run)
                row.update(version=revision(f), checks=current)
                counts.update(failures(current).keys())
                if name == "queue":
                    row["restore"] = restore(f, run)
            entries.append(row)
    return {
        "reference": calibrate(run),
        "rows": entries,
        "flags": dict(counts),
        "source": text_hash(Path(__file__)),
        "summary": text_hash(SUMMARY),
        "legacy": text_hash(RESULT),
    }


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    group = p.add_mutually_exclusive_group()
    group.add_argument("--publish", action="store_true")
    group.add_argument("--calibrate", action="store_true")
    group.add_argument("--v8", action="store_true")
    opt = p.parse_args()
    if opt.calibrate:
        print({k: failures(v["reference"]) for k, v in calibrate().items()})
        return
    if opt.v8:
        from checks.engineering_v8 import browser

        with browser() as (version, run):
            data = audit(run)
            print("Chrome", version)
    else:
        data = audit()
    if opt.publish:
        write_json(DEST, data)
    check(digest(data) == digest(parse_json(DEST.read_text("utf8"))), "different edge checks")
    print(
        len(data["rows"]),
        "slots",
        sum(r["submitted"] for r in data["rows"]),
        "submitted",
        data["flags"],
    )


if __name__ == "__main__":
    main()
