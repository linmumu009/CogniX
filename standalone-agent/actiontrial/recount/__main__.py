"""Read-only post-unblinding entry point. No collection dependencies or live ledger."""
import json
from hashlib import sha256
from pathlib import Path
from . import HISTORY, digest, recount, require
from .ledger import encode, natural


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "duplicate JSON key")
    return obj


def openings(records):
    out = {}
    for group in records:
        key = group["id"]
        if key not in HISTORY:
            continue
        path = group["shared"]
        [event], [c] = path["events"], path["calls"]
        reply = c["reply"]
        require(key not in out and path["id"] == key and path["op"] == "prefix"
                and c["phase"] == "investigate" and c["limit"] == 2048 and not c["issue"]
                and natural(reply["output"]) and reply["output"] <= 2048
                and reply["input"] + reply["output"] == reply["tokens"]
                and 8192 - reply["output"] == path["remaining"] and event["kind"] == "read"
                and digest(reply["data"]) == digest(event["assistant"]), "historical opening")
        out[key] = dict(task=HISTORY[key], event=event, remaining=8192-reply["output"])
    require(out.keys() == HISTORY.keys(), "missing historical openings")
    return out


def run(root):
    def load(name, hashes=None):
        text = (root / name).read_text("utf8")
        if hashes is not None:
            require(sha256(text.encode()).hexdigest() == hashes[name], "unregistered data " + name)
        return json.loads(text.lstrip("\ufeff"), object_pairs_hook=unique)

    seal, archive, scores, config, stop = [load("batch/" + k + ".json") for k in
                                         ("seal", "records", "scores", "calibration", "interruption")]
    hashes = seal["hashes"]
    tasks = {}
    for letter, folder, indices in (("k", "../fieldtrial/anchor", range(1, 4)),
                                    ("a", "work", range(1, 7)), ("b", "inquiry", range(1, 7)),
                                    ("h", "../fieldtrial/investigation", range(4, 7))):
        data = load(folder + "/public.json", hashes)
        fields = ("files", "goal", "public") + (("api", "input", "sources") if letter in "bh" else ())
        for i in indices:
            p = data[("b" if letter == "h" else letter) + str(i)]
            tasks[letter+str(i)] = {k: p[k] for k in fields}
    schemas = load("inquiry/schema.json", hashes)
    old = openings(load("../fieldtrial/batch/records.json", hashes)["records"])
    return recount(seal, archive, scores, config, stop, tasks, schemas, old)


if __name__ == "__main__":
    print(encode(run(Path(__file__).resolve().parents[1])))
