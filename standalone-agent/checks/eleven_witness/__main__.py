from argparse import ArgumentParser
from discovery.record import save, digest, encode
from .campaign import execute, contract, frozen, SEAL

p = ArgumentParser(description="Alternative standard-based interpretations of the fold ticket")
p.add_argument("op", nargs="?", choices=("seal", "run", "score", "verify"))
p.add_argument("--create", action="store_true")
a = p.parse_args()
if a.op == "seal":
    data = contract()
    save(SEAL, data)
    print("sealed", digest(data))
elif a.op == "run":
    execute(a.create)
elif a.op == "score":
    from .score import score

    score(a.create)
elif a.op == "verify":
    from .score import verify

    print(encode(verify()))
else:
    frozen()
    print("ok")
