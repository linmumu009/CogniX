"""Require an explicit operation. Default execution cannot dispatch anything."""
import argparse
from .campaign import collect, seal, verify

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("operation", choices=["seal", "calibrate", "collect", "check", "export"])
    p.add_argument("--cognix", action="store_true", help="Allow the registered paid deployment")
    args = p.parse_args()
    command = args.operation
    if args.cognix != (command in ("calibrate", "collect")):
        p.error("--cognix is required only for authorized online operations")
    if command == "seal":
        seal()
    elif command in ("calibrate", "collect"):
        collect(first_only=command == "calibrate")
    else:
        verify(export=command == "export")
