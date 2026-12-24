#!/usr/bin/env python3
"""scripts/tart/receipt.py — one JSON receipt per harness run (schema atz-tart-run/v1).

  receipt.py --run-dir D init --run-id ID --journey NAME
  receipt.py --run-dir D set dotted.key=JSON [dotted.key=JSON ...]      (a non-JSON value is stored as a string)
  receipt.py --run-dir D step --id ID --title T --status pass|fail|blocked|skip --marker real|substitute
             [--started-ms MS --ended-ms MS] [--shot PATH ...] [--data JSON] [--note TEXT] [--clicks N]
  receipt.py --run-dir D finish --status pass|fail|blocked
  receipt.py --run-dir D summary

Each step carries its own real/substitute marker; the summary lists every substitute. Screenshots are stored as paths
relative to the run directory with their sha256. The file is rewritten atomically after every call.
"""
import argparse
import hashlib
import json
import os
import sys
import time
from datetime import datetime, timezone

SCHEMA = "atz-tart-run/v1"


def now_iso():
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def load(path):
    with open(path) as fh:
        return json.load(fh)


def save(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    os.replace(tmp, path)


def parse_value(raw):
    try:
        return json.loads(raw)
    except ValueError:
        return raw


def set_path(data, dotted, value):
    node = data
    parts = dotted.split(".")
    for part in parts[:-1]:
        node = node.setdefault(part, {})
    node[parts[-1]] = value


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def summarize(data):
    steps = data.get("steps", [])
    counts = {}
    for step in steps:
        counts[step["status"]] = counts.get(step["status"], 0) + 1
    started = data.get("startedMs")
    ended = data.get("finishedMs") or int(time.time() * 1000)
    return {
        "status": data.get("status", "running"),
        "steps": len(steps),
        "byStatus": counts,
        "real": [s["id"] for s in steps if s.get("marker") == "real"],
        "substitute": [{"id": s["id"], "why": s.get("note", "")} for s in steps if s.get("marker") == "substitute"],
        "clicks": sum(int(s.get("clicks", 0)) for s in steps),
        "totalMs": (ended - started) if started else None,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--run-dir", required=True)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("init"); p.add_argument("--run-id", required=True); p.add_argument("--journey", required=True)
    p = sub.add_parser("set"); p.add_argument("pairs", nargs="+")
    p = sub.add_parser("step")
    p.add_argument("--id", required=True); p.add_argument("--title", required=True)
    p.add_argument("--status", required=True, choices=["pass", "fail", "blocked", "skip"])
    p.add_argument("--marker", required=True, choices=["real", "substitute"])
    p.add_argument("--started-ms", type=int); p.add_argument("--ended-ms", type=int)
    p.add_argument("--shot", action="append", default=[]); p.add_argument("--data"); p.add_argument("--note")
    p.add_argument("--clicks", type=int, default=0)
    p = sub.add_parser("finish"); p.add_argument("--status", required=True, choices=["pass", "fail", "blocked"])
    sub.add_parser("summary")
    args = ap.parse_args()

    run_dir = os.path.abspath(args.run_dir)
    path = os.path.join(run_dir, "receipt.json")
    if args.cmd == "init":
        os.makedirs(run_dir, exist_ok=True)
        if os.path.exists(path):
            sys.exit(f"receipt already exists: {path}")
        save(path, {"schema": SCHEMA, "runId": args.run_id, "journey": args.journey, "status": "running",
                    "startedAt": now_iso(), "startedMs": int(time.time() * 1000), "steps": []})
        print(path)
        return
    data = load(path)
    if args.cmd == "set":
        for pair in args.pairs:
            key, _, raw = pair.partition("=")
            set_path(data, key, parse_value(raw))
    elif args.cmd == "step":
        shots = []
        for shot in args.shot:
            if os.path.exists(shot):
                shots.append({"path": os.path.relpath(os.path.abspath(shot), run_dir), "sha256": sha256(shot)})
            else:
                shots.append({"path": shot, "missing": True})
        step = {"id": args.id, "title": args.title, "status": args.status, "marker": args.marker,
                "recordedAt": now_iso(), "screenshots": shots, "clicks": args.clicks}
        if args.started_ms is not None:
            step["startedMs"] = args.started_ms
        if args.started_ms is not None and args.ended_ms is not None:
            step["durationMs"] = args.ended_ms - args.started_ms
        if args.data:
            step["data"] = parse_value(args.data)
        if args.note:
            step["note"] = args.note
        data["steps"] = [s for s in data["steps"] if s["id"] != args.id] + [step]
    elif args.cmd == "finish":
        data["status"] = args.status
        data["finishedAt"] = now_iso()
        data["finishedMs"] = int(time.time() * 1000)
        data["summary"] = summarize(data)
    if args.cmd in ("set", "step", "finish"):
        save(path, data)
    if args.cmd in ("finish", "summary"):
        print(json.dumps(summarize(data), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
