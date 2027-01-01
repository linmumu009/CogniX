"""Compile the public Unicode 14.0 default full folding table to plain JS.
Derived mapping data © 2021 Unicode, Inc. Permission and terms in LICENSE.txt.
"""
from __future__ import annotations
from hashlib import sha256
from itertools import groupby
from operator import itemgetter
from pathlib import Path
from argparse import ArgumentParser

from checks.engineering.ledger import check
from discovery.record import encode, load, save

HERE = Path(__file__).resolve().parent
TABLE = HERE / "fold14.json"
URL = "https://www.unicode.org/Public/14.0.0/ucd/CaseFolding.txt"
ORIGIN = "a566cd48687b2cd897e02501118b2413c14ae86d318f9abbbba97feb84189f0f"


def read(path):
    data = path.read_bytes()
    check(sha256(data).hexdigest() == ORIGIN, "unexpected Unicode input")
    mapping = {}
    for row in data.decode("utf8").splitlines():
        raw = row.split("#", 1)[0].strip()
        if not raw:
            continue
        p, status, q, _ = map(str.strip, raw.split(";"))
        if status in ("C", "F"):
            n = int(p, 16)
            check(n not in mapping, "repeated mapping")
            mapping[n] = [int(c, 16) for c in q.split()]
    return mapping


def compress(mapping):
    runs = []
    rest = {str(n): v for n, v in mapping.items() if len(v) > 1}
    singles = sorted((n, v[0] - n) for n, v in mapping.items() if len(v) == 1)
    for delta, group in groupby(singles, key=itemgetter(1)):
        values = [n for n, _ in group]
        i = 0
        while i < len(values):
            j = i + 1
            if j < len(values):
                step = values[j] - values[i]
                while j < len(values) and values[j] - values[j - 1] == step:
                    j += 1
            if j - i >= 3:
                runs.append([values[i], values[j - 1], step, delta])
            else:
                j = i + 1
                rest[str(values[i])] = [values[i] + delta]
            i = j
    return dict(
        url=URL,
        sha256=ORIGIN,
        copyright="© 2021 Unicode, Inc. See LICENSE.txt",
        ranges=runs,
        exceptions=rest,
    )


def expand(table):
    full = {int(k): v for k, v in table["exceptions"].items()}
    for a, b, s, delta in table["ranges"]:
        for i in range(a, b + 1, s):
            check(i not in full, "overlapping ranges")
            full[i] = [i + delta]
    return full


def implementations():
    table = load(TABLE)
    check(table["sha256"] == ORIGIN, "wrong Unicode revision")
    for full in (False, True):
        for form in ("NFD", "NFKD"):
            normalize = f'const input = x.s.normalize("{form}");\n'
            if full:
                code = "// Unicode 14.0.0, C + F. © 2021 Unicode, Inc. See LICENSE.txt.\n"
                code += "const ranges = " + encode(table["ranges"]) + ";\n"
                code += "const special = " + encode(table["exceptions"]) + ";\n"
                code += """function fold(c) {
  const i = c.codePointAt(0);
  if (special[i]) return String.fromCodePoint(...special[i]);
  for (const [a,b,s,k] of ranges) {
    if (i < a) break;
    if (i <= b && (i-a)%s === 0) return String.fromCodePoint(i+k);
  }
  return c;
}
const result = Array.from(input, fold).join("");
"""
            else:
                code = "const result = input.toLowerCase();\n"
            yield normalize + code + 'return result.replace(/\\p{Mn}/gu, "");'


if __name__ == "__main__":
    p = ArgumentParser()
    p.add_argument("data", type=Path)
    p.add_argument("--create", action="store_true")
    a = p.parse_args()
    mapping = read(a.data)
    compressed = compress(mapping)
    check(mapping == expand(compressed), "lossy range compression")
    if a.create:
        save(TABLE, compressed)
    check(load(TABLE) == compressed, "mismatched public mapping")
    print("mappings", len(mapping), "body lengths", list(map(len, implementations())))
