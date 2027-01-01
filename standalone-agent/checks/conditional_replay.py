"""Post-hoc intervention, not a transcript of model authorization."""
from pathlib import Path
from tempfile import TemporaryDirectory

from checks.engineering.ledger import check
from checks.twelve.__main__ import replay
from checks.twelve.score import GRADES
from checks.twelve.tasks import setup
from discovery.record import digest, load
from model_agent.conditional import ConditionalAgent


def simulate(record):
    grades = load(GRADES)
    check(grades["record"] == digest(record), "different pilot")
    reads = 0
    tokens = 0
    for row, scored in zip(record["rows"], grades["rows"], strict=True):
        first = row["calls"][0]["reply"]
        plan = first["plan"]
        check(plan["op"] == "probe" and plan["alternative"], "expected an actual pair")
        simulated = dict(plan, op="resolve")
        with TemporaryDirectory() as tmp:
            agent = ConditionalAgent(*setup(row["name"]), Path(tmp) / "run")
            result = agent.run(lambda q: {"plan": simulated}, 1)
        chosen = result["delivery"]["version"] if result["submitted"] else None
        check(row["name"] == scored["name"] and chosen == scored["versions"]["final"]
              and result["reason"] == row["result"]["reason"], "different delivery")
        reads += result["lookups"]
        tokens += first["total_tokens"]
        print(row["name"], result["reason"], result["lookups"], "reads")
    print("hypothetical only", len(record["rows"]), "first proposals,", reads,
          "reads,", tokens, "historical first-turn tokens, 0 new model requests")


if __name__ == "__main__":
    simulate(replay())
