"""Allow 'python standalone-agent' from a checkout without installing anything."""

from decision_agent.__main__ import main

if __name__ == "__main__":
    raise SystemExit(main())
