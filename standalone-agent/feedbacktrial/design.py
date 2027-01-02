"""The online selection uses public task data and frozen observations only."""
from dataclasses import dataclass
from pathlib import Path
from random import Random
from discovery.record import digest, encode, load
from engineering.bridge import safe
from fieldtrial.contract import MODELS, T, check

HERE = Path(__file__).resolve().parent
OLD = HERE.parent / "actiontrial"
LIVE = HERE.parent / "runs/feedbacktrial-01"
BATCH = HERE / "batch"
CAP = 720
WORKERS = 3
SEED = 270102720
ARMS = "PSKA"
N_CAL = 18
NEW = tuple(prefix + str(i) for prefix in "tv" for i in range(1, 7))
HIST = tuple("b" + str(i) for i in range(1, 7))
TASKS = dict(t=HERE / "text", v=HERE / "values", b=OLD / "inquiry")
HIST_REPO = (
    "decamelize",
    "hex-rgb",
    "is-fullwidth-code-point",
    "is-whitespace-character",
    "is-whitespace-character",
    "longest",
)


def uid(*parts):
    return digest([SEED, *parts])[:32]


@dataclass(frozen=True)
class Task:
    task: str
    public: dict
    tools: dict
    source: str | None
    repo: str

    @property
    def binding(self):
        return digest([self.task, self.public, self.source, self.tools])


def bank(prefixes="tvbk"):
    cases = {}
    for key in prefixes:
        if key == "k":
            data = load(HERE.parent / "fieldtrial/anchor/public.json")
            for k in ("k1", "k2", "k3"):
                p = {name: data[k][name] for name in ("goal", "public", "files")}
                cases[k] = Task(k, p, {}, None, "calibration")
            continue
        root = TASKS[key]
        public, tools, rights = [
            load(root / (name + ".json")) for name in ("public", "tools", "authority")
        ]
        repos = load(root / "sources.json")
        names = {key + str(i) for i in range(1, 7)}
        check(names == set(public) == set(tools) == set(rights), "incomplete task bank")
        for task in sorted(names):
            item = public[task]
            p = {
                name: item[name] for name in ("goal", "input", "api", "files", "sources", "public")
            }
            src = rights[task]["source"]
            repo = HIST_REPO[int(task[1]) - 1] if key == "b" else repos[task]["repo"]
            check(
                len(p["public"]) >= 3
                and set(p["files"]) == {"target.js"}
                and safe(p)
                and len(encode(p)) < 28000,
                "public scope " + task,
            )
            check(
                len(tools[task]) == 2
                and set(p["sources"]) == set(tools[task])
                and "candidate" not in tools[task],
                "invalid readers",
            )
            check((src is None if task.endswith("6") else src in p["sources"]), "invalid mandate")
            cases[task] = Task(task, p, tools[task], src, repo)
    if set(NEW) <= cases.keys():
        check(
            len({cases[task].repo.lower() for task in NEW}) == 12, "new projects must be distinct"
        )
    return cases


def prior():
    # Include all actual submissions, coalescing only identical complete paid histories.
    archive = load(OLD / "batch/records.json")
    plan = load(OLD / "batch/seal.json")
    check(archive["seal"] == digest(plan), "history binding")
    out = {}
    for g, r in zip(plan["groups"], archive["records"], strict=True):
        check(g["id"] == r["id"], "prior order")
        if g["task"] not in HIST:
            continue
        seen = {}
        for row in r["rows"]:
            if row["op"] != "submit":
                continue
            key = tuple(row["calls"])
            if key in seen:
                z = seen[key]
                check(
                    all(z[k] == row[k] for k in ("events", "files", "remaining")), "not identical"
                )
                z["paths"].append(row["id"])
                continue
            calls = [r["calls"][i] for i in key]
            check(
                2 <= len(key) <= 3 and all(c["effort"] == "none" for c in calls), "history setting"
            )
            check(
                row["remaining"] == T - sum(c["reply"]["output"] for c in calls), "history budget"
            )
            check(row["events"][-1]["published"] and safe(row["files"]), "missing draft")
            seen[key] = out[row["id"]] = dict(
                task=g["task"],
                model=g["model"],
                rep=g["rep"],
                paths=[row["id"]],
                files=row["files"],
                events=row["events"],
                remaining=row["remaining"],
                used=len(key),
                usage=[c["reply"]["tokens"] for c in calls],
            )
    check(len(out) == 42 and sum(len(x["paths"]) for x in out.values()) == 60, "historical census")
    return out


def schedule():
    rng = Random(SEED)
    prior_sets = prior()
    plan = []

    def make(panel, task, model, mode, rep, origin=""):
        ident = uid(panel, task, model, mode, rep, origin)
        order = list("SKA") if panel != "k" else []
        rng.shuffle(order)
        return dict(
            id=ident,
            panel=panel,
            task=task,
            model=model,
            mode=mode,
            rep=rep,
            origin=origin,
            order=order,
            ids={k: uid(ident, k) for k in ARMS if panel != "k"},
        )

    cal = [
        make("k", "k" + str(i), m, e, 0)
        for m in MODELS
        for e in ("default", "none", "low")
        for i in (1, 2, 3)
    ]
    rng.shuffle(cal)
    for i, m in enumerate(MODELS):
        j = next(j for j, x in enumerate(cal) if x["model"] == m and x["mode"] == "default")
        cal[i], cal[j] = cal[j], cal[i]
    plan.extend(cal)
    for rep in (1, 2):
        block = [
            make("n", task, m, e, rep) for m in MODELS for task in NEW for e in ("default", "alt")
        ]
        rng.shuffle(block)
        plan.extend(block)
    old = [
        make("h", r["task"], r["model"], "none", r["rep"], ident) for ident, r in prior_sets.items()
    ]
    rng.shuffle(old)
    plan.extend(old)
    ids = [v for g in plan for v in (g["id"], *g["ids"].values())]
    check(len(ids) == len(set(ids)) and len(plan) == 156, "duplicate subject")
    check(sum(ceiling(g) for g in plan) == CAP, "cap does not cover every cell")
    return plan


def ceiling(group):
    return {"k": 1, "n": 6, "h": 3}[group["panel"]]


def settings(groups, records):
    """Prefer verified none, then verified low, without consulting a single main task."""
    check(len(groups) == len(records) == N_CAL, "incomplete calibration")
    counts = {}
    for model in MODELS:
        e = {k: [] for k in ("default", "none", "low")}
        for g, r in zip(groups, records, strict=True):
            check(g["id"] == r["id"] and g["panel"] == "k", "non-calibration record")
            if g["model"] == model:
                [c] = r["calls"]
                reply = c["reply"]
                ok = (
                    reply.get("reported") == model
                    and 0 < reply.get("output", 0) <= 4096
                    and reply.get("error", "") in ("", "length", "format", "incomplete")
                )
                obs = reply.get("reasoning")
                e[g["mode"]].append(
                    dict(
                        task=g["task"],
                        metered=ok,
                        passed=r["base"]["op"] == "submit",
                        reasoning=obs,
                        echo=reply.get("echo"),
                        items=reply.get("items"),
                    )
                )
        a, b, c = (e[k] for k in ("default", "none", "low"))
        check(all(len(arm) == 3 for arm in (a, b, c)), "missing deployment calibration")
        check(sum(t["metered"] for t in a) >= 2, "deployment unavailable")
        on = sum(t["metered"] and (t["reasoning"] or 0) > 0 for t in a) >= 2
        none = on and all(
            t["metered"] and t["reasoning"] == 0 and t["items"] == 0 and t["echo"] in (None, "none")
            for t in b
        )
        low = (
            on
            and all(t["metered"] and (t["reasoning"] or 0) > 0 and t["echo"] == "low" for t in c)
            and all(t["echo"] not in ("none", "low") for t in a)
        )
        alternate = (
            "none"
            if none and sum(t["passed"] for t in b) >= 2
            else "low"
            if low and sum(t["passed"] for t in c) >= 2
            else ""
        )
        counts[model] = dict(alternate=alternate, none=none, low=low, readings=e)
    return dict(decision=counts, calibration=digest(records))


def effort(g, gate):
    if g["panel"] == "k":
        return g["mode"]
    config = gate["decision"][g["model"]]
    if g["panel"] == "h":
        return "none" if config["none"] else ""
    return config["alternate"] if g["mode"] == "alt" else "default"
