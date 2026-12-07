"""Build the instrumented effect-arguments benchmark from a private source copy."""

import argparse
import json
from pathlib import Path
import shutil
import subprocess
import tempfile


def build(checkout, output, mode):
    if output.exists():
        raise FileExistsError(output)
    instrumentation = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(prefix="lese-second-poll-") as temp:
        scratch = Path(temp)
        source = scratch / "source"
        shutil.copytree(checkout / "crates", source / "crates")
        for file in ("Cargo.toml", "Cargo.lock", "rust-toolchain.toml"):
            shutil.copy2(checkout / file, source / file)

        patch_name, profile = {
            "poll": ("markers.patch", "second_poll_profile.rs"),
            "prepare": ("prepare.patch", "prepare.rs"),
            "operand": ("operand.patch", "operand.rs"),
        }[mode]
        # Markers next to the storage being compared anchor on its unchanged side.
        patch_args = [] if mode == "poll" else ["--unidiff-zero"]
        with (instrumentation / patch_name).open("rb") as patch:
            subprocess.run(
                ["git", "apply", "--no-index", *patch_args, "-"],
                cwd=source, stdin=patch, check=True,
            )
        hir = source / "crates/leselang-hir-core/src"
        bench_support = source / "crates/leselang-vm/benches/support"
        shutil.copy2(instrumentation / "stamps.rs", hir / "second_poll_stamps.rs")
        shutil.copy2(instrumentation / "measure.rs", bench_support / "effect_phases.rs")
        shutil.copy2(instrumentation / profile, bench_support / "second_poll_profile.rs")

        # Cargo prints the executable path in the compiler-artifact message.
        result = subprocess.run(
            [
                "cargo", "bench", "--locked", "--offline", "-p", "leselang-vm",
                "--bench", "effect-arguments", "--no-run", "--message-format=json-render-diagnostics",
                "--target-dir", str(scratch / "build"),
            ],
            cwd=source, check=True, text=True, stdout=subprocess.PIPE,
        )
        artifacts = (json.loads(line) for line in result.stdout.splitlines())
        executables = [
            message["executable"] for message in artifacts
            if message["reason"] == "compiler-artifact"
            and message["target"]["name"] == "effect-arguments" and message["executable"]
        ]
        if len(executables) != 1:
            raise RuntimeError(f"expected one effect-arguments benchmark, found {len(executables)}")
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(executables[0], output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path, help="LeseLang source tree to measure")
    parser.add_argument("output", type=Path, help="new path for the instrumented executable")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--prepare", dest="mode", action="store_const", const="prepare",
        help="measure inside request preparation",
    )
    mode.add_argument(
        "--operand", dest="mode", action="store_const", const="operand",
        help="measure evaluation and storage of a supplied operand",
    )
    parser.set_defaults(mode="poll")
    args = parser.parse_args()
    build(args.checkout.resolve(), args.output.resolve(), args.mode)
