"""One deployment. Identical proposals and public facts can be shared by several policies."""
from __future__ import annotations
from dataclasses import asdict
from discovery.record import digest
from .loop import investigate
from .proposals import request
from .work import Bench, bodies


class Session:
    def __init__(self, task, initial, *, parallel=True, runtime=None):
        self.task = task
        self.drafts = bodies(initial)
        self.bench = Bench(task, runtime)
        self.slate = self.bench.predict(self.drafts, parallel=parallel)
        self.forecast_cells = self.bench.cells

    def snapshot(self):
        return dict(
            task=self.task.binding(),
            slate=[asdict(f) for f in self.slate],
            forecast_cells=self.forecast_cells,
        )

    def run(self, policy, budget, lookup, folder, *, repair=None, cut="", emit=None):
        if self.bench.binding != self.task.binding():
            raise ValueError("changed reference")
        decision = investigate(self.task, self.slate, policy, budget, lookup, self.bench.read, emit)
        chosen = decision["chosen"]
        evidence = decision["evidence"]
        row = dict(decision=decision, repair=None, delivery=None)
        if not chosen and not decision["held"] and self.drafts and repair is not None:
            q = request(self.task, self.drafts, evidence)
            reply = repair(q)
            candidates = bodies(reply)
            chosen, checks = self.bench.choose_repair(
                candidates, evidence, {f.version for f in self.slate}
            )
            row["repair"] = dict(request=digest(q), response=digest(reply), checks=checks)
        if chosen is not None:
            row["delivery"] = self.bench.deliver(folder, chosen, evidence, cut)
        row["version"] = chosen
        return row
