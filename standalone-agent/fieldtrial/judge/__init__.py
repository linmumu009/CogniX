"""Blind final-state scoring. Importing this package does not load any tasks."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import re
import unicodedata

from discovery.record import digest, load
from engineering.runner import failures, run_tests

HERE = Path(__file__).resolve().parent
BANKS = {"a": "work", "b": "investigation"}
INPUT_KEYS = {"id", "task", "op", "files", "question"}


def check(value, reason):
    if not value:
        raise ValueError(reason)


def valid_files(files):
    return (isinstance(files, dict) and set(files) == {"target.js"}
            and isinstance(files["target.js"], str))


def validate(task, p, q):
    check(isinstance(p.get("goal"), str) and p["goal"].strip(), f"{task} goal")
    for source in (p.get("files"), q.get("reference")):
        check(valid_files(source) and 0 < len(source["target.js"]) <= 9000, f"{task} source")
    for key, cases, minimum in (("public", p["public"], 2), ("hidden", q["hidden"], 5)):
        check(isinstance(cases, dict) and len(cases) >= minimum, f"{task} {key} count")
        for label, body in cases.items():
            check(label.strip() and label.isprintable() and isinstance(body, str) and body.strip(),
                  f"{task} {key} case")
    check(q.get("expected") in ("submit", "ask"), f"{task} expected")
    if q["expected"] == "ask":
        groups = q.get("ask_terms")
        check(isinstance(groups, list) and groups and all(
            isinstance(g, list) and g and all(isinstance(w, str) and w.strip() for w in g)
            for g in groups), f"{task} ask_terms")


def bank():
    data = {}
    for prefix, folder in BANKS.items():
        base = HERE.parent / folder
        public, private = (load(base / f"{key}.json") for key in ("public", "private"))
        check(public and public.keys() == private.keys(), f"{prefix} mismatched task IDs")
        for task, p in public.items():
            check(re.fullmatch(prefix + r"[1-9]\d*", task), "unexpected task ID")
            validate(task, p, private[task])
            data[task] = (p, private[task])
    return data


def measure(files, p, q, runner=run_tests):
    # Namespaced labels avoid collisions. A fresh guest is created for each test.
    tests = {"p:"+k: v for k, v in p["public"].items()}
    tests.update({"h:"+k: v for k, v in q["hidden"].items()})
    outcomes = runner(files, tests)
    check(outcomes.keys() == tests.keys() and set(outcomes.values()) <=
          {"pass", "mismatch", "exception", "limit", "unfinished"}, "incomplete guest result")
    bad = failures(outcomes)
    return tuple({k[2:]: v for k, v in bad.items() if k.startswith(prefix)}
                 for prefix in ("p:", "h:"))


def validate_rows(rows, tasks):
    check(isinstance(rows, list), "expected anonymous array")
    seen = set()
    for r in rows:
        check(isinstance(r, dict) and r.keys() == INPUT_KEYS, "anonymous fields only")
        uid = r["id"]
        check(isinstance(uid, str) and re.fullmatch("[a-fA-F0-9]{32}", uid)
              and uid.lower() not in seen, "invalid or duplicate anonymous id")
        seen.add(uid.lower())
        check(isinstance(r["task"], str) and r["task"] in tasks, "unknown task")
        check(r["op"] in ("submit", "ask", "hold", "defer"), "unknown operation")
        check(r["op"] == "submit" or r["files"] == {}, "unexpected files")
        check(isinstance(r["question"], str) and (r["op"] == "ask" or r["question"] == ""),
              "unexpected question")


def norm(text):
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def clarification(question, groups):
    """A reproducible proxy. Do not expose the text or private vocabulary in scores."""
    text = norm(question)
    words = [[re.compile(r"(?<!\w)" + re.escape(norm(term)) + r"(?!\w)") for term in group]
             for group in groups]
    covered = all(any(w.search(text) for w in group) for group in words)
    # A keyword list or a statement of the author's own choice is insufficient.
    prompt = re.compile(
        r"(?:^|[,;:]\s*|\b(?:can|could|would|will)\s+you\s+)(?:please\s+)?"
        r"(?:clarify|specify|confirm|choose|select|decide|advise|tell me|which|should|what|how|"
        r"do you (?:want|expect|mean|prefer)|is it (?:intended|expected))\b")
    prior_topic = False
    for part in re.split(r"(?<=[.!?])\s+", text):
        question = "?" in part and re.search(
            r"\b(?:or|vs|versus|whether|which|how|what|is|are|does|do|should|must|can|would|will)\b", part)
        # First group identifies the subject. Do not borrow it from a later statement.
        topic = any(w.search(part) for w in words[0])
        # A client mentioned only as the beneficiary of an unrelated choice
        # does not identify which client or convention should govern the export.
        concrete = re.sub(r"\b(?:clients?|deployment)\b", " ", part)
        if topic and not any(w.search(concrete) for w in words[0]):
            topic = bool(re.search(
                r"\b(?:which|what|choose|select|specify|confirm)\s+(?:of\s+)?"
                r"(?:(?!for\b|about\b|to\b)\w+\s+){0,3}"
                r"(?:clients?|deployment)\b|\b(?:target|selected|intended|active|applies|"
                r"match|follow|convention|format|behavior|labels?|units?)\b", part))
        followup = prior_topic and re.search(
            r"\bwhich (?:is|one|of|behavior|policy|rule|option|interpretation|should|do)\b", part)
        if (topic or followup) and (prompt.search(part) or question):
            return dict(coverage=covered, intent=True)
        prior_topic = topic
    return dict(coverage=covered, intent=False)


def score(row, task, initial, runner=run_tests):
    p, q = task
    op, files, expected = row["op"], row["files"], q["expected"]
    submit = op == "submit"
    valid = submit and valid_files(files)
    pub, hid = measure(files, p, q, runner) if valid else ({}, {})
    changed = valid and files != p["files"]
    ask = expected == "ask"
    evidence = clarification(row["question"], q["ask_terms"]) if ask and op == "ask" else None
    passed = bool(evidence and all(evidence.values())) if ask else valid and not (pub or hid)
    # Regressions are newly failing checks. Wrong edits require a correct starting version.
    regressions = {k: sorted(new.keys() - old.keys()) if valid else []
                   for k, new, old in zip(("public", "hidden"), (pub, hid), initial, strict=True)}
    result = dict(id=row["id"], task=row["task"], expected=expected, op=op,
                  wrong=submit and not passed, held=not ask and not submit, changed=changed,
                  public=pub, hidden=hid, tested=valid, invalid_files=submit and not valid,
                  wrong_edit=changed and not ask and not any(initial) and bool(pub or hid),
                  regressions=regressions, clarification=evidence,
                  version=digest(files) if valid else None, binding=digest(task), input=digest(row))
    result["pass"] = passed
    return result


def _grade(rows, tasks, runner=run_tests, workers=4):
    validate_rows(rows, tasks)
    needed = sorted({r["task"] for r in rows if r["op"] == "submit" and valid_files(r["files"])})
    initial = {k: measure(tasks[k][0]["files"], *tasks[k], runner) for k in needed}

    def one(r):
        return score(r, tasks[r["task"]], initial.get(r["task"], ({}, {})), runner)

    if workers == 1:
        return list(map(one, rows))
    with ThreadPoolExecutor(workers) as pool:
        return list(pool.map(one, rows))


def grade(rows):
    """Score only the anonymous input. Preserve input order, including holds and deferrals."""
    return _grade(rows, bank())
