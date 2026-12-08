#!/usr/bin/env python3
"""Muse-side HTTPS courier. Python standard library only."""
import argparse
import json
import os
import sys
import urllib.request
import urllib.error
from pathlib import Path

def config():
    path = Path(os.environ.get("MUSE_BRIDGE_CONFIG", "~/.config/muse-bridge/config.json")).expanduser()
    if path.exists():
        cfg = json.loads(path.read_text(encoding="utf-8"))
    else:
        cfg = {}
    url = os.environ.get("MUSE_BRIDGE_URL", cfg.get("url", "")).rstrip("/")
    key = os.environ.get("MUSE_KEY", cfg.get("key", ""))
    if not url.startswith(("https://", "http://127.0.0.1:", "http://localhost:")):
        raise ValueError("configure an HTTPS bridge URL (http:// only for 127.0.0.1/localhost)")
    if not key:
        raise ValueError("configure the Muse worker key")
    return url, key

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

# Cloudflare's bot protection often rejects the default "Python-urllib/x.y" agent (403 / error 1010).
USER_AGENT = "muse-bridge/1.1"

def api(path, body=None):
    url, key = config()
    raw = None if body is None else json.dumps(body, ensure_ascii=False).encode()
    req = urllib.request.Request(url + path, data=raw, headers={
        "Authorization": "Bearer " + key, "Content-Type": "application/json",
        "User-Agent": USER_AGENT, "Accept": "application/json"})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=20) as res:
        return json.load(res)

def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("status")
    sub.add_parser("hook")
    claim = sub.add_parser("claim")
    claim.add_argument("--limit", type=int, default=1)
    complete = sub.add_parser("complete")
    complete.add_argument("job", help="path to saved job JSON")
    complete.add_argument("answer", help="path to answer JSON, or - for stdin")
    args = p.parse_args()
    if args.command == "status":
        result = api("/worker/status")
    elif args.command == "hook":
        # Empty stdout means do not wake; stdout on pending means wake.
        if api("/worker/status")["pending"] > 0:
            print("muse-bridge-queue-ready")
        return
    elif args.command == "claim":
        result = api("/worker/claim", {"limit": args.limit})
    else:
        job = json.loads(Path(args.job).read_text(encoding="utf-8"))
        if "jobs" in job and "id" not in job:
            raise ValueError("job file holds the whole claim output; save each item of jobs separately")
        if args.answer == "-":
            answer = json.loads(sys.stdin.buffer.read().decode("utf-8"))
        else:
            answer = json.loads(Path(args.answer).read_text(encoding="utf-8"))
        result = api("/worker/complete", {"id":job["id"], "token":job["token"], "answer":answer})
    sys.stdout.buffer.write((json.dumps(result, ensure_ascii=False) + "\n").encode("utf-8"))

if __name__ == "__main__":
    try:
        main()
    except urllib.error.HTTPError as e:
        print(f"HTTP {e.code}: {e.read().decode(errors='replace')}", file=sys.stderr)
        sys.exit(1)
    except (ValueError, OSError, KeyError) as e:
        print(f"bridge error: {e}", file=sys.stderr)
        sys.exit(1)
