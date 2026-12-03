#!/usr/bin/env python3
"""Preview or clean Tauri-only dependencies in the repository's lean build cache."""

import argparse
import subprocess
import sys
import tomllib
from collections import Counter
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
TAURI = Path("hosts/tauri")
CARGO = ["--locked", "--offline", "--manifest-path", str(TAURI / "Cargo.toml")]


def output(command):
    return subprocess.check_output(command, cwd=ROOT, text=True)


def native_packages(*options):
    tree = output(["cargo", "tree", *CARGO, "--target", "host-tuple", "--prefix", "none",
                   "--format", "{p}", "--edges", "normal,build,dev", *options])
    return {tuple(line.split()[:2]) for line in tree.splitlines()}


def desktop_specs():
    protected = {name for name, _ in native_packages("--no-default-features")}
    lockfiles = output(["git", "ls-files", "-z", "--", "Cargo.lock", ":(glob)**/Cargo.lock"])
    locks = {Path(name) for name in lockfiles.split("\0") if name}
    tauri_lock = TAURI / "Cargo.lock"
    if tauri_lock not in locks or Path("Cargo.lock") not in locks:
        raise SystemExit("Expected tracked Tauri and language workspace lockfiles.")
    for lock in locks - {tauri_lock}:
        packages = tomllib.loads((ROOT / lock).read_text(encoding="utf-8"))["package"]
        protected.update(package["name"] for package in packages)
    # Qualify ambiguous specs with native versions so Cargo resolves offline.
    # Cargo can remove all versions of a selected name, hence the name-level exclusion.
    versions = tomllib.loads((ROOT / tauri_lock).read_text(encoding="utf-8"))["package"]
    counts = Counter(package["name"] for package in versions)
    selected_versions = dict(sorted(native_packages()))
    return [name if counts[name] == 1 else f"{name}@{version.removeprefix('v')}"
            for name, version in selected_versions.items() if name not in protected]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="run Cargo clean after its preview")
    args = parser.parse_args()
    target = ROOT / "target"
    lean = target / "lean"
    if lean.resolve() != lean:
        raise SystemExit("Refusing a redirected repository target/lean.")
    specs = desktop_specs()
    if not specs:
        print("No desktop-only packages.")
        return
    command = ["cargo", "clean", *CARGO, "--target-dir", str(target), "--profile", "lean"]
    for spec in specs:
        command.extend(["--package", spec])
    preview = subprocess.run([*command, "--dry-run", "--verbose", "--color", "never"],
                             cwd=ROOT, capture_output=True, text=True)
    if preview.returncode:
        sys.exit(preview.stderr)
    cache_dirs = {lean / name for name in ("deps", "build", ".fingerprint", "incremental")}
    for line in preview.stdout.splitlines():
        path = Path(line).resolve()
        if cache_dirs.isdisjoint(path.parents):
            sys.exit(f"Refusing Cargo output outside the lean dependency cache: {path}")
    print(preview.stderr.strip(), flush=True)
    if args.apply and preview.stdout.strip():
        subprocess.run(command, cwd=ROOT, check=True)


if __name__ == "__main__":
    main()
