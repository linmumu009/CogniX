"""Contract-derived comparison values and author-only checks. Never called by input selection."""

from itertools import product
import re


def distance(word, query):
    # Unbanded table, independent of insertion order and shared prefixes.
    d = [[0] * (len(query) + 1) for _ in range(len(word) + 1)]
    for i in range(len(word) + 1):
        for j in range(len(query) + 1):
            if i * j == 0:
                d[i][j] = i + j
            elif word[i-1] == query[j-1]:
                d[i][j] = d[i-1][j-1]
            else:
                d[i][j] = 1 + min(d[i-1][j-1], d[i][j-1], d[i-1][j])
    return d[-1][-1]


def answer(task, x):
    if task == "t1":
        words = [w[0].upper() + w[1:] for w in x.split(" ") if w]
        return "".join(c for w in words for c in w if c.isascii() and (c.isalnum() or c == "_"))
    if task == "t2":
        text = x["text"]
        return text[:-2] if text.endswith("\r\n") else text.removesuffix("\n")
    if task == "t3":
        if re.fullmatch(r"[+-]?[0-9]+", x):
            return int(x)
        if re.fullmatch(r"[+-]?0(?:b[01]+|o[0-7]+|x[0-9a-fA-F]+)", x):
            return int(x, 0)
        return None
    if task == "t4":
        ch, body = x["fence"], x["code"]
        leading = max(len(line) - len(line.lstrip(ch)) for line in body.split("\n"))
        fence = ch * max(3, leading + 1)
        return "\n\n" + fence + x["language"] + "\n" + body.removesuffix("\n") + "\n" + fence + "\n\n"
    if task == "t5":
        pre, post = x["before"][-2:], x["after"][:3]
        number = x["first"] + len(x["before"])
        width = len(str(number + len(post)))
        pad = "".join("\t" if c == "\t" else " " for c in x["prefix"])
        out = []
        for i, text in enumerate(pre + [x["prefix"] + x["token"]] + post, number - len(pre)):
            mark = "> " if i == number else "  "
            out.append(mark + str(i).rjust(width) + " |" + (" " + text if text else ""))
            if i == number:
                out.append(" " * (width + 3) + "| " + pad + "^" * max(1, len(x["token"])))
        return "\n".join(out)
    if task == "t6":
        start, end = "[]" if x["style"] == "square" else "«»"
        selected = set(x["indexes"])
        pieces = []
        for i, char in enumerate(x["text"]):
            if i in selected and i-1 not in selected:
                pieces.append(start)
            pieces.append(char)
            if i in selected and (i+1 not in selected or i+1 == len(x["text"])):
                pieces.append(end)
        return "".join(pieces)
    if task == "t7":
        return [[w, d] for w in dict.fromkeys(x["words"]) if (d := distance(w, x["query"])) <= x["limit"]]
    if task == "t8":
        start = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz:_Ω猫🙂"
        valid = start + "0123456789.-·\u0301\u203f\u2040"
        text = x["text"]
        return bool(text) and (x["mode"] == "token" or text[0] in start) and all(c in valid for c in text)
    raise ValueError(task)


def controls(task, schema):
    if task == "t1":
        yield from ("", " ß-2 a\tb c", "éLAN", "z" * 40)
        for a, b in product(("a", "ß", "é", " ", "9", "_", "-"), repeat=2):
            yield a + "x " + b + "A"
    elif task == "t2":
        for binary in (False, True):
            yield {"binary": binary, "text": "a" * 46 + "\r\n"}
            for n in range(5):
                for seq in product("i\r\n", repeat=n):
                    yield {"binary": binary, "text": "".join(seq)}
    elif task == "t3":
        yield from ("", "0", "-0", "-0x0", "0xFFFFFFFFFF", "999999999999", "+", " ", "1_000", "0xbcd")
        for sign, prefix, tail in product(("", "+", "-"), ("", "0", "0b", "0o", "0x", "0B", "0X"),
                                          ("", "0", "8", "78", "210", "1a", "FF", "010")):
            yield sign + prefix + tail
    elif task == "t4":
        for ch, tag, n, tail in product(("~", chr(96)), ("", "c++"), (0, 1, 2, 3, 4, 9), ("", "\n", "\n\n")):
            yield {"code": "abc" + ch*5 + "\n" + ch*n + "x" + tail, "fence": ch, "language": tag}
        yield {"code": "", "fence": "~", "language": "js"}
        yield {"code": "~"*56, "fence": "~", "language": ""}
    elif task == "t5":
        for first, before, after, prefix, token in product((1, 7, 9, 98, 120), ([], ["x", "", "y"]),
                    ([], ["c", "", "d", "e"]), ("", "\t a", "  "), ("", "abc")):
            yield dict(first=first, before=before, after=after, prefix=prefix, token=token)
    elif task == "t6":
        for text, style, indexes in product(("", "a", "word", "ABCDEFGHIJKLMNOPQRST"), ("square", "angle"),
                    ([], [0], [1, 0, 2, 1], [3, 4], [10, 3], [19, 18, 2, 3], [0]*12)):
            yield dict(text=text, indexes=indexes, style=style)
    elif task == "t7":
        words = ["".join(p) for size in range(4) for p in product("ab", repeat=size)]
        sets = [words[:7], words[7:13], ["aaa", "bbb", "aaa", "", "b", "ab"], ["a"*9, "a", "baa", "b"*9]]
        for group, query, limit in product(sets, words + ["a"*9], range(4)):
            yield dict(words=group, query=query, limit=limit)
        yield dict(words=[], query="", limit=0)
    elif task == "t8":
        for mode in ("token", "name"):
            for c in schema["properties"]["text"]["alphabet"]:
                yield dict(text=c, mode=mode)
                yield dict(text="A" + c, mode=mode)
            yield dict(text="", mode=mode)
            yield dict(text="🙂"*24, mode=mode)
