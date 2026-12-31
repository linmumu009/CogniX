"""Measurements in separate disposable runtimes. No predictions reach this module."""

from __future__ import annotations

from dataclasses import dataclass

from discovery.record import digest, encode
from engineering.workspace import revision
from responsibility.lab import worker, Change
from .domain import Job, accepts

MODULE = "run.js"
DISABLED = "throw new Error('NO_DELIVERY_MODULE');"


def program(x):
    return (
        "const arg=JSON.parse("
        + encode(encode(x))
        + ");"
        + """
    const stringify=JSON.stringify;
    const initial=stringify(arg)
    let fn
    try{fn=load("run.js")}catch(e){
        if(e.message==="NO_DELIVERY_MODULE")return stringify({disabled:true})
        return stringify({fault:"load"})
    }
    let value
    try{value=fn(arg)}catch{return stringify({fault:"throw"})}
    try{
      if(stringify(arg)!==initial)return stringify({fault:"mutated"})
      if(value===undefined||typeof value?.then==='function')return stringify({fault:"invalid"})
      return stringify({output:value},(k,v)=>{
        if(v===undefined||typeof v==="function"||typeof v==="symbol"||
            (typeof v==="number"&&!Number.isFinite(v)))throw Error()
        return v
      })
    }catch{return stringify({fault:"invalid"})}
    """
    )


def batch(files, inputs, engine=None, stage="read"):
    if engine:
        engine.stage = stage
    # Only one revision appears in a worker. The target never has a handle to the reference.
    c = Change("read", files, files, {})
    execute = engine.observe if engine else worker
    return [
        r
        for i in range(0, len(inputs), 24)
        for r in execute(c, [(0, program(p)) for p in inputs[i : i + 24]])
    ]


def legal_result(cell):
    return set(cell) == {"value"} and set(cell["value"]) == {"output"}


def compare(want, got):
    if (
        not legal_result(want)
        or "value" not in got
        or set(got["value"]) not in ({"output"}, {"fault"})
    ):
        return "unknown"
    return "same" if encode(want) == encode(got) else "different"


@dataclass(frozen=True)
class Bench:
    job: Job
    spec_runner: dict
    engine: object = None

    def check(self):
        announced = digest(
            ["return-and-preserve-argument-v1", self.job.spec, self.job.legacy, self.spec_runner]
        )
        if self.job.authority != announced or self.spec_runner[MODULE] != self.job.legacy:
            raise ValueError("producer has changed")

    def read(self, code, points, stage):
        self.check()
        if not all(accepts(self.job.spec, p) for p in points):
            raise ValueError("not a legal measurement")
        reference = batch(self.spec_runner, points, self.engine, stage + ".ref")
        actual = batch({MODULE: code}, points, self.engine, stage + ".candidate")
        return [
            {"input": x, "reference": a, "actual": b, "state": compare(a, b)}
            for x, a, b in zip(points, reference, actual, strict=True)
        ]

    def green(self, code):
        result = self.read(code, self.job.points(), "public")
        if any(
            encode(r["reference"]) != encode({"value": {"output": visible["output"]}})
            for visible, r in zip(self.job.calls, result, strict=True)
        ):
            raise ValueError("public record no longer matches the compatibility mandate")
        return result

    def certify(self, code, control, reading):
        """A claim is tied to the contract, bytes, passing control and repeated failure."""
        x = self.job.points()[control]
        y = reading["input"]
        if reading["state"] != "different" or encode(x) == encode(y):
            raise ValueError("no contrast")
        good, repeated = self.read(code, [x, y], "confirm")
        disabled = batch({MODULE: DISABLED}, [x, y], self.engine, "disabled")
        proof = {
            "job": self.job.binding(),
            "revision": revision({MODULE: code}),
            "control": good,
            "repeat": repeated,
            "disabled": disabled,
        }
        if (
            good["state"] != "same"
            or encode(good["reference"])
            != encode({"value": {"output": self.job.calls[control]["output"]}})
            or encode(reading) != encode(repeated)
            or disabled != [{"value": {"disabled": True}}] * 2
        ):
            return None
        return {"certificate": digest(proof), **proof}
