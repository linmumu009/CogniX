"""Study-owned legacy interfaces. Only the limited lookup is passed to the agent."""
from __future__ import annotations

from bisect import bisect_left, bisect_right
import csv
from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_EVEN, ROUND_HALF_UP
from fnmatch import fnmatchcase
import inspect
from pathlib import PurePosixPath
import posixpath
import re
import string
import textwrap
import unicodedata
from urllib.parse import parse_qsl

from discovery.record import digest, encode
from deliberation.loop import Task, Offer

NAMES = (
    "path",
    "lines",
    "indent",
    "query",
    "csv",
    "tabs",
    "fold",
    "glob",
    "title",
    "decimal",
    "bisect",
    "ext",
)


def reference(name, mode, x):
    """Pure adapter. Mode is fixed for one deployment and never sent in a request."""
    s = x.get("s")
    if name == "path":
        normalized = posixpath.normpath(s)
        if mode:
            normalized = "/" + normalized.lstrip("/") if normalized.startswith("/") else normalized
            if s.endswith("/") and normalized != "/":
                normalized += "/"
        return normalized
    if name == "lines":
        return re.split(r"\r\n?|\n", s) if mode else s.splitlines()
    if name == "indent":
        return inspect.cleandoc(s) if mode else textwrap.dedent(s)
    if name == "query":
        pairs = parse_qsl(s.replace("+", "%2B") if mode else s, keep_blank_values=not mode)
        return [list(pair) for pair in pairs]
    if name == "csv":
        return next(csv.reader([s], skipinitialspace=bool(mode), escapechar="\\" if mode else None))
    if name == "tabs":
        return s.expandtabs(4 if mode else 8)
    if name == "fold":
        raw = unicodedata.normalize("NFKD" if mode else "NFD", s)
        raw = raw.casefold() if mode else raw.lower()
        return "".join(c for c in raw if unicodedata.category(c) != "Mn")
    if name == "glob":
        p = x["pattern"]
        if mode:
            if s.startswith(".") and not p.startswith("."):
                return False
            return fnmatchcase(s.lower(), p.lower())
        return fnmatchcase(s, p)
    if name == "title":
        return string.capwords(s) if mode else s.title()
    if name == "decimal":
        return str(
            Decimal(s).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP if mode else ROUND_HALF_EVEN
            )
        )
    if name == "bisect":
        return (bisect_right if mode else bisect_left)(x["items"], x["key"])
    if name == "ext":
        if mode:
            return "".join(PurePosixPath(s).suffixes)
        return posixpath.splitext(s)[1]
    raise ValueError("unknown deployment")


@dataclass(frozen=True)
class Domain:
    name: str
    text: str
    public: tuple
    menu: tuple
    holdout: tuple

    def task(self, mode):
        examples = tuple(dict(input=x, output=reference(self.name, mode, x)) for x in self.public)
        ordered = sorted(self.menu, key=lambda x: (len(encode(x)), digest(x)))
        offers = tuple(Offer(p, 1 + (p in ordered[-4:])) for p in self.menu)
        # This token is opaque to the policy. No mode flag or task key in the prompt.
        token = digest(["legacy-11", self.name, mode])
        return Task(self.text, examples, offers, token)

    def lookup(self, mode):
        allowed = set(map(encode, self.public + self.menu))
        version = self.task(mode).source

        def read(point):
            if encode(point) not in allowed:
                raise ValueError("outside authorized inquiry menu")
            return version, reference(self.name, mode, point)

        return read

    def validate(self):
        a, b = self.task(0), self.task(1)
        points = self.public + self.menu + self.holdout
        if (
            tuple(map(len, (self.public, self.menu, self.holdout))) != (3, 12, 16)
            or len(set(map(encode, points))) != 31
            or encode(a.public) != encode(b.public)
            or a.offers != b.offers
        ):
            raise ValueError("invalid or overlapping examples: " + self.name)
        groups = []
        for xs in (self.menu, self.holdout):
            pairs = [(reference(self.name, 0, x), reference(self.name, 1, x)) for x in xs]
            n = sum(encode(l) != encode(r) for l, r in pairs)
            if not n or (xs is self.menu and n != 4):
                raise ValueError("no distinguishing input: " + self.name)
            groups.append(digest(pairs))
        return dict(
            issue=self.name,
            public=digest(a.public),
            interface=digest(self.text),
            menu=digest(self.menu),
            holdout=digest(self.holdout),
            expected=groups,
        )


EXTRA = {
    "path": [
        "../../p/q",
        "./z/.",
        "a//b//c",
        "a/b/../../c",
        "/etc//test/..",
        "////z/./u",
        "../d/../../y",
        "///a//b",
    ],
    "lines": [
        "first\n\nlast",
        "one\r\ntwo\r\nend",
        "\r\nok",
        "a\nb\rc",
        "\n\nvalue",
        "q\r\rz",
        " \n\t",
        "\rX\nY",
    ],
    "indent": [
        " a\n b",
        "nothing here",
        "one\ntwo",
        "   z\n   v",
        " a\n b\n c",
        "one\ntwo\n three",
        "z\n a\nb",
        "    a b",
    ],
    "query": [
        "a=1&b=2&b=3",
        "x=a%2Bb",
        "z=%3D",
        "a=b&&c=d",
        "&a=a",
        "key=two%20words",
        "=n&n=z",
        "n=%23%26",
    ],
    "csv": ["a,b,c", "a,b,,", 'z,"x,y",q', '"a","b"', '"a""b",c', "a ,b", "a,\tb", '"a b",,z'],
    "tabs": [
        "abcdefg\tx",
        "12345\t",
        "123456\t7",
        "1\n12345\t",
        "abcdef\t\rxyz",
        "start\tend",
        "x\ry\nz",
        "abcd\tefg",
    ],
    "fold": ["ŁÓDŹ", "ÅBC", "ûber", "ñandú", "שָׁ", "SS", "fiancé", "Öł"],
    "glob": [
        ("a.b", "a?b"),
        ("a.b", "*b"),
        ("xx", "??"),
        ("a+b", "a?b"),
        ("ax", "a*b"),
        ("x", "[ax]"),
        ("ab", "*a*"),
        ("A", "A"),
    ],
    "title": [
        "HTTP Server",
        "one Two",
        "URL",
        "wOrD",
        "Hello World",
        "PYTHON JS",
        "A B",
        "One TWO three",
    ],
    "decimal": ["0.195", "1.755", "9.875", "2.555", "-6.995", "-2.775", "3.255", "999.995"],
    "bisect": [
        ([2, 2, 4], 3),
        ([1, 2, 2], 0),
        ([-3, -1], -2),
        ([], 0),
        ([0, 9, 9], 5),
        ([-1, 2, 2], 3),
        ([4], 3),
        ([1, 2], -4),
    ],
    "ext": ["abc.txt", ".a", "archive", "foo.bar/baz", "./x.py", "dir/a.c", "x/...aaa", "t.x/y.z"],
}


def domain(name, text, examples, pool):
    def row(x):
        if name == "glob":
            return dict(s=x[0], pattern=x[1])
        if name == "bisect":
            return dict(items=x[0], key=x[1])
        return dict(s=x)

    xs = sorted(map(row, pool + EXTRA[name]), key=lambda x: digest(["11-v1", name, x]))
    diverse = [x for x in xs if reference(name, 0, x) != reference(name, 1, x)]
    common = [x for x in xs if x not in diverse]
    menu = sorted(common[:8] + diverse[:4], key=lambda x: digest(["offer", x]))
    return Domain(
        name,
        text,
        tuple(map(row, examples)),
        tuple(menu),
        tuple(x for x in xs if x not in menu)[:16],
    )


def domains():
    yield domain(
        "path",
        "Normalize a nonempty POSIX path x.s lexically, resolving . and .. without crossing root. Return a string. Deployments vary in handling exactly two leading slashes and a trailing slash.",
        ["/x//y/../z", "./a", "../z/."],
        [
            "//a",
            "///b",
            "a/",
            "//foo/../bar/",
            "../../a/",
            "/a/b/",
            "a/.",
            "./",
            "../",
            "/../",
            "../x/../y",
            "./x/./y/",
            "/./z/../a",
            "x/../..",
            "//",
            "//srv/share",
            "////",
            "a/../",
            "/a///b",
            "/a/../",
            "//a/b/",
            "//p/../q",
            "././",
            "a/./",
            "//../z",
            "/",
            "a//b/",
            ".././../",
        ],
    )
    yield domain(
        "lines",
        "Split x.s into a list of lines without the line separators. Some deployments have Python splitlines semantics, others use only CRLF, LF or CR and retain final empty fields.",
        ["A\nB", "cat\r\ndog", "x\ry"],
        [
            "",
            "x\n",
            "\n",
            "a\r\n",
            "\r",
            "a\n\n",
            "b\r\n\r\n",
            "\n\nc",
            "x\u2028y",
            "a\u2029",
            "x\vy",
            "x\fy",
            "a\x1cb",
            "q\x85p",
            "a\x1e",
            "one\r\ntwo\n",
            "  \r",
            "one\u2028two\nX",
            "A\x1dB",
            "x\n\rY",
            "c\r\r",
            "\nK\n",
            "\r\nz",
            "\tX",
            "\r\n",
            "a\vb\n",
            "w\x85\nZ",
            "ab\ncd\n",
        ],
    )
    yield domain(
        "indent",
        "Remove indentation from a multiline x.s. Return text. Legacy clients may follow textwrap.dedent or inspect.cleandoc including tab and blank-line handling.",
        ["  a\n  b", "name", "    x\n    y"],
        [
            "title\n  x",
            "\n    a\n    b\n",
            "\tfoo\n\tbar",
            "  aa\n    bb",
            " a\n  b\n a",
            "  \n  t\n",
            "\n\tA\n \tB",
            "   a   ",
            "\n\n  bb",
            "  x\n\n  z",
            " \n",
            "   ",
            "a\n\tb",
            "\t x\n  y",
            "a\n   b\n   c",
            "  a\n b",
            "\t\tb\n\tc",
            "a\n\n",
            "\n  X\n Y\n",
            " aa\n\n   bb\n",
            "\n\t  q\n\tz",
            "\t\n\tq",
            " a\n \n  b",
            "test\n    more\n        last",
            "a\n \t\nB",
            " hi\nhi",
            "\tfirst\n       next",
            "\n",
        ],
    )
    yield domain(
        "query",
        "Parse a URL query x.s with no leading ?. Return an ordered array of [name,value] strings, splitting on & and only the first =. Percent decode UTF-8. Preserve duplicates. Plus handling and whether to retain blank or missing values vary. No browser APIs.",
        ["a=5&b=2", "x=one%20word", "q=1&q=2"],
        [
            "x=",
            "x=+",
            "n",
            "a=2&&b",
            "r=R+D",
            "a=&b=b",
            "a=3&b=+2",
            "q=a+b%2Bc",
            "=v",
            "=",
            "c%2Bd=ok",
            "a+b=c+d",
            "v=%26%3D",
            "x=%E4%B8%AD",
            "a=b=c",
            "z=4&z=&z=5",
            "q&k=6",
            "&",
            "f= &g=+",
            "a=1&k=",
            "x==",
            "k=3+4&k=2",
            "empty=&name",
            "x=%2B+",
            "a=%20",
            "b=%2F&b",
            "a+b=",
            "m=n+o+p",
        ],
    )
    yield domain(
        "csv",
        "Read one nonempty CSV line x.s into a list of field strings. Comma delimiter, double-quote quoting with doubled quotes, Python csv reader conventions. Initial space skipping and backslash escaping may be on or off.",
        ["a,b", "a,,b", '"a,b",c'],
        [
            r"a\,b,c",
            "a, b",
            " a ,c",
            'a, "b,c"',
            r"x\\y,z",
            r"a,b\c",
            " , ,",
            "a,  b,  c",
            '"X""Y",z',
            "a , b ",
            r"a\,b\,c",
            "  x,y",
            '"quoted",  x',
            r"one,\two",
            '"",, ',
            r"\\",
            r'"\t",b',
            r'X, "a,b", Z',
            "x, \ty",
            r"\a,b",
            r"abc\\,q",
            r"x, y\,z",
            " ,1,2,3",
            "a,b,",
            r"\,",
            "  ,  , ",
            'a,"one, two", three',
            r'p,"xy\,z"',
        ],
    )
    yield domain(
        "tabs",
        "Replace every tab in x.s by spaces up to the next tab stop. Follow Python expandtabs, reset after CR or LF. Stop width is deployment-specific. Preserve other characters.",
        ["ab", "A\nB", "x\ry"],
        [
            "\t",
            "A\tb",
            "ab\t",
            "abcd\txy",
            "abcdefg\t",
            "12345678\t",
            "\t\t",
            "a\t\tb",
            "x\n\tb",
            "xx\r\tx",
            "aa\r\nb\tz",
            "A\tB\tC",
            "abc\tdef\t",
            "\t1\t2",
            "xx\tyy\tzz",
            " a\t z",
            "  \t",
            "    \t",
            "       \t",
            "0123456789\t",
            "a\rb\tc",
            "ab\ncd\t",
            "\ta\nb\t",
            "\t\r\t",
            "🙂\t",
            "😀😀\tx",
            "k\tm\nn\to",
            "\t \t ",
        ],
    )
    yield domain(
        "fold",
        "Build a search key from x.s by Unicode decomposition, case normalization and removing nonspacing marks. Deployments vary between canonical and compatibility decomposition and simple lowercasing versus case folding. Preserve whitespace.",
        ["Àbc", "Cafe\u0301", "İST"],
        [
            "Straße",
            "Ｍix",
            "ﬂoor",
            "ﬁ",
            "kg²",
            "Ⓐ",
            "Łódź",
            "aßB",
            "ẞ",
            "a\u0308",
            "ℌello",
            "Roman Ⅳ",
            "⑴",
            "µm",
            "ΤΕΛΟΣ",
            "ñ",
            "ẛ",
            "１２",
            "a\u00a0b",
            "㍿",
            "Σςσ",
            "ø",
            "ǅ",
            "𝟙+𝟚",
            "ﬁancée",
            "Ångström",
            "º",
            "e\u0301ß",
        ],
    )
    yield domain(
        "glob",
        "Does a single file name x.s match wildcard x.pattern? Return a boolean. Support *, ? and [ab] character classes, full match. Deployments may ignore ASCII case and may require an explicit leading dot to match hidden names.",
        [("abc", "a*"), ("ab", "a?"), ("foo", "b*")],
        [
            ("A", "a"),
            (".a", "*"),
            (".b", "?b"),
            ("x.TXT", "*.txt"),
            (".git", "g*"),
            (".X", ".x"),
            ("B", "[ab]"),
            ("ABC", "a*c"),
            ("LOG", "[al]og"),
            (".foo", ".*"),
            ("a.c", "?.C"),
            ("ab", "[ab]*"),
            ("ab", "a*b"),
            ("z", "[xy]"),
            ("a", "A*"),
            ("file.MD", "*.md"),
            (".env", "*env"),
            ("note", "n?te"),
            (".a", "?*"),
            ("CAPS", "caps"),
            ("a+b", "a+b"),
            ("b", "B"),
            (".U", "*U"),
            (".x", "[.]x"),
            (".txt", ".TXT"),
            ("X", "?"),
            ("r2", "R?"),
            ("Ab", "[ba]b"),
        ],
    )
    yield domain(
        "title",
        "Return title-cased ASCII text x.s. The legacy convention can use Python str.title or string.capwords, including punctuation, digits and whitespace behavior.",
        ["a b", "HELLO", "miXeD Word"],
        [
            "don't",
            "two  words",
            "a-b",
            " x",
            "X ",
            "ONE\ttwo",
            "a1b",
            "a.b",
            "a/b",
            "I'm HERE",
            "js_v2beta",
            "2nd",
            "nasa's rover",
            "a\nb",
            "x+y",
            "a,foo",
            " abc-def ",
            "a  b  c",
            "FOO:BAR",
            "123xyz",
            "a1B2c",
            "McDONALD",
            "'alpha'",
            "a\tb c",
            "X&Y",
            "a'B",
            " bug",
            "foo3BAR",
        ],
    )
    yield domain(
        "decimal",
        "Quantize decimal string x.s to exactly two fractional digits. Return a decimal string including trailing zeros. Use decimal arithmetic, preserve the sign of negative zero, tie handling depends on deployment (half even or half away from zero).",
        ["1.32", "-2.346", "27"],
        [
            "1.005",
            "1.015",
            "-1.225",
            "0.005",
            "-0.001",
            "2.675",
            "3.125",
            "1.245",
            "-2.345",
            "5.905",
            "-0.005",
            "19.995",
            "0.1250",
            "1.00501",
            "-123.745",
            "2.985",
            "0.33333",
            "-0.0001",
            "0",
            "10.115",
            "7.500",
            "-2.995",
            "89.645",
            "5.00499",
            "0.0050",
            "9.985",
            "33.335",
            "4.045",
        ],
    )
    yield domain(
        "bisect",
        "Find the zero-based insertion position of integer x.key in nondecreasing integer array x.items. The deployment chooses a side for existing equal keys. Return the index.",
        [([1, 3], 2), ([], 1), ([2, 4], 6)],
        [
            ([a] * k + [a + 1, a + 2], a + j)
            for a in (-3, 0, 9)
            for k in (1, 2, 4)
            for j in (0, 1, 2, 3)
        ],
    )
    yield domain(
        "ext",
        "Return the extension of a POSIX file path x.s including its leading dot, or empty string when missing. May follow splitext or concatenate the suffixes of PurePosixPath. Inputs name files, no trailing slashes.",
        ["a.js", "/tmp/f", ".env"],
        [
            "a.tar.gz",
            ".config.json",
            "a.",
            "a..txt",
            "v2.0.log",
            "x/y.z/k",
            "x/...b",
            "a.b.c.d",
            "a.tar.",
            "/p.q/.git/2.txt",
            "foo..",
            "...a.b",
            "x.a.b",
            "f.tar.xz",
            "a..b.c",
            ".foo.bar.x",
            "q.z.",
            "123.4.5",
            "a.b/c.d/e.f.g",
            "...",
            "foo.pyc",
            "c..d.e",
            "/index.min.js",
            "...a.",
            "x.y.z",
            "a.a.a",
            "a.test.txt",
            "log.2025.01",
        ],
    )
