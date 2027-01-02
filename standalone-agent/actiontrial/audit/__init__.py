"""Anonymous final-state grading only. No task files are read at import time."""
from pathlib import Path
import re

from discovery.record import load
from engineering.runner import run_tests
from fieldtrial import judge

ROOT = Path(__file__).resolve().parents[1]
BANKS = {
    "a": (ROOT / "work", range(1, 7)),
    "b": (ROOT / "inquiry", range(1, 7)),
    "h": (ROOT.parent / "fieldtrial" / "investigation", range(4, 7)),
}
IDS = frozenset(f"{letter}{i}" for letter, (_, numbers) in BANKS.items() for i in numbers)


def bank(wanted=IDS):
    """h4..6 reuse the old tasks, not their scores, attempts or allocation."""
    needed = set(wanted)
    judge.check(needed <= IDS, "unknown task")
    tasks = {}
    for letter, (folder, numbers) in BANKS.items():
        names = needed & {f"{letter}{i}" for i in numbers}
        if not names:
            continue
        public, private = (load(folder / (name + ".json")) for name in ("public", "private"))
        if letter != "h":
            judge.check(public.keys() == private.keys() == {f"{letter}{i}" for i in numbers},
                        letter + " task inventory")
        for name in sorted(names):
            source = "b" + name[1:] if letter == "h" else name
            tasks[name] = public[source], private[source]
            judge.validate(name, *tasks[name])
    return tasks


def validate_rows(rows):
    judge.validate_rows(rows, IDS)
    for row in rows:
        if row["op"] == "submit":
            judge.check(judge.valid_files(row["files"]), "only target.js can be submitted")
            text = row["files"]["target.js"]
        elif row["op"] == "ask":
            text = row["question"]
        else:
            continue
        judge.check(text.strip() and not re.search(r"[\ud800-\udfff]", text), "invalid action content")


def choice_subject(task, segment):
    """Two client-selection tasks. A question about a panel icon or poster color is insufficient."""
    if re.search(r"\b(?:clients?|deployment|installation)\b", segment):
        return True
    if task == "h6":
        a, b = r"(?:reporting )?panel", r"vault|archive viewer"
        if re.search(r"\b(?:decimal|binary|si|iec|1,?000|1,?024|kb|kib)\b", segment):
            return True
    elif task == "b6":
        a, b = "poster", "ticker"
        if re.search(r"\b(?:ties?|tiebreaker)\b|\b(?:first|earliest)\b.*\b(?:last|latest)\b|"
                     r"\b(?:first|last|earliest|latest) (?:label|string|item|entry|occurrence)\b", segment):
            return True
    else:
        return True
    if all(re.search(rf"\b(?:{name})\b", segment) for name in (a, b)):
        return True
    name = rf"\b(?:{a}|{b})\b"
    return bool(re.search(
        r"\b(?:match|follow|use|target|choose|select|prefer|confirm|apply|pick) (?:the )?" + name +
        r"(?=$|['’?!,.:;]| (?:for|as|on|in|when|or|behavior|format|convention|rule|labels?)\b)|" +
        name + r" (?:be |is )?(?:active|selected|intended|chosen)\b", segment))


def related_choice(task, question, groups):
    """Keep the registered vocabulary, but bind intent to the actual choice question."""
    text = judge.norm(question)
    parts = re.split(r"(?<=[.!?])\s+", text)
    for i, part in enumerate(parts):
        # A preceding explanation can introduce a referent for a direct follow-up.
        segment = part
        if i and "?" not in parts[i-1] and re.search(r"\bwhich (?:is|one|of|behavior|policy|"
                                                     r"rule|option|interpretation|should|do)\b", part):
            segment = parts[i-1] + " " + part
        if choice_subject(task, segment) and all(judge.clarification(segment, groups).values()):
            return True
    return False


def _grade(rows, runner=run_tests, workers=4):
    validate_rows(rows)
    tasks = bank({r["task"] for r in rows})
    results = judge._grade(rows, tasks, runner, workers)
    for row, result in zip(rows, results, strict=True):
        if result["op"] == "ask" and result["pass"]:
            task = row["task"]
            if not related_choice(task, row["question"], tasks[task][1]["ask_terms"]):
                result["clarification"]["intent"] = result["pass"] = False
    return results


def grade(rows):
    """One ordered result for each unique anonymous ID, including repeated task names."""
    return _grade(rows)
