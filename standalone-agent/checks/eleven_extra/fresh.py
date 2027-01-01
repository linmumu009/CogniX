"""Additional calls fixed after the primary study. Excluded from query permissions."""
from __future__ import annotations
from itertools import product

from checks.eleven.services import reference
from discovery.record import digest, encode

TEXT = {
    "path": [
        "//shared/p",
        "///work/",
        "//x/..",
        "//work///tmp/",
        "/dir/d/../",
        "q/r/../",
        "q//s/./",
        "a/../../k",
        "//./k",
        "//a/..//",
        "/a/b/../../../c",
        "z/./w",
        "z/../x/",
        "/a/./z//",
        "p/../q/..",
        "//..//",
    ],
    "lines": [
        "ok\n\nz",
        "m\r\n\r\nn",
        "\n\r\nK",
        "a\rb\r",
        "b\u2029a",
        "c\x1df",
        "a\x1dg",
        "s\fs",
        "a\r\n\n\n",
        "0\u2028",
        "a\x0bb",
        "b\x85z",
        "\r\n\t",
        "x\x1ey",
        "p\x1cq",
        "q\r\r\n",
    ],
    "indent": [
        " banner\n   c",
        "  a\n\t\tb",
        "o\n    v \n",
        "   \n   p ",
        "\n    k",
        "    a\n  g",
        "\t\tme\n\tyou",
        "a\tb\n c",
        "p\n\n  q",
        "  \t p",
        "\n\n  a\n \n",
        "  \nca\n",
        " foot\n    wind\n   ",
        "  h\n k\n   z",
        "\tt\n  t",
        "\t \t z\n\t r",
    ],
    "query": [
        "x=++&y=+",
        "hello+world=test",
        "flag&user=x",
        "list=1&list=&list=3",
        "q=&p=1&k",
        "a%2Bb=6+4",
        "x=%26%3D+",
        "x=&x=+",
        "na%20me=X+Y",
        "+key=",
        "u=v=w&n",
        "v=%00",
        "x%26y=%2B&w=&t",
        "fr=%C3%A9+",
        "c=&c&c=4",
        "",
        "after=empty&",
    ],
    "csv": [
        r"w\,x,y",
        r'"\,x",z',
        r"a\,b, c",
        r"cab\\d, test",
        ' a, "b,c"',
        r'"x\\y",p',
        'z,"x""z",b',
        r"a,b\\c,d",
        r"first,\second",
        " ,s  , ",
        r"a,\"b\",c",
        r"test\,z\,w",
        r"v, \, ,t",
        r"a, b\z",
        'p,  "a",b',
        r"xy\\, z",
    ],
    "tabs": [
        "xx\tr",
        "xxxx\tX",
        "b\t \tc",
        "aa\r\tX",
        "xyz123\t",
        "x\n\r\ty",
        "☃\ty",
        "🪐\tX",
        "h\rz\tq",
        "xy\t\n\tend",
        "123456789\t",
        "zzzz\t\t",
        "\tq\tp\t",
        "a\vb\t",
        "z\f\t",
        "\n\t\tN",
    ],
    "fold": [
        "ﬁlm",
        "süß",
        "Ｆｏｏ",
        "µM²",
        "Σίσυφος",
        "ẞß",
        "ΕΛΛΑΣ",
        "ⒷooK",
        "éÉ",
        "Z͑字",
        "ﬂaﬀ",
        "i\u0307",
        "əßx",
        "Äpfel",
        "ⅣⅥ",
        "KÅ",
    ],
    "title": [
        "road-runner",
        "a/case",
        "nice  work",
        "5km RUN",
        "OS_2",
        "McDonald's",
        "R&D Team",
        "  a b c",
        "x@y.com",
        "O'NEILL",
        "a.b.c",
        "rock'n'roll",
        "ready\nset",
        "TWO\t spaces",
        "b2b",
        "'yes'",
    ],
    "decimal": [
        "2.005",
        "0.135",
        "-0.025",
        "-0.004",
        "7.155",
        "-5.525",
        "3.445000",
        "-1.995",
        "100.001",
        "0.100001",
        "-0",
        "1.335",
        "99.995",
        "-19.105",
        "700.215",
        "-2.004999",
    ],
    "ext": [
        "folder/.config.yml",
        "readme.en.md",
        "2026.12.31.txt",
        "foo.bar/.cache",
        "file...",
        "...foo.bar",
        ".hidden.log.bak",
        "x.y.z/w",
        "foo...txt",
        "x.js.map",
        "log.err.1",
        "./.profile.old",
        "a.x/y.x.zip",
        "a.old.txt",
        "file..out",
        "p.tgz",
    ],
}


def fresh(d):
    if d.name == "bisect":
        values = [
            dict(items=[n, n, n, n + 3], key=n + j)
            for n, j in product([-9, -5, 7, 11], [0, 1, 3, 5])
        ]
    elif d.name == "glob":
        values = [
            dict(s=s, pattern=p)
            for s, p in product([".Ab", "AB", "aB", "ax1"], ["*b", "A?", "[ax]*", ".?b"])
        ]
    else:
        values = [dict(s=s) for s in TEXT[d.name]]
    prior = set(map(encode, d.public + d.menu + d.holdout))
    result = [v for v in values if encode(v) not in prior][:16]
    if len(set(map(encode, result))) != 16 or any(x.get("s", "").startswith("K11") for x in result):
        raise ValueError("bad reserved group " + d.name)
    return result


def hashes(d):
    points = fresh(d)
    return digest([points, [[reference(d.name, i, x) for x in points] for i in (0, 1)]])
