"""Optional desktop smoke test. No input and no route. A second entrypoint must not answer."""
import os
import subprocess
from decision_agent.cognix import _runtime
from .design import HERE, check


def main():
    env = {
        k: v
        for k, v in os.environ.items()
        if k.upper()
        in {
            "APPDATA",
            "LOCALAPPDATA",
            "USERPROFILE",
            "SYSTEMROOT",
            "WINDIR",
            "SYSTEMDRIVE",
            "TEMP",
            "TMP",
            "HOME",
            "USER",
            "USERNAME",
            "LANG",
            "PATH",
        }
    }
    process = subprocess.run(
        [str(_runtime()), str(HERE / "desktop.cjs")],
        env=env,
        cwd=HERE,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        timeout=15,
        check=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    lines = [line for line in process.stdout.splitlines() if b"TRIAL_RESULT " in line]
    check(lines == [b'ACTIONTRIAL_RESULT {"error":"input"}'], "incorrect desktop entrypoint")
    print("one local rejection, no model request")


if __name__ == "__main__":
    main()
