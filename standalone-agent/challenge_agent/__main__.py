"""An offline workflow with optional, explicitly authorized extra test cases."""
from argparse import ArgumentParser
from discovery.record import load, save, encode
from pathlib import Path
from deliberation.loop import Task, Offer
from deliberation.work import Bench
from .agent import follow


def main():
    p = ArgumentParser()
    p.add_argument("job", type=Path)
    p.add_argument("--out", required=True, type=Path)
    args = p.parse_args()
    job = load(args.job)
    task = Task(
        job["text"],
        tuple(job["public"]),
        tuple(Offer(r["input"], r["cost"]) for r in job["questions"]),
        job["source"],
    )
    base = {encode(r["input"]): r["output"] for r in task.public + tuple(job["questions"])}

    def lookup(x):
        return task.source, base[encode(x)]

    more = None
    if "extension" in job:
        grant = job["extension"]
        approved = {encode(r["input"]): r["output"] for r in grant["allowed"]}
        if set(approved) & set(base) or len(approved) != len(grant["allowed"]):
            raise ValueError("overlapping extension")

        def extra(x):
            return (task.source, approved[encode(x)]) if encode(x) in approved else lookup(x)

        more = (grant["field"], grant.get("prefix", ""), lambda x: encode(x) in approved, extra)
    args.out.mkdir(parents=True, exist_ok=False)

    def emit(kind, row):
        with (args.out / "steps.jsonl").open("a", encoding="utf8") as f:
            f.write(encode(dict(event=kind, record=row)) + "\n")

    bench = Bench(task)
    slate = bench.predict(job["drafts"])
    result = follow(
        task,
        job["drafts"],
        slate,
        lookup,
        args.out,
        runtime=bench.rt,
        budget=job["budget"],
        extension=more,
        emit=emit,
    )
    save(args.out / "result.json", result)
    print("spent", result["spent"], "observations", len(result["acquired"]))
    if result["delivery"] and result["delivery"]["submitted"]:
        print("verified on observed calls", args.out / "src-copy" / "port.js")
    else:
        print("no verified delivery")
        raise SystemExit(1)


if __name__ == "__main__":
    main()
