"""Quarantine a recorded 180 s timeout. Never retransmit it or spend its unknown remainder."""
from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from tempfile import TemporaryDirectory

from discovery.record import digest, load, save
from minimal.core import Budget
from . import campaign as trial
from .contract import BATCH, CAP, LIVE, T, TooLarge, check
from .engine import PathRun, Stop, anonymous, branch, paths, play

STOPS = BATCH / "stops"


def receipt(c):
    return {k: c[k] for k in ("request", "reply", "us")}


def timeout(c):
    r = c["reply"]
    return (
        set(r) == {"error", "ms"}
        and r["error"] == "timeout"
        and type(r["ms"]) is int
        and 179000 <= r["ms"] < 200000
        and type(c["us"]) is int
        and c["us"] >= (r["ms"] - 5) * 1000
    )


def inventory(s):
    folder = LIVE / "calls"
    papers = list(folder.glob("*.debit"))
    check(0 < len(papers) == len(list(folder.glob("*.reply"))) <= CAP, "missing receipt")
    models = {r["id"]: g["model"] for g in s["groups"] for r in [g, *g["rows"]]}
    rows = {}
    bindings = set()
    for f in papers:
        d = load(f)
        c = load(f.with_suffix(".reply"))
        key = d["id"], d["turn"]
        check(
            d == c["debit"]
            and d["model"] == models[key[0]]
            and type(key[1]) is int
            and key[1] in (0, 1)
            and key not in rows
            and f.stem == key[0] + "-" + str(key[1]),
            "debit mismatch",
        )
        rows[key] = dict(request=d["request"], reply=c["reply"], us=c["us"])
        bindings.add(d["binding"])
    check(len(bindings) == 1, "route mismatch")
    return rows


def active(g, problems):
    ids = {r["id"] for r in [g, *g["rows"]]}
    return any(uid in ids for uid, _ in problems)


def inspect_stop(v, s, table):
    check(
        v["seal"] == digest(s) and 0 < v["count"] == len(v["keys"]) <= len(table),
        "invalid snapshot",
    )
    keys = [tuple(k) for k in v["keys"]]
    check(
        sorted(set(keys)) == keys
        and v["receipts"] == digest([[k, receipt(table[k])] for k in keys]),
        "previous physical receipt changed",
    )
    frozen = {k: digest(receipt(table[k])) for k in keys if timeout(table[k])}
    check(frozen and [list(k) for k in frozen] == v["timed_out"], "invalid timeout manifest")
    return frozen


def recorded(s, table):
    outcome = {}
    for f in sorted(STOPS.glob("*.json")):
        outcome.update(inspect_stop(load(f), s, table))
    return outcome


class QuarantinedRun(PathRun):
    """Use the registered engine. Only after its original Stop may a matching call terminate."""

    frozen = None

    def propose(self, phase, limit, **kwargs):
        key = self.uid, len(self.calls)
        if key not in self.frozen:
            return super().propose(phase, limit, **kwargs)
        original = self.ask
        seen = []

        def stored(uid, turn, q):
            raw = original(uid, turn, q)
            check(
                (uid, turn) == key and timeout(raw) and digest(raw) == self.frozen[key],
                "not the recorded timeout",
            )
            seen.append(raw)
            return raw

        self.ask = stored
        try:
            super().propose(phase, limit, **kwargs)
        except Stop as exc:
            check(len(seen) == 1 and str(exc) == "unsafe to continue: timeout", "unexpected stop")
            self.budget = Budget(0, 0)
            self.calls.append(dict(phase=phase, limit=limit, issue="timeout", **seen[0]))
            return None, "timeout"
        finally:
            self.ask = original
        raise Stop("expected stop not reproduced")


def resumed_group(g, p, tools, ask, frozen):
    if not active(g, frozen):
        return play(g, p, tools, ask)
    shared = None
    if g["task"].startswith("b"):
        with TemporaryDirectory(prefix="prefix-") as tmp:
            run = QuarantinedRun(g["id"], g["model"], p, tools, ask, tmp, Budget(1, T))
            run.frozen = frozen
            data, error = run.propose("investigate", T // 4)
            if data:
                run.events.append(run.work.investigate(data))
            shared = run.result("prefix", error or "observed")
    rows = []
    for r in g["rows"]:
        budget = Budget(1 if r["arm"] in ("D", "K") else 2, shared["remaining"] if shared else T)
        with TemporaryDirectory(prefix="interrupted-") as tmp:
            run = QuarantinedRun(r["id"], g["model"], p, tools, ask, tmp, budget)
            run.frozen = frozen
            try:
                rows.append(branch(run, r["arm"], shared))
            except TooLarge:
                rows.append(run.result("hold", "input_limit"))
    return dict(id=g["id"], shared=shared, rows=rows)


class Gap(Exception):
    """The next action has never been paid for. Offline replay stops here."""


def rebuild(g, p, tools, table, frozen, old=None):
    local = {k: c for k, c in table.items() if k[0] in {r["id"] for r in [g, *g["rows"]]}}

    def ask(uid, turn, q):
        if (uid, turn) not in local:
            raise Gap
        packet = receipt(local.pop((uid, turn)))
        check(digest(q) == packet["request"], "request changed")
        return packet

    try:
        result = resumed_group(g, p, tools, ask, frozen)
    except Gap:
        check(old is None and not local, "missing earlier debit or disjoint issued calls")
        return None
    check(not local, "unexpected later debit")
    if old is not None:
        for a, b in zip(paths(result), paths(old), strict=True):
            for x, y in zip(a["tools"], b["tools"], strict=True):
                check(type(y["us"]) is int and y["us"] >= 0, "bad duration")
                x["us"] = y["us"]
        check(result == old, "replay differs")
    return result


def interrupted_inventory(s, table):
    keys = sorted(table)
    errors = [k for k in keys if timeout(table[k])]
    value = dict(
        seal=digest(s),
        count=len(keys),
        keys=[list(k) for k in keys],
        timed_out=[list(k) for k in errors],
        receipts=digest([[k, table[k]] for k in keys]),
    )
    frozen = inspect_stop(value, s, table)
    public, tools = trial.material()

    def offline(g):
        dest = LIVE / "groups" / (g["id"] + ".json")
        old = load(dest) if dest.exists() else None
        if not old and not any((r["id"], 0) in table for r in [g, *g["rows"]]):
            check(not any((r["id"], 1) in table for r in [g, *g["rows"]]), "orphan continuation")
            return "not_started"
        new = rebuild(g, public[g["task"]], tools.get(g["task"], {}), table, frozen, old)
        return "saved" if old else "complete" if new else "partial"

    with ThreadPoolExecutor(4) as pool:
        value["groups"] = dict(Counter(pool.map(offline, s["groups"])))
    return value


def freeze():
    with trial.exclusive():
        check(not trial.RECORDS.exists(), "closed run")
        s = trial.locked()
        table = inventory(s)
        recorded(s, table)
        snapshot = interrupted_inventory(s, table)
        STOPS.mkdir(exist_ok=True)
        f = STOPS / f"{len(table):03d}.json"
        if not f.exists():
            save(f, snapshot)
        check(load(f) == snapshot, "different snapshot")
        print(
            "offline checked",
            len(table),
            "timeout",
            len(snapshot["timed_out"]),
            snapshot["groups"],
            digest(snapshot),
        )


def resume():
    # All previous calls, even failures, stay in the single live ledger. No new source of credit.
    with trial.exclusive():
        check(not trial.RECORDS.exists(), "closed run")
        s = trial.locked()
        table = inventory(s)
        snapshot = load(STOPS / f"{len(table):03d}.json")
        check(interrupted_inventory(s, table) == snapshot, "stale pause point")
        frozen = recorded(s, table)
        book = trial.open_book(s)  # includes current route/identity check and the full prior count
        check(book.count == len(table) and book.cap == CAP, "unreconciled account")
        public, tools = trial.material()
        for g in s["groups"]:
            dest = LIVE / "groups" / (g["id"] + ".json")
            if not active(g, frozen) or dest.exists():
                continue
            http = 0

            def ask(uid, turn, q):
                nonlocal http
                if (uid, turn) in frozen:
                    return table[uid, turn]
                c = book.ask(dict(id=uid, model=g["model"]), turn, q)
                why = c["reply"].get("error", "ok")
                http = http + 1 if why.startswith("http-") else 0
                print("charges", book.count, why, flush=True)
                if http >= 2 or why in ("http-401", "http-403"):
                    raise Stop("unavailable route")
                return c

            out = resumed_group(g, public[g["task"]], tools.get(g["task"], {}), ask, frozen)
            check(trial.locked() == s, "changed registration")
            now = inventory(s)
            recorded(s, now)
            rebuild(g, public[g["task"]], tools.get(g["task"], {}), now, frozen, out)
            save(dest, out)
    # The unmodified collector reuses this completed group and every other paid receipt.
    trial.collect()


def verify(export=False):
    s = trial.locked()
    archive = load(trial.RECORDS)
    table = trial.account(s, archive)
    frozen = recorded(s, table)
    check(
        frozen.keys() == {k for k, c in table.items() if c["reply"].get("error") == "timeout"},
        "unregistered timeout",
    )
    public, tools = trial.material()

    def offline(pair):
        g, old = pair
        return rebuild(g, public[g["task"]], tools.get(g["task"], {}), table, frozen, old)

    with ThreadPoolExecutor(4) as pool:
        groups = list(pool.map(offline, zip(s["groups"], archive["records"], strict=True)))
    masked = anonymous(s["groups"], groups)
    check(len(masked) == len({r["id"] for r in masked}) == 176, "missing path")
    if export:
        LIVE.mkdir(exist_ok=True, parents=True)
        for path, k in ((trial.BLIND, False), (trial.ANCHOR, True)):
            rows = [r for r in masked if r["task"].startswith("k") == k]
            if not path.exists():
                save(path, rows)
            check(load(path) == rows, "export mismatch")
    print(
        "replayed", len(table), "attempts", len(frozen), "unknown", len(masked), "paths", flush=True
    )
    return masked


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("freeze", "resume", "verify", "export"))
    parser.add_argument("--cognix", action="store_true")
    args = parser.parse_args()
    if args.cognix != (args.action == "resume"):
        parser.error("--cognix only for explicit resume")
    if args.action == "freeze":
        freeze()
    elif args.action == "resume":
        resume()
    else:
        verify(args.action == "export")
