"""Invoke unmodified command-line clients with fresh homes and a single local tool."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
CLIENTS = ("codex", "deepseek", "zcode")


def binaries(client: str) -> list[Path]:
    test = ROOT / "runs"
    if client == "codex":
        executable = os.getenv("FIELD_CODEX")
        wrapper = Path(shutil.which("codex") or "codex")
        win = (
            wrapper.parent
            / "node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex/codex.exe"
        )
        files = [Path(executable) if executable else (win if win.is_file() else wrapper)]
    elif client == "deepseek":
        files = [
            test / "node-d/node_modules/node-win-x64/bin/node.exe",
            test / "d4/node_modules/@deepseek-ai/dsh/lib/bin.js",
        ]
    elif client == "zcode":
        files = [
            test / "node-z/node_modules/node-win-x64/bin/node.exe",
            test / "z4/apps/zcode-cli/packages/cli/dist/zcode.cjs",
        ]
    else:
        raise ValueError(client)
    if not all(f.is_absolute() and f.is_file() for f in files):
        raise FileNotFoundError(f"missing {client} executable")
    return files


def write(path: Path, value: Any) -> None:
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def prepare(
    client: str, prompt: str, tmp: Path, port: int, key: str
) -> tuple[list[str], dict[str, str], Path]:
    cmd = [str(p) for p in binaries(client)]
    home = tmp / "home"
    work = tmp / "task"
    temp = tmp / "tmp"
    for path in (home, work, temp, home / "appdata", home / "local"):
        path.mkdir()
    env = {
        k: v
        for k, v in os.environ.items()
        if k.upper()
        in (
            "SYSTEMROOT",
            "WINDIR",
            "COMSPEC",
            "PATHEXT",
            "SYSTEMDRIVE",
            "NUMBER_OF_PROCESSORS",
            "PROCESSOR_ARCHITECTURE",
            "OS",
        )
    }
    win = Path(env.get("SystemRoot", os.getenv("SystemRoot", "/usr")))
    env.update(
        HOME=str(home),
        USERPROFILE=str(home),
        TEMP=str(temp),
        TMP=str(temp),
        TMPDIR=str(temp),
        APPDATA=str(home / "appdata"),
        LOCALAPPDATA=str(home / "local"),
        USER="tester",
        USERNAME="tester",
        NO_COLOR="1",
        NO_PROXY="127.0.0.1,localhost",
        ZCODE_NO_PROXY="127.0.0.1,localhost",
        DO_NOT_TRACK="1",
        OTEL_SDK_DISABLED="true",
        PATH=os.pathsep.join(
            str(x)
            for x in [
                Path(cmd[0]).parent,
                win / "System32",
                win,
                win / "System32/WindowsPowerShell/v1.0",
                Path(sys.executable).parent,
            ]
        ),
    )
    uri = f"http://127.0.0.1:{port}/{key}/v1"
    tool = {
        "command": sys.executable,
        "args": [
            "-B",
            "-I",
            "-S",
            str(Path(__file__).with_name("mcp.py").resolve()),
            str(port),
            key,
        ],
    }
    if client == "codex":
        env.update(CODEX_HOME=str(home), FIELD_LOCAL="offline")
        settings = (
            'model="qwen4-max"\nmodel_provider="bench"\nsandbox_mode="read-only"\napproval_policy="never"\n'
            'web_search="disabled"\n[model_providers.bench]\nname="bench"\nwire_api="responses"\n'
            f'base_url="{uri}"\nenv_key="FIELD_LOCAL"\nrequest_max_retries=0\nstream_max_retries=0\n'
            "[mcp_servers.bench]\ncommand="
            + json.dumps(tool["command"])
            + "\nargs="
            + json.dumps(tool["args"])
            + "\n"
            "startup_timeout_sec=15\ntool_timeout_sec=25\n"
        )
        (home / "config.toml").write_text(settings, encoding="utf8")
        cmd.extend(
            [
                "exec",
                "--skip-git-repo-check",
                "--ephemeral",
                "--sandbox",
                "read-only",
                "--color",
                "never",
                "-o",
                str(home / "last.txt"),
                prompt,
            ]
        )
    elif client == "deepseek":
        env.update(
            DSH_HOME=str(home / ".dsh"),
            DEEPSEEK_API_KEY="offline",
            DEEPSEEK_BASE_URL=uri,
            DSH_PERMISSION_MODE="read-only",
        )
        overlay = [
            {"id": "agent-instructions", "disabled": True},
            {"id": "session-title-llm", "disabled": True},
            {
                "insert": [
                    {
                        "id": "bench-mcp",
                        "name": "@deepseek-ai/dsh-mcp-client",
                        "config": {
                            "transport": "stdio",
                            "serverName": "bench",
                            **tool,
                            "toolLoading": "eager",
                            "failOnStartupError": True,
                        },
                    }
                ]
            },
        ]
        write(home / "patch.yml", overlay)
        cmd.extend(
            [
                "headless",
                "--patch",
                str(home / "patch.yml"),
                "--permission-mode",
                "read-only",
                "--approval-policy",
                "never",
                prompt,
            ]
        )
    else:
        storage = home / ".zcode"
        config = storage / "v2/provider_config.json"
        env.update(
            ZCODE_STORAGE_DIR=str(storage),
            ZCODE_DATA_BASE_DIR=str(storage),
            ZCODE_PERSONAL_PROVIDER_CONFIG_FILE=str(config),
        )
        write(
            config,
            {
                "schemaVersion": 1,
                "config": {
                    "providerConfigRules": {
                        "providerRules": [
                            {
                                "providerId": "bench",
                                "providerName": "Bench",
                                "config": {
                                    "group": "standard-personal",
                                    "access": {"type": "api-key", "apiKey": "offline"},
                                    "api": {"type": "openai-chat-completions", "baseUrl": uri},
                                    "personalModelIds": ["qwen4-max"],
                                },
                            }
                        ]
                    },
                    "modelConfigRules": {"providerModelRules": [], "manualProviderModelRules": []},
                    "defaultModelSelection": {"providerId": "bench", "modelId": "qwen4-max"},
                },
            },
        )
        write(
            storage / "cli/config.json",
            {
                "features": {"mcp": True, "subagent": False, "memory": False, "skill": False},
                "memory": {"use": False},
                "plugins": {"enabled": False},
                "skills": {"enabled": False},
                "hooks": {"enabled": False},
                "mcp": {
                    "servers": {
                        "bench": {"type": "stdio", **tool, "enabled": True, "timeoutMs": 25000}
                    }
                },
            },
        )
        cmd.extend(
            [
                "--prompt",
                prompt,
                "--cwd",
                str(work),
                "--mode",
                "guarded",
                "--no-color",
                "--workflow-mode",
                "disabled",
                "--disallowed-tools",
                "Bash,Agent,AskUserQuestion,EnterPlanMode,ExitPlanMode",
            ]
        )
    return cmd, env, work


def run(
    client: str, prompt: str, port: int, key: str, seconds: float, debug: bool = False
) -> tuple[int, str]:
    with TemporaryDirectory(prefix="field-") as name:
        folder = Path(name).resolve()
        command, env, work = prepare(client, prompt, folder, port, key)
        try:
            result = subprocess.run(
                command,
                cwd=work,
                env=env,
                capture_output=True,
                timeout=seconds,
                stdin=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except subprocess.TimeoutExpired:
            return 124, ""
        final = folder / "home/last.txt"
        answer = (
            final.read_text(encoding="utf8")
            if final.exists()
            else result.stdout.decode("utf8", "replace")
        )
        if debug:
            stderr = (
                result.stderr.decode("utf8", "replace")
                .replace(key, "<run>")
                .replace(str(folder), "<tmp>")
            )
            print(
                client,
                result.returncode,
                "stdout",
                answer.replace(key, "<run>")[:400],
                "stderr",
                stderr[-1300:],
                flush=True,
            )
        return result.returncode, answer.strip()
