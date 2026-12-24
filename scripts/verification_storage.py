#!/usr/bin/env python3
"""Opt-in local verification receipts and short-lived scratch (macOS/Linux)."""

import argparse
from contextlib import contextmanager
import fcntl
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import time
import uuid

SUITE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}")
WEEK = 7 * 86400 * 10**9
KEEP_LATEST = 2


@contextmanager
def directory(path, parent=None):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY, dir_fd=parent)
    try:
        if parent is not None and os.fstat(fd).st_dev != os.fstat(parent).st_dev:
            raise ValueError("mount boundary")
        yield fd
    finally:
        os.close(fd)


def scratch_stamp(folder):
    """Detect changes without reading user payloads. Unusual trees never expire."""
    digest = hashlib.sha256()
    size = 0

    def visit(fd):
        nonlocal size
        entries = sorted(os.listdir(fd))
        if {"KEEP", ".keep", ".git"} & set(entries):
            raise ValueError("protected directory")
        for name in [".", *entries]:
            s = os.stat(name, dir_fd=fd, follow_symlinks=False)
            digest.update(os.fsencode(name) + b"\0")
            digest.update(str((s.st_dev, s.st_ino, s.st_size, s.st_mode, s.st_mtime_ns, s.st_ctime_ns)).encode())
            if name == ".":
                continue
            if stat.S_ISDIR(s.st_mode):
                with directory(name, fd) as child:
                    visit(child)
            elif not stat.S_ISREG(s.st_mode) or s.st_nlink != 1:
                raise ValueError("link or special file in scratch")
            else:
                size += s.st_size

    try:
        with directory("scratch", folder) as scratch:
            visit(scratch)
    except (OSError, ValueError, RecursionError):
        return None, 0
    return digest.hexdigest(), size


def execute(repo, command, evidence, scratch, lease, capture):
    env = {**os.environ, "DEV_EVIDENCE_DIR": str(evidence), "DEV_SCRATCH_DIR": str(scratch)}
    if not capture:
        return subprocess.run(command, cwd=repo, pass_fds=(lease,), env=env).returncode
    with gzip.open(evidence / "output.log.gz", "xb", compresslevel=3) as log:
        with subprocess.Popen(command, cwd=repo, pass_fds=(lease,), env=env,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as process:
            while chunk := process.stdout.read1(64 * 1024):
                log.write(chunk)
                sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush()
        return process.returncode


def run(repo, store, suite, command, *, pin=False, capture=False):
    if not command or not SUITE.fullmatch(suite):
        raise ValueError("supply a simple suite name and a verification command")
    if store.resolve() != store:
        raise ValueError("refusing redirected verification storage")
    store.mkdir(mode=0o700, parents=True, exist_ok=True)
    with directory(store) as lease:
        fcntl.flock(lease, fcntl.LOCK_SH)
        folder = store / uuid.uuid4().hex
        folder.mkdir(mode=0o700)
        evidence = folder / "evidence"
        scratch = folder / "scratch"
        evidence.mkdir()
        scratch.mkdir()
        print(f"Verification run: {folder}", flush=True)
        start = time.time_ns()
        git = ["git", "--no-optional-locks", "-C", repo]
        head = subprocess.run([*git, "rev-parse", "--verify", "HEAD"], capture_output=True, text=True)
        status = subprocess.run([*git, "status", "--porcelain"], capture_output=True)
        code = execute(repo, command, evidence, scratch, lease, capture)
        with directory(folder.name, lease) as run_fd:
            receipt = {
                "version": 1, "id": folder.name, "suite": suite,
                "revision": head.stdout.strip() if head.returncode == 0 else None,
                "worktree_dirty": bool(status.stdout) if status.returncode == 0 else None,
                "pinned": pin, "started_ns": start, "finished_ns": time.time_ns(),
                "exit_code": code,
                "scratch_stamp": scratch_stamp(run_fd)[0] if not pin and code == 0 else None,
            }
            fd = os.open("receipt.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=run_fd)
            with os.fdopen(fd, "w") as out:
                json.dump(receipt, out, indent=2)
                out.write("\n")
        return code if code >= 0 else 128 - code


def completed(parent, name, now):
    """A malformed, missing, incomplete, failed or pinned result is never a candidate."""
    try:
        with directory(name, parent) as fd:
            if set(os.listdir(fd)) != {"receipt.json", "evidence", "scratch"}:
                return None
            for item in ("scratch", "evidence"):
                if not stat.S_ISDIR(os.stat(item, dir_fd=fd, follow_symlinks=False).st_mode):
                    return None
            f = os.open("receipt.json", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
            with os.fdopen(f) as source:
                s = os.fstat(f)
                if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or s.st_size > 4096:
                    return None
                record = json.load(source)
    except (OSError, ValueError, RecursionError):
        return None
    if not isinstance(record, dict) or record.get("id") != name or record.get("pinned") is not False:
        return None
    if any(type(record.get(k)) is not int for k in ("started_ns", "finished_ns", "version", "exit_code")):
        return None
    if record["version"] != 1 or record["exit_code"] != 0 or not 0 < record["started_ns"] <= record["finished_ns"] <= now:
        return None
    if not isinstance(record.get("suite"), str) or not SUITE.fullmatch(record["suite"]):
        return None
    if not isinstance(record.get("scratch_stamp"), str) or not re.fullmatch("[0-9a-f]{64}", record["scratch_stamp"]):
        return None
    return record


def sweep(store, *, apply=False, now_ns=None):
    """Only successful scratch ages out. Keep at least two successes per suite."""
    totals = {"eligible": 0, "removed": 0, "kept": 0, "candidates": []}
    if store.resolve() != store or not shutil.rmtree.avoids_symlink_attacks:
        raise ValueError("unsafe verification storage")
    if not store.exists():
        return totals
    now = time.time_ns() if now_ns is None else now_ns
    with directory(store) as parent:
        fcntl.flock(parent, fcntl.LOCK_EX | fcntl.LOCK_NB)
        groups = {}
        for name in os.listdir(parent):
            if (not re.fullmatch("[0-9a-f]{32}", name)
                    or not stat.S_ISDIR(os.stat(name, dir_fd=parent, follow_symlinks=False).st_mode)):
                continue
            with directory(name, parent) as folder:
                if "scratch" not in os.listdir(folder):
                    continue
            totals["kept"] += 1
            record = completed(parent, name, now)
            if record:
                groups.setdefault(record["suite"], []).append((record["finished_ns"], name, record))
        for records in groups.values():
            for finished, name, record in sorted(records, reverse=True)[KEEP_LATEST:]:
                if finished >= now - WEEK:
                    continue
                with directory(name, parent) as fd:
                    stamp, size = scratch_stamp(fd)
                    if stamp != record["scratch_stamp"] or completed(parent, name, now) != record:
                        continue
                    totals["candidates"].append({"suite": record["suite"], "id": name, "bytes": size})
                    totals["eligible"] += 1
                    if apply:
                        shutil.rmtree("scratch", dir_fd=fd)
                        totals["removed"] += 1
                        totals["kept"] -= 1
    return totals


def main():
    repo = Path(__file__).resolve().parents[1]
    store = repo / "target/verification/managed"
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    sub = parser.add_subparsers(dest="action", required=True)
    record = sub.add_parser("run", allow_abbrev=False)
    record.add_argument("--pin", action="store_true", help="also retain scratch indefinitely")
    record.add_argument("--capture", action="store_true", help="merge and gzip command output in evidence/")
    record.add_argument("suite")
    record.add_argument("command", nargs=argparse.REMAINDER)
    cleanup = sub.add_parser("sweep", allow_abbrev=False)
    cleanup.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        if args.action == "sweep":
            print(json.dumps(sweep(store, apply=args.apply)))
            return 0
        return run(repo, store, args.suite, args.command, pin=args.pin, capture=args.capture)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    sys.exit(main())
