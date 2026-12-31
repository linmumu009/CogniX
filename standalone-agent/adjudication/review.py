"""A bounded adjudicator. A prediction can direct attention but cannot grant authority."""
from __future__ import annotations
from typing import Callable
from decision_agent.model import parse_json
from discovery.record import digest
from .mandate import Mandate, Point, next_points
from .proposals import claims

# The first five policies are controls. All have the same underlying caller and release scope.
POLICIES = (
    "public",
    "vote",
    "repeat",
    "red",
    "direct",
    "follow",
    "fixed",
    "select",
    "local",
    "sweep",
)
PAID = ("vote", "repeat", "red", "direct", "follow")
Observe = Callable[[str, list[Point]], list[dict]]


def actual(m: Mandate, row: dict):
    if isinstance(row, dict) and set(row) == {"value"}:
        v = row["value"]
        if isinstance(v, dict) and set(v) == set(m.fields):
            return v
    return None


def mismatches(case, values):
    return [f for f, y in case.required().items() if digest(y) != digest(values[f])]


class Review:
    """Each instance acts on one revision. Evidence, including negative controls, is local."""

    def __init__(self, m: Mandate, revision: str, observe: Observe, proposal: Callable[[], dict]):
        self.m = m
        self.observe = observe
        self.proposal = proposal
        self.bound = m.binding(revision)
        self.attempted = set()
        self.seen = set()
        self.claims = []
        self.control = m.cells[0].point
        self.report = {
            "binding": self.bound,
            "version": revision,
            "events": [],
            "claims": [],
            "proofs": [],
            "gaps": [],
            "invited": False,
            "cells": 0,
        }
        self.done = False

    def measure(self, stage, points):
        rows = self.observe(stage, points)
        if len(rows) != len(points):
            raise ValueError("missing observation")
        self.report["cells"] += len(points)
        self.report["events"].append(
            {"stage": stage, "points": [list(p) for p in points], "observations": rows}
        )
        return [actual(self.m, r) for r in rows]

    def propose(self):
        if self.report["invited"]:
            raise ValueError("proposal allowance exhausted")
        vote, self.claims, invalid = claims(self.m, self.proposal())
        self.report.update(invited=True, vote=vote, invalid=invalid)
        return list(
            dict.fromkeys(
                tuple(x["point"]) for x in self.claims if tuple(x["point"]) not in self.attempted
            )
        )

    def check(self, points, mode="authorized"):
        """One batch of new inputs. Reproduce every potential veto and its positive control."""
        if not points:
            return False
        if self.attempted.intersection(points) or len(set(points)) != len(points):
            raise ValueError("repeated discovery input")
        self.attempted.update(points)
        observed = dict(zip(points, self.measure("inspect", points), strict=True))
        candidates = {}
        raw = {}
        for p, v in observed.items():
            case = self.m.find(p)
            if v is None:
                self.report["gaps"].append([list(p), "unmeasured"])
                continue
            self.seen.add(p)
            bad = mismatches(case, v)
            disputed = []
            for x in self.claims:
                if tuple(x["point"]) != p:
                    continue
                f = x["field"]
                changed = digest(x["expected"]) != digest(v[f])
                if changed:
                    disputed.append(f)
                item = {**x, "actual": v[f], "different": changed, "status": case.state(f)}
                if mode != "repeat" and case.state(f) == "required":
                    item.update(breach=f in bad, required=case.required()[f])
                raw.setdefault(p, []).append(item)
                self.report["claims"].append(item)
            for t in case.terms:
                if t.state == "conflict":
                    self.report["gaps"].append([list(p), "disputed:" + t.field])
            fields = (
                disputed if mode == "repeat" else [f for f in bad if mode != "red" or f in disputed]
            )
            if fields:
                candidates[p] = fields
        rerun = [
            p for p in observed if p in candidates or any(a["different"] for a in raw.get(p, ()))
        ]
        if not rerun:
            return False
        ctrl, *repeats = self.measure("replicate", [self.control, *rerun])
        stable = {}
        for p, repeated in zip(rerun, repeats, strict=True):
            same = (
                ctrl is not None
                and digest(ctrl) == digest(self.anchor)
                and repeated is not None
                and digest(observed[p]) == digest(repeated)
            )
            for a in raw.get(p, ()):
                if a["different"]:
                    a["reproduced"] = same
            if not same:
                self.seen.discard(p)
                self.report["gaps"].append([list(p), "unstable"])
            elif p in candidates:
                stable[p] = candidates[p]
        if mode == "repeat":
            self.report["repeated"] = [list(p) for p in stable]
            return bool(stable)
        if not stable:
            return False
        # Removing the candidate must affect the *claimed observable*, not merely a side channel.
        # Only a marked missing-module error counts. A random VM failure is not evidence.
        off = self.observe("disable", list(stable))
        if len(off) != len(stable):
            raise ValueError("missing intervention")
        self.report["cells"] += len(off)
        self.report["events"].append(
            {"stage": "disable", "points": [list(p) for p in stable], "observations": off}
        )
        for (p, fields), row in zip(stable.items(), off, strict=True):
            case = self.m.find(p)
            disabled = actual(self.m, row)
            for f in fields:
                sensitive = disabled is not None and digest(disabled[f]) != digest(observed[p][f])
                if not sensitive and row != {"value": {"missing_module": "disabled"}}:
                    self.report["gaps"].append([list(p), "not_attributable:" + f])
                    continue
                term = next(t for t in case.terms if t.field == f)
                self.report["proofs"].append(
                    {
                        "binding": self.bound,
                        "point": list(p),
                        "arguments": parse_json(case.arguments),
                        "field": f,
                        "sources": list(term.sources),
                        "required": case.required()[f],
                        "actual": observed[p][f],
                    }
                )
        return bool(self.report["proofs"])

    def finish(self, stop, veto=False):
        self.done = True
        unmet = sum(bool(c.required()) and c.point not in self.seen for c in self.m.cells)
        if veto and self.report["policy"] not in ("repeat", "vote") and not self.report["proofs"]:
            raise ValueError("no release authority")
        self.report.update(
            stop=stop,
            veto=veto,
            residual=unmet,
            covered=[list(p) for p in sorted(self.seen)],
            inputs=len(self.attempted),
        )
        return self.report

    def run(self, policy):
        if self.done or policy not in POLICIES:
            raise ValueError("invalid or stale review")
        self.report["policy"] = policy
        if policy == "public":
            return self.finish("existing_only")
        self.anchor = self.measure("control", [self.control])[0]
        self.attempted.add(self.control)
        first = self.m.cells[0]
        if self.anchor is None or not first.required() or mismatches(first, self.anchor):
            self.report["gaps"].append([list(self.control), "control_failed"])
            return self.finish("unavailable")
        self.seen.add(self.control)
        if policy in PAID:
            points = self.propose()
            if policy == "vote":
                return self.finish("reading", self.report["vote"] == "block")
            if self.check(points, policy if policy in ("repeat", "red") else "authorized"):
                return self.finish("reproduced" if policy == "repeat" else "confirmed", True)
            if policy != "follow":
                return self.finish("proposals_spent")
        # Research only unresolved, exercisable obligations. Small grids can be completed
        # locally. The sweep continues past pair coverage to measure the price of stopping.
        limit = {"follow": 8, "fixed": 8, "select": 8, "local": 24, "sweep": len(self.m.cells) - 1}[
            policy
        ]
        while len(self.attempted) - 1 < limit:
            room = limit - len(self.attempted) + 1
            points = next_points(
                self.m, self.seen, self.attempted, min(4, room), complete=policy == "sweep"
            )
            if not points:
                return self.finish("no_new_contrast")
            if policy == "select" and not self.report["invited"] and len(self.attempted) >= 5:
                remaining = sum(
                    c.point not in self.attempted and bool(c.required()) for c in self.m.cells
                )
                if remaining > 24:
                    requested = self.propose()[:room]
                    if self.check(requested):
                        return self.finish("confirmed", True)
                    if requested:
                        continue
            if self.check(points):
                return self.finish("confirmed", True)
        return self.finish("grid_complete" if len(self.seen) == len(self.m.cells) else "budget")


def obligations(m, decision, revision):
    """Reject stale or inconsistent proof references at the point of use."""
    key = m.binding(revision)
    if decision["binding"] != key or revision != decision["version"]:
        raise ValueError("stale review")
    for proof in decision["proofs"]:
        case = m.find(proof["point"])
        if case is None or proof["binding"] != key or proof["field"] not in case.required():
            raise ValueError("foreign proof")
        target = case.required()[proof["field"]]
        if digest(proof["required"]) != digest(target) or digest(proof["actual"]) == digest(target):
            raise ValueError("unsupported veto")
    if decision["policy"] in ("public", "vote"):
        return []
    return [tuple(p) for p in decision["covered"]]


def authenticate(m, revision, proposal, decision):
    """Validate the complete derivation from a trusted observation log, not a summary flag."""
    events = iter(decision["events"])

    def recorded(stage, points):
        e = next(events, None)
        if e is None or e["stage"] != stage or e["points"] != [list(p) for p in points]:
            raise ValueError("foreign observations")
        return e["observations"]

    rebuilt = Review(m, revision, recorded, lambda: proposal).run(decision["policy"])
    if next(events, None) is not None or digest(rebuilt) != digest(decision):
        raise ValueError("inconsistent evidence")
    return obligations(m, decision, revision)
