"""End-to-end CLI transport check. No external model, credentials or user content."""

from __future__ import annotations

import sys

from .native import CLIENTS, run
from .wire import Data, encode, gateway


def exercise(client: str) -> None:
    events = []

    def handler(tag: str, body: Data) -> Data:
        if tag == "measure":
            if body != {"plan": "[1,2]"}:
                raise ValueError("wrong input")
            events.append("probe")
            return {"reading": [47, 13]}
        if not events:
            events.append("proposed")
            return {"plan": "[1,2]"}
        if events == ["proposed", "probe"] and "47" in encode(body) and "13" in encode(body):
            events.append("observed")
            return {"text": "[47,13]"}
        raise ValueError("unexpected request")

    with gateway(handler, debug=True) as (port, key):
        status, answer = run(
            client,
            "Use the bench probe once with plan [1,2], then report only the reading array.",
            port,
            key,
            45,
            True,
        )
    print("RESULT", client, events, status, flush=True)
    if events != ["proposed", "probe", "observed"] or status != 0 or answer != "[47,13]":
        raise ValueError(client + " transport failed")


if __name__ == "__main__":
    failed = []
    for name in sys.argv[1:] or CLIENTS:
        try:
            exercise(name)
        except Exception as exc:
            print(name, type(exc).__name__, str(exc)[:250])
            failed.append(name)
    sys.exit(int(bool(failed)))
