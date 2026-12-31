"""Fresh native processes, original system instructions and a shared Responses wire."""
from __future__ import annotations
from pathlib import Path
import json
import subprocess
from tempfile import TemporaryDirectory
from engineering.native import prepare, gateway
from engineering.runner import ROOT


def run(client, prompt, dispatch, seconds):
    errors = []
    with TemporaryDirectory(prefix="integration-") as tmp, gateway(dispatch, errors) as (port, key):
        folder = Path(tmp).resolve()
        cmd, env, work = prepare(client, prompt, folder, port, key)
        config = (
            folder
            / "home"
            / dict(codex="config.toml", deepseek="patch.yml", zcode=".zcode/cli/config.json")[
                client
            ]
        )
        old = json.dumps(str(ROOT / "work_mcp.py"))[1:-1]
        new = json.dumps(str(Path(__file__).resolve().with_name("mcp.py")))[1:-1]
        text = config.read_text("utf8")
        if text.count(old) != 1:
            raise ValueError("wrong native adapter")
        config.write_text(text.replace(old, new), encoding="utf8")
        try:
            p = subprocess.run(
                cmd,
                cwd=work,
                env=env,
                capture_output=True,
                timeout=seconds,
                stdin=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except subprocess.TimeoutExpired:
            return dict(exit=124, ack=False, errors=errors)
        final = folder / "home/last.txt"
        answer = final.read_text("utf8") if final.exists() else p.stdout.decode("utf8", "replace")
        return dict(exit=p.returncode, ack=answer.strip() == "WORK_COMPLETE", errors=errors)
