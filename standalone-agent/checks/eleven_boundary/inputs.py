"""A fixed set of small valid combinations independent of JS behavior."""
from __future__ import annotations

from itertools import product
from checks.eleven_extra.fresh import fresh
from checks.engineering.ledger import check
from discovery.record import encode, digest


def strings(name):
    if name == "path":
        pieces = ["a", "b.x", ".", "..", "有 空格", "..."]
        for v in product(
            ["", "/", "//", "///"],
            pieces,
            ["/", "//", "///"],
            pieces,
            ["", "/", "/..", "/./", "//z"],
        ):
            yield "".join(v)
    elif name == "lines":
        breaks = [
            "\n",
            "\r",
            "\r\n",
            "\v",
            "\f",
            "\x1c",
            "\x1d",
            "\x1e",
            "\x85",
            "\u2028",
            "\u2029",
        ]
        for a, b, middle, end in product(breaks, breaks, ["", "q", "Q\t"], ["", "end", "\r\n"]):
            yield "α" + a + middle + b + end
    elif name == "indent":
        padding = ["", " ", "  ", "\t", " \t", "\t ", "        ", " \t  "]
        for a, b, c, t in product(padding, padding, padding, ["", "R", "R \t"]):
            yield a + "M\n" + b + t + "\n" + c + "A\tX\n"
    elif name == "query":
        pairs = [
            "x=foo",
            "i=++%2B",
            "B=",
            "flag",
            "x=%E2%82%AC",
            "x=a=b",
            "+=%26%3D",
            "q%20z=1",
            "a",
            "=x",
            "a=%25",
            "%2B=x%2By",
            "b=%F0%9F%98%8A",
            "π=中",
            "empty",
            "",
        ]
        for a, b, c in product(pairs, pairs, ["a=1", "", "z&z=", "q=++"]):
            yield "&".join([a, b, c])
    elif name == "csv":
        fields = [
            "",
            " ",
            " a",
            "  b",
            "alpha",
            r"u\z",
            r"c\,d",
            r"\\f",
            '"foo,bar"',
            '""',
            '"t""t"',
            r'"t\,v"',
            '"  a"',
            " x y ",
            "中",
            "\tx",
        ]
        for a, b, c in product(fields, fields, ["q", "", r'"r\\v"', '"z""q"']):
            yield ",".join([a, b, c])
    elif name == "tabs":
        for label, amount, mid, end in product(
            ["a", "😀", "界", "e\u0301"],
            range(1, 11),
            ["\t", "\t\t", "\r", "\n", "\v", "\r\n"],
            ["a\t", "中\tQ", "🙂\t\n", " \tX"],
        ):
            yield label * amount + mid + end
    elif name == "fold":
        letters = [
            "ά",
            "ᾼ",
            "Σ",
            "ß",
            "ẞ",
            "K",
            "㎏",
            "℉",
            "①",
            "Å",
            "İ",
            "µ",
            "Σς",
            "ǰ",
            "ﬃ",
            "Ａ",
            "Ӑ",
            "Ñ",
            "Ꭰ",
            "ℤ",
            "ſ",
        ]
        for a, b, c in product(letters, ["", "\u0300", "\u1ab0", "\u05b0", " ", "\ufe0f"], letters):
            yield a + b + c
    elif name == "title":
        for a, b, c in product(
            ["cat", "X", "A1", "2b", "'T", "D-", "it'S", "a_b"],
            ["'", "-", "/", "  ", "7", "\t", "\n", "\v", "J", "&"],
            ["hello", "WO2rd", "IT", "a'b", "B.1A", "a_B", " two "],
        ):
            yield a + b + c
    elif name == "decimal":
        for sign, whole, frac in product(
            ["", "-", "+"],
            ["0", "00", "0002", "9", "37", "125", "10000000000001", "999999999999999999"],
            [
                "0",
                "00",
                "001",
                "005",
                "015",
                "045",
                "0450",
                "04501",
                "0500",
                "505",
                "995",
                "999",
                "000005",
                "500",
            ],
        ):
            yield sign + whole + "." + frac
    elif name == "ext":
        for parent, prefix, stem, suffix in product(
            ["", "/home/", "x.y/", "../v2//"],
            ["", ".", "..", "..."],
            ["tmp", "á", "a.b", "v..0", ".cfg"],
            ["", ".", ".a", "..c", ".tar.xz", ".x.", "...txt", ".tar..gz"],
        ):
            yield parent + prefix + stem + suffix
    else:
        raise ValueError(name)


def candidates(name):
    if name == "glob":
        for lead, tail, pattern in product(
            ["a", "A", "B", ".", "ab", "a.", "Z", ".B", "ba"],
            ["a", "B", "b", "Z", ".txt", "aB"],
            [
                "?*",
                "[ab]*",
                "*[aB]",
                "*b*",
                "*B",
                "a?",
                "*?b",
                "[ba]?",
                "[aB][ab]",
                "*.TXT",
                ".*",
                "z*",
                "**a*",
                "??",
            ],
        ):
            yield dict(s=lead + tail, pattern=pattern)
    elif name == "bisect":
        for n, k, r, delta in product(
            [-(2**35), -253, -1, 0, 14, 398, 2**35],
            [0, 1, 2, 5, 12],
            [0, 1, 3, 7],
            [-3, -2, -1, 0, 1, 2, 3],
        ):
            yield dict(items=[n - 2] * r + [n] * k + [n + 2] * r, key=n + delta)
    else:
        for s in strings(name):
            yield dict(s=s)


def panel(d):
    previous = {encode(x) for x in d.public + d.menu + d.holdout + tuple(fresh(d))}
    pool = {encode(x): x for x in candidates(d.name) if not x.get("s", "").startswith("K11")}
    eligible = [v for k, v in pool.items() if k not in previous]
    ordered = sorted(eligible, key=lambda x: digest(["extended-11-v1", d.name, x]))
    check(len(ordered) >= 256, "not enough new inputs " + d.name)
    return ordered[:256]
