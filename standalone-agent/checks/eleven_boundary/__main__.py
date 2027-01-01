from argparse import ArgumentParser
from discovery.record import digest, save, encode
from .campaign import contract, SEAL, run, frozen

p = ArgumentParser(description="Independent generated inputs, offline only")
p.add_argument("op", nargs="?", choices=("seal", "run", "score", "verify"))
p.add_argument("--create", action="store_true")
a = p.parse_args()
if a.op == "seal":
    record = contract()
    save(SEAL, record)
    print("sealed", digest(record))
elif a.op == "run":
    run(a.create)
elif a.op == "score":
    from .score import score

    score(a.create)
elif a.op == "verify":
    from .score import verify

    print(encode(verify()))
else:
    frozen()
    print("ok")
