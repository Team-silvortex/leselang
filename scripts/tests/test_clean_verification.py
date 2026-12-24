"""Exercise verification storage only in disposable checkouts."""

import fcntl
import gzip
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

from scripts import verification_storage as storage

TOOL = Path(__file__).resolve().parents[1] / "verification_storage.py"
CHILD = """
import os, sys
from pathlib import Path
Path(os.environ["DEV_EVIDENCE_DIR"], "result.txt").write_text("readback")
Path(os.environ["DEV_SCRATCH_DIR"], "build").mkdir()
Path(os.environ["DEV_SCRATCH_DIR"], "build/cache").write_text("temporary")
sys.exit(int(sys.argv[1]))
"""


class VerificationTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.store = self.root / "target/verification/managed"
        self.script = self.root / "scripts" / TOOL.name
        self.script.parent.mkdir()
        subprocess.run(["git", "init", "-q", self.root], check=True)
        shutil.copyfile(TOOL, self.script)

    def invoke(self, *args, expected=0):
        result = subprocess.run([sys.executable, "-B", self.script, *args], cwd=self.root,
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, expected, result.stdout + result.stderr)
        return result.stdout

    def record(self, suite="gui", status=0, pin=False):
        args = ["--pin"] if pin else []
        output = self.invoke("run", *args, suite, "--", sys.executable, "-c", CHILD,
                             str(status), "not-in-receipt", expected=status)
        return Path(output.split("Verification run: ")[1].splitlines()[0])

    def test_new_runs_separate_evidence_and_scratch_and_propagate_failure(self):
        runs = [self.record(), self.record(status=7), self.record(pin=True)]
        self.assertEqual(len(set(runs)), 3)
        for path, code, pinned in zip(runs, (0, 7, 0), (False, False, True)):
            self.assertEqual(path.parent, self.store)
            self.assertEqual((path/"evidence/result.txt").read_text(), "readback")
            self.assertEqual((path/"scratch/build/cache").read_text(), "temporary")
            raw = (path/"receipt.json").read_text()
            self.assertNotIn("not-in-receipt", raw)
            receipt = json.loads(raw)
            self.assertEqual(receipt["exit_code"], code)
            self.assertEqual(receipt["suite"], "gui")
            self.assertIs(receipt["pinned"], pinned)
            self.assertEqual(receipt["id"], path.name)
            self.assertGreaterEqual(receipt["finished_ns"], receipt["started_ns"])

    def sweep(self, days=8, apply=False):
        return storage.sweep(self.store, apply=apply, now_ns=time.time_ns() + days * 86400 * 10**9)

    def test_only_stale_scratch_beyond_two_successes_in_same_suite(self):
        legacy = self.store.parent / "release-older/scratch/notes"
        legacy.parent.mkdir(parents=True)
        legacy.write_text("unmanaged")
        old = self.record()
        for _ in range(2):
            self.record()
            self.record("offline")
        self.record("manual", pin=True)
        marked = self.record("manual")
        (marked / "KEEP").touch()
        for _ in range(2):
            self.record("manual")
        originals = {r: (r/"receipt.json").read_bytes() for r in self.store.iterdir()}
        self.assertEqual(self.sweep(days=6, apply=True)["removed"], 0)
        self.assertEqual(self.sweep()["eligible"], 1)
        self.assertTrue((old/"scratch/build/cache").exists())
        self.assertEqual(self.sweep(apply=True)["removed"], 1)
        self.assertFalse((old/"scratch").exists())
        self.assertEqual(self.sweep(apply=True)["removed"], 0)
        self.assertEqual(legacy.read_text(), "unmanaged")
        for r, receipt in originals.items():
            self.assertEqual((r/"receipt.json").read_bytes(), receipt)
            self.assertEqual((r/"evidence/result.txt").read_text(), "readback")
            if r != old:
                self.assertEqual((r/"scratch/build/cache").read_text(), "temporary")

    def test_incomplete_updated_or_redirected_scratch_is_held(self):
        runs = [self.record() for _ in range(9)]
        changed, linked, invalid, incomplete, foreign, redirect, failed = runs[:7]
        (changed/"scratch/build/cache").write_text("someone is using this again")
        (linked/"scratch/build/alias").symlink_to(self.root)
        (invalid/"receipt.json").write_text('{"id":')
        (incomplete/"receipt.json").unlink()
        receipt = foreign/"receipt.json"
        wrong = json.loads(receipt.read_text())
        wrong["version"] = 2
        receipt.write_text(json.dumps(wrong))
        scratch = redirect/"scratch"
        scratch.rename(self.root/"held")
        scratch.symlink_to(self.root/"held", target_is_directory=True)
        invalid_exit = failed/"receipt.json"
        wrong = json.loads(invalid_exit.read_text())
        wrong["exit_code"] = False
        invalid_exit.write_text(json.dumps(wrong))
        self.assertEqual(self.sweep(apply=True)["removed"], 0)
        self.assertTrue(all((r/"scratch/build/cache").exists() for r in runs))

    def test_active_verifier_excludes_sweep(self):
        for _ in range(3):
            self.record()
        fd = os.open(self.store, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, fd)
        fcntl.flock(fd, fcntl.LOCK_SH)
        with self.assertRaises(BlockingIOError):
            self.sweep(apply=True)
        self.assertEqual(len(list(self.store.glob("*/scratch"))), 3)

    def test_refuse_redirected_store_or_invalid_suite_and_no_implicit_creation(self):
        self.invoke("sweep")
        self.assertFalse(self.store.exists())
        self.invoke("run", "../bad", "--", sys.executable, "-c", "pass", expected=2)
        outside = self.root / "outside"
        outside.mkdir()
        (self.root / "target").symlink_to(outside, target_is_directory=True)
        self.invoke("run", "gui", "--", sys.executable, "-c", "pass", expected=2)
        self.invoke("sweep", "--apply", expected=2)
        self.assertEqual(list(outside.iterdir()), [])

    def test_capture_is_explicit_compressed_and_keeps_the_child_status(self):
        child = ("import sys; print('test output', flush=True); "
                 "print('failure detail', file=sys.stderr); sys.exit(9)")
        normal = self.invoke("run", "normal", "--", sys.executable, "-c", child, expected=9)
        plain = Path(normal.splitlines()[0].split(": ", 1)[1])
        self.assertEqual(list((plain/"evidence").iterdir()), [])
        recorded = self.invoke("run", "--capture", "checks", "--", sys.executable, "-c", child, expected=9)
        folder = Path(recorded.splitlines()[0].split(": ", 1)[1])
        self.assertIn("test output", recorded)
        self.assertIn("failure detail", recorded)
        with gzip.open(folder/"evidence/output.log.gz", "rt") as log:
            self.assertEqual(log.read(), "test output\nfailure detail\n")
        self.assertEqual(json.loads((folder/"receipt.json").read_text())["exit_code"], 9)

    def test_older_failure_and_partial_launch_survive_many_later_successes(self):
        failed = self.record(status=8)
        self.invoke("run", "gui", "--", self.root/"no-such-program", expected=2)
        incomplete, = [d for d in self.store.iterdir() if d != failed]
        for _ in range(3):
            self.record()
        self.assertEqual(self.sweep(apply=True)["removed"], 1)
        self.assertTrue((incomplete/"scratch").exists())
        self.assertEqual((failed/"scratch/build/cache").read_text(), "temporary")

    def test_preview_lists_selected_run_and_scratch_only(self):
        old = self.record()
        self.record()
        self.record()
        plan = self.sweep()
        self.assertEqual(plan.get("candidates"), [{"suite": "gui", "id": old.name, "bytes": 9}])
        self.assertEqual(self.sweep(apply=True)["removed"], 1)
        after = self.sweep()
        self.assertEqual(after["candidates"], [])
        self.assertEqual(after["kept"], 2)

    def test_receipt_distinguishes_dirty_source_from_clean_revision(self):
        git = ["git", "-C", self.root]
        (self.root/".gitignore").write_text("/target/\n")
        subprocess.run([*git, "add", "."], check=True)
        subprocess.run([*git, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                        "-c", "commit.gpgsign=false", "commit", "-qm", "fixture"], check=True)
        revision = subprocess.check_output([*git, "rev-parse", "HEAD"], text=True).strip()
        clean = json.loads((self.record()/"receipt.json").read_text())
        self.assertEqual(clean["revision"], revision)
        self.assertIs(clean.get("worktree_dirty"), False)
        (self.root/"new-source").touch()
        dirty = json.loads((self.record()/"receipt.json").read_text())
        self.assertEqual(dirty["revision"], revision)
        self.assertIs(dirty.get("worktree_dirty"), True)
