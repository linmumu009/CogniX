"""Independent scenarios outside both the public examples and the agent's probe space."""
from __future__ import annotations
from itertools import product
from functools import lru_cache
import json
from discovery.record import encode
from premise_agent.domain import accepts
from .sources import HERE, IDS
from .tickets import CASES
from .calibrate import outputs, write


def inputs(h):
    choices = {
        "bea6028": [
            (v, i, b)
            for (v, i), b in product(
                [
                    ("4.6.0-red.sky.9.11", "red.sky"),
                    ("4.6.0-red.sky.9.11", "red.sky.9"),
                    ("4.6.0-red.sky.test", "red.sky"),
                    ("4.6.0-red.skylark.8", "red.sky"),
                    ("4.6.0-red.sky.1", "red"),
                    ("4.6.0-red.sky", "red.sky"),
                    ("4.6.0", "red.sky"),
                    ("4.6.0-rc.3", "rc"),
                ],
                [0, 1],
            )
        ],
        "9c8692a": [
            (r, v, flag)
            for (r, v), flag in product(
                [
                    ("~6.7.x", "6.7.0-beta.3"),
                    ("~6.7", "6.8.0-a"),
                    ("~6", "6.0.0-pre"),
                    ("~6.x", "6.0.0-0"),
                    ("~6.7.0", "6.7.0-rc"),
                    ("~6.7.1-alpha", "6.7.1-0"),
                    ("6.7.x", "6.7.0-next"),
                    ("~0.1", "0.1.0-preview.1"),
                ],
                [False, True],
            )
        ],
        "a7ab13a": list(
            product(
                ["pkg3.4.7.9-rc.4+abc.7", "v3-beta.2+foo.4/9", "x6+sha.55", "v20.4.1-rc.9.7.zip"],
                [False, True],
                [False, True],
            )
        ),
        "5f3ca13": [
            (a, b, f)
            for (a, b), f in product(
                [
                    ("^5.7.0-rc.3", "^5.7.0-rc.1"),
                    ("^5.7.0-rc.1", "^5.7.0-rc.3"),
                    (">=5.7.0-beta.2 <6", ">=5.7.0-beta.1 <6"),
                    ("<=5.7.0-rc.1", "<=5.7.0-rc.2"),
                    ("<=5.7.0-rc.3", "<=5.7.0-rc.2"),
                    ("^5.7.0-beta.3", "^5.6.0-beta.2"),
                    (">7.0.0 <4.0.0", "^5.1.0"),
                    ("~5.8.1", "^5.8.0"),
                ],
                [False, True],
            )
        ],
        "bec0354": list(
            product(
                [[-4, 2, 3, 8], [0, 1, 2], [2, 3, 4], [7, 8]],
                [[-1, 7], [2, 3]],
                [[3, 2, 0, 8]],
                [False, True],
            )
        ),
        "cdd37e4": list(
            product(
                ["freedmanDiaconis", "scott", "sturges"],
                [[None, "x"], [8, 8, 8, 8, 8], [9, 9, 9, 9, 20], [3, 8, 9, 12, 13], [3, None]],
                [-2],
                [20],
            )
        )
        + [("sturges", [7, 7, 7, 7, 7, 7, 7], 0, 7)],
        "2e7ffcc": list(
            product(
                ["quantile", "quantileSorted", "quantileIndex"],
                [[7, 1, 6, 5]],
                ["xyz", None, 0.25, 2.5],
                [[]],
            )
        )
        + [
            ("quickselect", [5, 4, 2, 1], k, b)
            for k, b in [(-0.5, []), (4, []), ("n", []), (1, [2, 3])]
        ],
        "4e126a7": list(
            product(["object", "asc", "accessor", "desc"], [[1, 2, 2, 6, 10]], [-3, 2, 5, 11])
        ),
        "73413b9": list(
            product(
                [".4~e", ".5~g", ".4e", "~r"], ["7.3169e+10", "1.23e-20", "-3.8417e-10", "63.020"]
            )
        ),
        "6522f86": list(
            product(["no", "? ?"], ["<9.1f", "^10.3g"], ["missing", "nan", "invalid", "2.7"])
        ),
        "932d0c1": list(product([".3r", "s", ".3s"], ["0", "Infinity", "NaN", "124"], [500000]))
        + [
            ("precisionFixed", "0", 100),
            ("precisionPrefix", "0", 8),
            ("precisionRound", "0", 8),
            ("precisionRound", "0.25", 8),
        ],
        "228409f": list(
            product(["+.1f", " .1f", "(.1f", "+.1%"], ["-0", "-0.0008", "0.0008", "-2.72"])
        ),
        "5c8f6e6": list(
            product(["zero", "undefined", "null", "false", "object", "error", "ok"], [2, 6], [8])
        )
        + [("ok", 1, -4), ("object", 9, -10)],
        "e31ee01": [
            (k, a, b, c)
            for k, (a, b), c in product(
                ["Map", "Set"],
                [("ccm", "cmm"), ("acd", "dca"), ("dd", "de"), ("DdZ", "zDd")],
                [True, False],
            )
        ],
        "f64d990": [
            (s, v, a, b)
            for s, (v, a, b) in product(
                [False, True],
                [
                    ("ocean", 5, 0),
                    ("ocean", -1, 5),
                    ("ocean", 0, 5),
                    ("ocean", -1, 0),
                    ("p", 0, 1),
                    ("p", 1, -1),
                    ("xy", 2, -1),
                    ("xy", 0, -3),
                ],
            )
        ],
        "f6fd605": list(product([4, 7, 10, 17], [False, True], [False, True])),
    }
    b = CASES[h]
    exposed = set(encode(x) for x in b.legacy + [x for _, rows in b.steps for x in rows])
    result = [dict(zip(b.surface.spec["properties"], v, strict=True)) for v in choices[h]]
    if len(set(map(encode, result))) != 16 or any(
        encode(x) in exposed or accepts(b.surface.spec, x) for x in result
    ):
        raise ValueError("reserve overlap " + h)
    return result


@lru_cache(maxsize=1)
def labels():
    return json.loads((HERE / "reserve.json").read_bytes())


def build():
    from integrated_agent.runtime import Runtime

    r = Runtime()
    data = {}
    for h in IDS:
        points = inputs(h)
        answer = outputs(r, h, True, points)
        if any("error" in row for row in answer):
            raise ValueError((h, answer))
        data[h] = answer
    write("reserve.json", data)


if __name__ == "__main__":
    build()
