"""Bridge from the VS Code extension to the running Hermes gateway.

Uses Hermes's own authenticated gateway RPC (`connect_gateway`) and durable
`cron.delivery_queue.enqueue` so the extension never spawns a second bot,
never polls Telegram/WhatsApp, and never reads or copies platform tokens.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import sys
import uuid
from pathlib import Path


def _get_hermes_home(arg: str = "") -> Path:
    if arg and Path(arg).exists():
        return Path(arg)
    env = os.environ.get("HERMES_HOME", "").strip()
    if env and Path(env).exists():
        return Path(env)
    if sys.platform == "win32":
        local = os.environ.get("LOCALAPPDATA", "")
        if local:
            return Path(local) / "hermes"
    return Path.home() / ".hermes"


def _add_agent_to_sys_path(hermes_home: Path) -> None:
    agent_root = hermes_home / "hermes-agent"
    if agent_root.is_dir() and str(agent_root) not in sys.path:
        sys.path.insert(0, str(agent_root))


def _redact(text: str) -> str:
    try:
        from agent.redact import redact_sensitive_text
        return redact_sensitive_text(text)
    except Exception:
        cleaned = re.sub(r"\b(?:sk|ghp|gho|xoxb|xoxp)-[A-Za-z0-9_\-]{12,}\b", "[REDACTED]", text)
        cleaned = re.sub(r"\b\d{8,12}:[A-Za-z0-9_\-]{25,}\b", "[REDACTED_TOKEN]", cleaned)
        return cleaned


async def _rpc_handoff(hermes_home: Path, session_id: str, platform: str) -> dict:
    _add_agent_to_sys_path(hermes_home)
    from hermes_cli.gateway_client import connect_gateway

    async with connect_gateway() as client:
        res = await client.rpc("handoff.request", session_id=session_id, platform=platform)
        return {"success": True, "result": res}


async def _rpc_handoff_state(hermes_home: Path, session_id: str) -> dict:
    _add_agent_to_sys_path(hermes_home)
    from hermes_cli.gateway_client import connect_gateway

    async with connect_gateway() as client:
        res = await client.rpc("handoff.state", session_id=session_id)
        return {"success": True, "state": res}


def _enqueue_mirror_alert(hermes_home: Path, platform: str, message: str) -> dict:
    _add_agent_to_sys_path(hermes_home)
    plat = platform.strip().lower()
    if not re.fullmatch(r"[a-z0-9_\-]+", plat):
        return {"success": False, "error": f"Invalid platform name: {platform}"}
    safe_msg = _redact(str(message or "")).strip()[:1800]
    if not safe_msg:
        return {"success": False, "error": "Empty message"}

    from cron.delivery_queue import enqueue

    exec_id = f"vscode-mirror-{uuid.uuid4().hex}"
    job = {
        "id": exec_id,
        "name": "VS Code Mirror",
        "deliver": plat,
    }
    row = enqueue(exec_id, job, safe_msg, for_failure=False)
    return {
        "success": True,
        "executionId": row.get("execution_id", exec_id),
        "status": row.get("status", "pending"),
    }


def main() -> None:
    if len(sys.argv) < 2:
        print(json.dumps({"success": False, "error": "Missing action"}))
        return
    action = sys.argv[1]
    hermes_home = _get_hermes_home(sys.argv[2] if len(sys.argv) > 2 else "")
    os.environ.setdefault("HERMES_HOME", str(hermes_home))

    try:
        if action == "handoff":
            session_id = sys.argv[3] if len(sys.argv) > 3 else ""
            platform = sys.argv[4] if len(sys.argv) > 4 else ""
            if not session_id or not platform:
                raise ValueError("session_id and platform are required")
            out = asyncio.run(_rpc_handoff(hermes_home, session_id, platform))
        elif action == "handoff_state":
            session_id = sys.argv[3] if len(sys.argv) > 3 else ""
            if not session_id:
                raise ValueError("session_id is required")
            out = asyncio.run(_rpc_handoff_state(hermes_home, session_id))
        elif action == "mirror_alert":
            platform = sys.argv[3] if len(sys.argv) > 3 else ""
            text = sys.argv[4] if len(sys.argv) > 4 else ""
            if not platform or not text:
                raise ValueError("platform and text are required")
            out = _enqueue_mirror_alert(hermes_home, platform, text)
        else:
            out = {"success": False, "error": f"Unknown action: {action}"}
    except Exception as exc:
        out = {"success": False, "error": str(exc)}

    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
