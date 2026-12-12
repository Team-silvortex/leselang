#!/usr/bin/env python3
"""Preview or remove complete Cargo dependency caches in this checkout (macOS/Linux)."""

import argparse
from contextlib import ExitStack
import fcntl
import os
from pathlib import Path
import shutil
import stat


ROOT = Path(__file__).resolve().parents[1]
PROFILES = {"lean": "lean", "release": "release", "wasm": "wasm32-unknown-unknown/release"}
CACHES = ("deps", "incremental", "build", ".fingerprint")
LOCKS = {".cargo-lock", ".cargo-artifact-lock", ".cargo-build-lock"}
TAG = (b"Signature: 8a477f597d28d172789f06886806bc55\n"
       b"# This file is a cache directory tag created by cargo.\n")


def open_child(stack, parent, name, *, directory=False):
    # All calls operate one component at a time relative to an open parent.
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(name, flags | (os.O_DIRECTORY if directory else 0), dir_fd=parent)
    stack.callback(os.close, fd)
    info = os.fstat(fd)
    if info.st_dev != os.fstat(parent).st_dev:
        raise ValueError(f"Cross-device path: {name}")
    if not directory and (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1):
        raise ValueError(f"Expected a private regular file: {name}")
    return fd


def profile_dir(stack, root, path):
    parent = root
    for part in path.parts:
        try:
            parent = open_child(stack, parent, part, directory=True)
        except FileNotFoundError:
            return None
        if part != path.name:
            tag = open_child(stack, parent, "CACHEDIR.TAG")
            if os.read(tag, len(TAG)) != TAG:
                raise ValueError(f"Missing Cargo signature under {part}")
    # The pinned Cargo creates three locks per profile. Keep every lock
    # through validation and removal, even when multiple profiles are selected.
    extra = {n for n in os.listdir(parent) if n.startswith(".cargo-") and n.endswith("-lock")}
    for name in sorted(LOCKS | extra):
        lock = open_child(stack, parent, name)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError(f"Busy Cargo profile: {path}/{name}") from None
    return parent


def inspect_tree(directory, path):
    size = 0
    for name in os.listdir(directory):
        entry = os.stat(name, dir_fd=directory, follow_symlinks=False)
        if name in ("CACHEDIR.TAG", "target", ".git", "Cargo.toml", ".cargo-lock"):
            raise ValueError(f"Nested project or cache: {path / name}")
        if stat.S_ISDIR(entry.st_mode):
            with ExitStack() as stack:
                child = open_child(stack, directory, name, directory=True)
                size += inspect_tree(child, path / name)
        elif stat.S_ISREG(entry.st_mode):
            size += entry.st_blocks * 512
        else:
            raise ValueError(f"Unexpected link or special file: {path / name}")
    return size


def clean(profile, apply):
    if not shutil.rmtree.avoids_symlink_attacks:
        raise ValueError("Directory-relative removal is unavailable")
    plan = []
    with ExitStack() as stack:
        root = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        stack.callback(os.close, root)
        for key, suffix in PROFILES.items():
            if profile not in ("all", key):
                continue
            path = Path("target") / suffix
            parent = profile_dir(stack, root, path)
            if parent is None:
                continue
            for name in CACHES:
                try:
                    child = open_child(stack, parent, name, directory=True)
                except FileNotFoundError:
                    continue
                plan.append((parent, path / name, os.fstat(child), inspect_tree(child, path / name)))
        # No mutation until every selected tree passes preflight.
        for _, path, info, _ in plan:
            if (ROOT / path).resolve() != ROOT / path or not os.path.samestat(info, (ROOT / path).lstat()):
                raise ValueError(f"Cache moved during inspection: {path}")
        print("Removing" if apply else "Preview (use --apply to remove)")
        for _, path, _, size in plan:
            print(f"{size / 2**20:9.1f} MiB  {path}")
        print(f"Estimated total: {sum(row[3] for row in plan) / 2**20:.1f} MiB", flush=True)
        if apply:
            for parent, path, _, _ in plan:
                shutil.rmtree(path.name, dir_fd=parent)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--profile", choices=["all", "lean", "release", "wasm"], default="all")
    parser.add_argument("--apply", action="store_true", help="delete the listed directories")
    args = parser.parse_args()
    try:
        clean(args.profile, args.apply)
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
