import argparse
from .campaign import seal, collect, verify

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("operation", choices=["seal", "calibrate", "collect", "verify", "export"])
    parser.add_argument("--cognix", action="store_true")
    args = parser.parse_args()
    if args.cognix != (args.operation in ("calibrate", "collect")):
        parser.error("Only approved online operations take --cognix")
    if args.operation == "seal":
        seal()
    elif args.cognix:
        collect(first_only=args.operation == "calibrate")
    else:
        verify(export=args.operation == "export")
