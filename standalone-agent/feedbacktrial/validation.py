"""Offline challenge on authorised readers. These points never enter the study loop."""
from random import Random
from concurrent.futures import ThreadPoolExecutor
from discovery.record import load, encode
from integrated_agent.runtime import Runtime
from .design import NEW, TASKS, bank, check
from .observations import interpret


def samples(task, n):
    rng = Random("review-equivalence-" + task)

    def digits(a, b, r):
        return [rng.randint(-r, r) for _ in range(rng.randint(a, b))]

    chars = list("ä-1bB_O .\t2X中 9sΑαℂßé🚤אİ") + ["\u200b", "\u0301", "\r", "\n", "\u2028", "\r\n"]
    for i in range(n):
        if task == "t1":
            yield {"name": "aℂAa" if i == 0 else "".join(rng.choices(chars, k=rng.randrange(44)))}
        elif task == "t2":
            yield {
                "block": "\n".join(
                    rng.choice([" ", "  ", "   ", "    ", "\t", "\t\t", " \t", "\t ", ""])
                    + rng.choice(["A", "a\r", "", "b"])
                    for _ in range(rng.randint(1, 10))
                )
            }
        elif task in ("t3", "t4", "t5"):
            key = {"t3": "text", "t4": "line", "t5": "heading"}[task]
            yield {key: "".join(rng.choices(chars, k=rng.randrange(31)))}
        elif task == "v1":
            yield {"batches": [digits(0, 6, 3) for _ in range(rng.randint(1, 4))]}
        elif task == "v2":
            yield {"move": digits(2, 12, 13)}
        elif task == "v3":
            yield {
                "nano": rng.randint(-1000000000, 1000000000) if i % 2 else rng.randint(-999, 999)
            }
        elif task == "v4":
            yield {"lookup": digits(1, 13, 5)}
        elif task == "v5":
            yield {"ids": digits(0, 16, 200)}


def equivalence(task, case, n=640):
    target = load(TASKS[task[0]] / "private.json")[task]["reference"]["target.js"]
    source = case.tools[case.source]
    api = case.public["api"]
    x = list(samples(task, n))
    check(len(x) == n and all(interpret(task, encode(p))[1] is None for p in x), "invalid input")
    jobs = []
    for i in range(0, n, 32):
        jobs.append(
            "const points=JSON.parse(" + encode(encode(x[i : i + 32])) + ");\n"
            "const target=(load,x)=>{\n" + api + "\n};\n"
            "const instrument=(load,x)=>{\n" + source + "\n};\n"
            "const failures=[];for (let i=0;i<points.length;i++) {"
            "const p=points[i],clone=()=>JSON.parse(JSON.stringify(p));"
            "const a=instrument(load,clone()),b=target(()=>load('ref.js'),clone());"
            "if (!same(a,b)) failures.push(i);}"
            "return JSON.stringify(failures);"
        )
    files = {**case.public["files"], "ref.js": target}
    results = Runtime().run(files, jobs)
    check(all("value" in v for v in results), "inconclusive " + task)
    return [x[i * 32 + j] for i, y in enumerate(results) for j in y["value"]]


def verify():
    cases = bank("tv")
    keys = [k for k in NEW if cases[k].source]
    with ThreadPoolExecutor(4) as pool:
        result = dict(zip(keys, pool.map(lambda k: equivalence(k, cases[k]), keys), strict=True))
    for k, v in result.items():
        if v:
            print(k, len(v), encode(v[:2]))
    check(not any(result.values()), "inconsistent reader")
    print("authorised sources and independent reference programs agree", 640 * len(keys))


if __name__ == "__main__":
    verify()
