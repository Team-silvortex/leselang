import fcntl
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "clean-build-cache.py"
TAG = "Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag created by cargo.\n"
LOCKS = (".cargo-lock", ".cargo-build-lock", ".cargo-artifact-lock")


class BuildCacheTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.script = self.root / "scripts" / SCRIPT.name
        self.script.parent.mkdir()
        shutil.copyfile(SCRIPT, self.script)
        self.target = self.root / "target"
        self.lean = self.target / "lean"
        self.release = self.target / "release"
        self.wasm = self.target / "wasm32-unknown-unknown" / "release"
        self.profiles = (self.lean, self.release, self.wasm)
        self.caches = ("deps", "build", ".fingerprint", "incremental")
        for profile in self.profiles:
            profile.mkdir(parents=True)
            (profile.parent / "CACHEDIR.TAG").write_text(TAG)
            for lock in LOCKS:
                (profile / lock).touch()
            for cache in self.caches:
                (profile / cache).mkdir()
                (profile / cache / "artifact").write_text("compiled")
        self.kept = ("lean/leselang-agent-worker", "lean/examples/agent_worker",
                     "release/leselang", "wasm32-unknown-unknown/release/module.wasm",
                     "debug/deps/example", "lean/debug/deps/example", "some.app/bin",
                     "verification/old-target/lean/deps/artifact", "browser-wasm/draft.html")
        for name in self.kept:
            path = self.target / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("keep")

    def run_tool(self, *args, refuse=False):
        result = subprocess.run(
            [sys.executable, "-B", self.script, *args], cwd=self.root, timeout=10,
            env={**os.environ, "CARGO_TARGET_DIR": str(self.root / "unrelated")},
            capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, not refuse, result.stdout + result.stderr)
        if refuse:
            self.assertNotIn("Traceback", result.stderr)
            self.assertTrue((self.lean / "deps/artifact").is_file())
        return result.stdout

    def test_default_preview_and_explicit_profile_cleanup_preserve_named_outputs(self):
        before = sorted(self.target.rglob("*"))
        report = self.run_tool()
        self.assertIn("Preview", report)
        for profile in self.profiles:
            for cache in self.caches:
                self.assertIn(str((profile / cache).relative_to(self.root)), report)
        self.assertEqual(sorted(self.target.rglob("*")), before)
        self.run_tool("--profile", "lean", "--apply")
        self.assertFalse((self.lean / "deps").exists())
        self.assertTrue((self.release / "deps/artifact").exists())
        self.assertTrue((self.wasm / "deps/artifact").exists())
        self.run_tool("--apply")
        self.run_tool("--apply")
        for profile in self.profiles:
            for cache in self.caches:
                self.assertFalse((profile / cache).exists())
            for lock in LOCKS:
                self.assertTrue((profile / lock).is_file())
        for name in self.kept:
            self.assertEqual((self.target / name).read_text(), "keep")

    def test_refuses_redirects_at_each_level_and_nested_cargo_roots_before_deleting(self):
        for path in (self.target, self.wasm.parent, self.release, self.release / "deps",
                     self.release / "deps/artifact", self.release / LOCKS[1],
                     self.wasm.parent / "CACHEDIR.TAG"):
            with self.subTest(path=path):
                moved = self.root / "external"
                path.rename(moved)
                path.symlink_to(moved)
                try:
                    self.run_tool("--apply", refuse=True)
                finally:
                    path.unlink()
                    moved.rename(path)
        nested = self.wasm / "build" / "private"
        nested.mkdir()
        (nested / "CACHEDIR.TAG").write_text(TAG)
        self.run_tool("--apply", refuse=True)
        self.assertTrue((nested / "CACHEDIR.TAG").exists())

    def test_missing_or_non_cargo_tags_and_unrecognized_profiles_are_refused(self):
        self.run_tool("--profile", "../other", "--apply", refuse=True)
        tag = self.wasm.parent / "CACHEDIR.TAG"
        tag.unlink()
        self.run_tool("--apply", refuse=True)
        tag.write_text(TAG.splitlines()[0] + "\n# other tool\n")
        self.run_tool("--apply", refuse=True)

    def test_apply_must_be_spelled_out(self):
        self.run_tool("--app", refuse=True)

    def test_all_cargo_locks_are_checked_before_any_cleanup(self):
        for lock in LOCKS:
            with self.subTest(lock=lock), (self.wasm / lock).open("r+b") as handle:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                self.run_tool("--apply", refuse=True)
        for lock in LOCKS:
            (self.release / lock).unlink()
        self.run_tool("--apply", refuse=True)


if __name__ == "__main__":
    unittest.main()
