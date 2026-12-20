#!/usr/bin/env python3
"""Chrome Native Messaging host for one-click updates of meshy-ai-to-stl."""

import json
import os
import struct
import subprocess
import sys

REPO_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read_message():
    raw_len = sys.stdin.buffer.read(4)
    if not raw_len or len(raw_len) < 4:
        return None
    msg_len = struct.unpack("<I", raw_len)[0]
    raw_msg = sys.stdin.buffer.read(msg_len)
    if not raw_msg:
        return None
    return json.loads(raw_msg.decode("utf-8"))


def send_message(payload):
    encoded = json.dumps(payload).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def main():
    msg = read_message()
    if not isinstance(msg, dict) or msg.get("action") != "update":
        send_message({"ok": False, "error": "Unsupported action."})
        return

    try:
        proc = subprocess.run(
            ["git", "-C", REPO_DIR, "pull", "--ff-only", "origin", "main"],
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        output = (proc.stdout + "\n" + proc.stderr).strip()
        if proc.returncode != 0:
            send_message({"ok": False, "error": output or f"git pull exited with {proc.returncode}"})
            return
        send_message({"ok": True, "output": output or "Already up to date."})
    except Exception as exc:
        send_message({"ok": False, "error": str(exc)})


if __name__ == "__main__":
    main()
