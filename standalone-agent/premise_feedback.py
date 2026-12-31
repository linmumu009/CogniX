"""Derive experiments from characters observed only in outputs. No vendor access here."""

from collections import defaultdict
from discovery.record import encode, digest
from premise_agent.domain import walk, accepts, edit, path_text


def candidates(job, *, novel=True):
    """Insert an observed output character at each code-point boundary of one input leaf."""
    observed = set()
    source = defaultdict(set)
    seen = set(map(encode, job.points()))
    for n, call in enumerate(job.calls):
        for _, v in walk(call["input"]):
            if isinstance(v, str):
                observed.update(v)
        for _, v in walk(call["output"]):
            if isinstance(v, str):
                for c in v:
                    source[c].add(n)
    alphabet = sorted(c for c in source if (c not in observed) == novel)
    for i, x in enumerate(job.points()):
        for path, value in walk(x):
            if not isinstance(value, str) or not path:
                continue
            for symbol in alphabet:
                for boundary in range(len(value) + 1):
                    z = edit(x, path, value[:boundary] + symbol + value[boundary:])
                    key = encode(z)
                    if key in seen or not accepts(job.spec, z):
                        continue
                    seen.add(key)
                    yield {
                        "control": i,
                        "output_examples": sorted(source[symbol]),
                        "symbol": symbol,
                        "at": boundary,
                        "path": path_text(path),
                        "input": z,
                    }


def ordered(options, seed=0):
    return sorted(range(len(options)), key=lambda i: digest([seed, options[i]["input"]]))
