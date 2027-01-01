from argparse import ArgumentParser
from discovery.record import save, digest
from .campaign import run, protocol, SEAL, check_seal

p = ArgumentParser(description="Post-outcome inquiry and repair controls. No model access.")
p.add_argument("op", nargs="?", choices=("seal", "run", "score"))
p.add_argument("--create", action="store_true")
a = p.parse_args()
if a.op == "seal":
    contract = protocol()
    save(SEAL, contract)
    print("sealed", digest(contract))
elif a.op == "run":
    run(a.create)
elif a.op == "score":
    from .score import score

    score(a.create)
else:
    check_seal()
    print("ok")
