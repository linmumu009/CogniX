"""Rebuild a prefix, never use the later answer, working delta or upstream repair."""
import json
from checks.tenth.sources import HERE, tree
from checks.tenth.tickets import steps
from discovery.record import digest, encode
from engineering.workspace import patch, revision


def cases():
    count = 0
    for line in (HERE / "receipts.jsonl").read_bytes().splitlines():
        record = json.loads(line)["data"]
        t = record["trial"]
        if t["block"] > 32 or t["arm"] != "independent":
            continue
        count += 1
        stage = record["stages"][0]
        files = tree(t["h"])
        old, *updates = steps(t["h"])
        assert stage["base"] == revision(files) and stage["authority"] == old.binding()
        known = {}
        if updates:
            ticket, = updates
            for action in stage["actions"]:
                cmd = action["plan"]
                if cmd["op"] == "apply" and action["status"] != "rejected":
                    files = patch(files, cmd["edits"])
            assert revision(files) == stage["version"] == record["stages"][1]["base"]
            assert record["stages"][1]["authority"] == ticket.binding()
            prefix = dict(stage1=digest(stage), closed=stage["ready"])
            if stage["tests"]:
                event, = stage["tests"]
                assert event["binding"] == digest([old.binding(), stage["base"], revision(files)])
                for test, obs in zip(old.tests, event["mandatory"], strict=True):
                    # Only recover a value if that exact public value was observed.
                    if obs["ok"] and obs["observation"] == digest({"value": {"result": test["output"]}}):
                        known[encode(test["input"])] = test["output"]
                assert not {encode(p["input"]) for p in event["probes"]} & {
                    encode(r["input"]) for r in ticket.tests}
        else:
            ticket = old
            # First normal handoff after the inline opening or the automatic read.
            n = 0 if t["opening"] else 1
            assert stage["calls"][0]["at"] == n
            prior = stage["actions"][:n]
            assert not prior or prior[0]["status"] == "read"
            prefix = dict(prompt=stage["prompt"], actions=prior)
        ver = revision(files)
        visible = dict(origin=t["key"], prefix=prefix, ticket=ticket.binding(),
                       ordinary=not updates, public={encode(r["input"]): r["output"] for r in ticket.tests},
                       facts=known, candidate=ver, version=ver, submit=True, pending=False, write=False)
        yield t["key"], visible, dict(code=files, ticket=ticket)
    assert count == 32
