"""Only an explicit collect --cognix uses the metered desktop deployment."""
import argparse
from . import campaign


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("seal", "collect", "verify", "export"))
    parser.add_argument("--cognix", action="store_true")
    args = parser.parse_args()
    if (args.action == "collect") != args.cognix:
        parser.error("Only collect requires and accepts --cognix")
    if args.action == "seal":
        campaign.seal()
    elif args.action == "collect":
        campaign.collect()
    else:
        campaign.verify(args.action == "export")


if __name__ == "__main__":
    main()
