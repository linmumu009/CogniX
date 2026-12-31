"""Versioned instruments. A receipt is reusable only for an identical materialized experiment."""
from __future__ import annotations
from time import perf_counter_ns

from checks.engineering.ledger import check
from discovery.record import digest
from engineering.runner import run_tests
from engineering.workspace import revision
from responsibility.lab import Change, worker
from .callers import link, imports
from .source import EDIT
from .tickets import get

MISSING = {EDIT: "throw new Error('DISABLED_REVIEW_MODULE');"}


def instrument(body):
    return (
        "try {\n" + body + "\n} catch(e) {"
        "if(e && e.message==='DISABLED_REVIEW_MODULE')return JSON.stringify({missing_module:'disabled'});throw e;}"
    )


def batches(k, files, points, disabled=False, engine=None):
    """Fresh QuickJS for each input. Never run code supplied in a prediction."""
    t = get(k)
    contents = link(k, MISSING if disabled else files)
    c = Change(t.mandate.task, contents, contents, t.public)
    run = engine.observe if engine else worker
    out = []
    for j in range(0, len(points), 24):
        jobs = [(0, instrument(t.body(p)) if disabled else t.body(p)) for p in points[j : j + 24]]
        out.extend(run(c, jobs))
    check(len(out) == len(points), "missing cells")
    return out


def changed(k, t):
    return digest([revision(imports(k)), t.public, t.program, t.output]) != t.mandate.scope


class Bench:
    """Cache identical batches across paired arms, charge the initial duration to each consumer."""

    def __init__(self, k, engine=None, timing=None):
        self.key = k
        self.ticket = get(k)
        check(not changed(k, self.ticket), "caller or acceptance changed")
        self.engine = engine
        self.timing = timing
        self.actions = []
        self.jobs = {}
        self.cache = {}
        self.costs = {}
        self.logs = {}

    def begin(self, name):
        check(name not in self.costs, "duplicate step")
        self.actions = []
        self.label = name

    def end(self):
        refs = self.actions
        self.costs[self.label] = {
            "jobs": refs,
            "us": sum(self.logs[x]["us"] for x in refs),
            "cells": sum(self.logs[x]["cells"] for x in refs),
        }
        self.actions = []

    def record(self, key, size, fn):
        fingerprint = digest(key)
        if fingerprint not in self.jobs:
            index = str(len(self.jobs))
            self.jobs[fingerprint] = index
            at = perf_counter_ns()
            out = fn()
            us = (
                (perf_counter_ns() - at) // 1000
                if self.timing is None
                else self.timing[index]["us"]
            )
            check(type(us) is int and us >= 0, "invalid duration")
            self.logs[index] = {"key": fingerprint, "cells": size, "us": us, "out": digest(out)}
            self.cache[index] = out
        i = self.jobs[fingerprint]
        self.actions.append(i)
        return self.cache[i]

    def public(self, files):
        run = self.engine.cases if self.engine else run_tests
        t = self.ticket
        return self.record(
            [t.mandate.binding(revision(files)), "accept"],
            len(t.public),
            lambda: run(link(self.key, files), t.public),
        )

    def observer(self, files):
        bound = self.ticket.mandate.binding(revision(files))

        def observe(stage, points):
            check(self.ticket.mandate.binding(revision(files)) == bound, "revision changed")
            return self.record(
                [bound, stage, points],
                len(points),
                lambda: batches(self.key, files, points, stage == "disable", self.engine),
            )

        return observe
