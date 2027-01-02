"""Independent registration, calibration and additive metering. Standard library only."""
from collections import Counter
from hashlib import sha256
import json
import re

MODELS = ("qwen4-max", "deepseek-v4.1-flash-1214")
HISTORY = {
    "0a7380770420d0f35b8aff1feee103a9": "h4", "781b59ff7241525d53a11348f356927c": "h5",
    "27f5a8202c2e4ee16bd0701226235693": "h5", "8ed12035fada1ccee0d0b4beacf3295e": "h6",
}
ARMS = {"a": ("DF", "DR", "LF", "LR"), "b": ("U", "E", "S"), "h": ("U", "E")}
USAGE = ("input", "output", "tokens", "cached", "reasoning", "items", "ms")


def require(ok, where):
    if not ok:
        raise ValueError(where)


def encode(x):
    return json.dumps(x, ensure_ascii=True, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest(x):
    return sha256(encode(x).encode()).hexdigest()


def ident(*parts):
    return digest([270102464, *parts])[:32]


def natural(n):
    return type(n) is int and n >= 0


def registration(seal):
    groups = seal["groups"]
    require(seal["name"] == "actiontrial-01" and seal["models"] == list(MODELS) and
            (seal["cap"], seal["output_cap"], seal["workers_per_model"]) == (464, 8192, 3)
            and [g["rep"] for g in groups] == [0]*16 + [1]*32 + [2]*32, "registration")
    require([(g["model"], g["task"], g["rows"][0]["arm"]) for g in groups[:2]] ==
            [(MODELS[0], "k3", "default"), (MODELS[1], "k1", "default")], "startup order")
    expected = {}
    for model in MODELS:
        for t in range(1, 4):
            for mode in ("default", "none", "low")[:2 if t == 3 else 3]:
                expected[ident(0, model, "k"+str(t), "", [mode])] = [mode]
        for rep in (1, 2):
            for letter in ("a", "b"):
                for t in range(1, 7):
                    expected[ident(rep, model, letter+str(t), "", None)] = ARMS[letter]
            for opening, task in HISTORY.items():
                expected[ident(rep, model, task, opening, None)] = ARMS["h"]
    ids = set()
    for g in groups:
        arms = [r["arm"] for r in g["rows"]]
        gid = ident(g["rep"], g["model"], g["task"], g["opening"], arms if not g["rep"] else None)
        require(g["id"] == gid and sorted(arms) == sorted(expected.pop(gid, ())), "registered group")
        for row in g["rows"]:
            require(row["id"] == ident(gid, row["arm"]) and row["id"] not in ids, "registered path")
            ids.add(row["id"])
    require(not expected and len(ids) == 216, "incomplete schedule")


def calibration(pairs, model):
    # One observation per (requested setting, anchor). A public pass is not a usage receipt.
    data, passes = {}, Counter()
    for g, record in pairs:
        if g["model"] != model:
            continue
        [call], [path] = record["calls"], record["rows"]
        mode = g["rows"][0]["arm"]
        require(mode == call["effort"] and path["id"] == g["rows"][0]["id"], "anchor mode")
        data[mode, g["task"]] = call["reply"]
        passes[mode] += path["op"] == "submit"
    default, off, low = [[data[m, "k"+str(i)] for i in range(1, n+1)]
                         for m, n in (("default", 3), ("none", 3), ("low", 2))]

    def usable(r):
        return (r.get("reported") == model and 0 < r.get("output", 0) <= 4096
                and r.get("error", "") in ("", "format", "length"))

    def positive(r):
        return usable(r) and r.get("reasoning", 0) > 0

    require(sum(map(usable, default)) >= 2, "missing calibration baseline")
    quiet = all(usable(r) and r["items"] == 0 and r.get("echo", "none") == "none"
                and r.get("reasoning", 0) == 0 for r in off)
    direct = quiet and sum(map(positive, default)) >= 2 and all(
        "reasoning" in r or r.get("echo") == "none" for r in off)
    switch = quiet and passes["none"] == 3 and all(positive(r) and r["items"] > 0 for r in default)
    reduced = (all(positive(r) and r.get("echo") == "low" for r in low)
               and all(positive(r) and r.get("echo") not in ("low", "none") for r in default[:2]))
    alt = "none" if direct or switch else "low" if reduced else ""
    return dict(alternate=alt, investigation=alt if alt and passes[alt] >= 2 else "default",
                public_pass=dict(passes), verified_low=reduced,
                none_evidence="direct" if direct else "item-switch" if switch else "unverified")


def usage(c, model):
    r, error = c["reply"], c["reply"].get("error", "")
    require(natural(c["us"]) and all(natural(r[k]) for k in USAGE if k in r), "invalid meter")
    if error in ("bridge", "timeout", "transport") or re.fullmatch(r"http-[1-5]\d\d", error):
        require(error not in ("http-401", "http-403") and r.keys() <= {"ms", "error"}, "unresolved")
        return None
    require(error in ("", "format", "length", "incomplete") and r.get("reported") == model
            and all(k in r for k in ("input", "output", "tokens", "items"))
            and r["input"] + r["output"] == r["tokens"] and r.get("cached", 0) <= r["input"]
            and r.get("reasoning", 0) <= r["output"], "inconsistent usage or model")
    return r["output"]


def costs(calls, tools=()):
    out = Counter()
    for c in calls:
        r = c["reply"]
        out.update(requests=1, call_us=c["us"], over_cap=c["issue"] == "over_cap",
                   unknown_usage="tokens" not in r)
        for k in USAGE:
            out[k if k in r else "missing_"+k] += r.get(k, 1)
    for tool in tools:
        out.update(tool_runs=1, cells=tool["cells"], tool_us=tool["us"])
    return out


def report(c):
    fields = ("requests", *USAGE, "over_cap", "unknown_usage", "call_us", "tool_runs", "tool_us", "cells")
    return dict({k: c[k] for k in fields}, unknown={k: c["missing_"+k] for k in USAGE})
