"""Allow 'python standalone-agent' from a checkout without installing anything."""

import sys

if __name__ == "__main__":
    if sys.argv[1:2] == ["inquire"]:
        from inquiry.__main__ import main as inquiry_main

        raise SystemExit(inquiry_main(sys.argv[2:]))

    if sys.argv[1:2] == ["study"]:
        from proposal_agent.__main__ import main as study_main

        raise SystemExit(study_main(sys.argv[2:]))

    if sys.argv[1:2] == ["copy"]:
        from copy_agent.__main__ import main as copy_main

        raise SystemExit(copy_main(sys.argv[2:]))

    from decision_agent.__main__ import main

    raise SystemExit(main())
