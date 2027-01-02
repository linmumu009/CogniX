"""Validate pause snapshots against the physical archive, without the recovery engine."""
from collections import Counter
from discovery.record import digest
from .trace import natural, require

# Recorded from the result-free pause manifest before opening any transcripts.
PINNED = {
    "311e7812344e0ff2f0517a0d9273ab56cb2e88c8f205d2aac53f041372867550": {
        174: "c9ac4734134d7648d744e108020a3c031d5ebe2b247dea5ee1f1c567002db701"
    }
}


def check_stops(archive, stops):
    calls, order = {}, []
    for group in archive["records"]:
        local = []
        for path in [group["shared"], *group["rows"]]:
            if path is None:
                continue
            for i, c in enumerate(path["calls"]):
                key = (path["id"], i)
                require(key not in calls and i < 2, "duplicate or excess debit")
                local.append(key)
                calls[key] = {k: c[k] for k in ("request", "us", "reply")}
        order.append(local)
    require(len(calls) == archive["charged"], "physical debit count")
    timed = {k for k, c in calls.items() if c["reply"].get("error") == "timeout"}
    previous, verified, manifests = set(), set(), {}
    for stop in stops:
        n = stop["count"]
        require(natural(n) and n == len(stop["keys"]) <= len(calls) and
                stop["seal"] == archive["seal"], "pause count or registration")
        require(all(type(k) is list and len(k) == 2 and type(k[0]) is str and natural(k[1])
                    for k in stop["keys"]), "pause key format")
        keys = [tuple(k) for k in stop["keys"]]
        present = set(keys)
        require(keys == sorted(present) and previous < present <= calls.keys(), "pause inventory")
        require(stop["receipts"] == digest([[k, calls[k]] for k in keys]), "pause receipt digest")
        observed = present & timed
        require(observed and digest(stop["timed_out"]) == digest(sorted(observed)),
                "pause timeout inventory")
        # Workers interleave groups, but dispatch each group's calls in program order.
        status = Counter()
        for local in order:
            count = sum(k in present for k in local)
            require(all(k in present for k in local[:count]), "pause missing earlier debit")
            status["not_started" if not count else "partial" if count < len(local) else "done"] += 1
        if "groups" in stop:
            groups = stop["groups"]
            require(groups.keys() <= {"saved", "complete", "partial", "not_started"} and
                    all(natural(v) for v in groups.values()) and
                    all(groups.get(k, 0) == status[k] for k in ("not_started", "partial")) and
                    groups.get("saved", 0) + groups.get("complete", 0) == status["done"],
                    "pause group counts")
        manifests[n] = digest(stop)
        previous = present
        verified.update(observed)
    require(verified == timed, "unregistered timeout")
    for count, expected in PINNED.get(archive["seal"], {}).items():
        require(manifests.get(count) == expected, "missing or changed pinned pause")
    return verified, dict(timeouts=len(timed), manifests={str(k): v for k, v in manifests.items()})
