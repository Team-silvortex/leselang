#!/usr/bin/env python3
"""Preview or remove Cargo build caches in this checkout (macOS/Linux)."""

import argparse
from contextlib import ExitStack
import fcntl
import os
from pathlib import Path
import re
import shutil
import stat


ROOT = Path(__file__).resolve().parents[1]
PROFILES = {"lean": "lean", "release": "release", "wasm": "wasm32-unknown-unknown/release"}
CACHES = ("deps", "incremental", "build", ".fingerprint")
PROJECT_MARKERS = {"CACHEDIR.TAG", "target", ".git", "Cargo.toml", ".cargo-lock"}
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
        if name in PROJECT_MARKERS:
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


def example_cache(stack, parent, profile):
    """Keep the named executable and require rustc's two matching dep-info rules."""
    try:
        directory = open_child(stack, parent, "examples", directory=True)
    except FileNotFoundError:
        return
    path = profile / "examples"
    names = set(os.listdir(directory))
    if names & PROJECT_MARKERS:
        raise ValueError(f"Nested project or cache: {path}")
    for name in sorted(names):
        match = re.fullmatch(r"([A-Za-z0-9_][A-Za-z0-9_-]*)-[0-9a-f]{16}", name)
        if not match:
            continue
        plain = match[1]
        if not {plain, plain + ".d", name + ".d"} <= names:
            continue
        binary = os.stat(name, dir_fd=directory, follow_symlinks=False)
        named = os.stat(plain, dir_fd=directory, follow_symlinks=False)
        if binary.st_nlink != 1 or not all(stat.S_ISREG(f.st_mode) and f.st_mode & 0o111
                                           for f in (named, binary)):
            continue
        with ExitStack() as files:
            named_dep = open_child(files, directory, plain + ".d")
            dep = open_child(files, directory, name + ".d")
            if not os.read(named_dep, 4096).startswith(os.fsencode(ROOT / path / plain) + b": "):
                continue
            target = os.fsencode(ROOT / path / name)
            rules = os.read(dep, 65536)
            if not rules.startswith(target + b".d: ") or b"\n" + target + b": " not in rules:
                continue
            info = os.fstat(dep)
        yield directory, path / name, binary, binary.st_blocks * 512
        yield directory, path / (name + ".d"), info, info.st_blocks * 512


def clean(profile, apply, include_example_cache=False):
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
            if include_example_cache:
                plan.extend(example_cache(stack, parent, path))
        # No mutation until every selected tree passes preflight.
        for _, path, info, _ in plan:
            if (ROOT / path).resolve() != ROOT / path or not os.path.samestat(info, (ROOT / path).lstat()):
                raise ValueError(f"Cache moved during inspection: {path}")
        print("Removing" if apply else "Preview (use --apply to remove)")
        for _, path, _, size in plan:
            print(f"{size / 2**20:9.1f} MiB  {path}")
        print(f"Estimated total: {sum(row[3] for row in plan) / 2**20:.1f} MiB", flush=True)
        if apply:
            for parent, path, info, _ in plan:
                if stat.S_ISDIR(info.st_mode):
                    shutil.rmtree(path.name, dir_fd=parent)
                else:
                    os.unlink(path.name, dir_fd=parent)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--profile", choices=["all", "lean", "release", "wasm"], default="all")
    parser.add_argument("--include-example-cache", action="store_true",
                        help="also select hashed example executables with matching Cargo dep-info")
    parser.add_argument("--apply", action="store_true", help="delete the listed caches")
    args = parser.parse_args()
    try:
        clean(args.profile, args.apply, args.include_example_cache)
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
