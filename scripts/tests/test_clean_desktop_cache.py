import runpy
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "clean-desktop-cache.py"


class DesktopCacheTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.main = runpy.run_path(str(SCRIPT))["main"]
        self.module = self.main.__globals__
        self.module["ROOT"] = self.root

    def test_other_workspace_protects_every_version_of_a_name(self):
        locks = {
            "Cargo.lock": [("shared", "1.0.0")],
            "hosts/tauri/Cargo.lock": [("shared", "2.0.0"), ("gui", "1.0.0"), ("gui", "2.0.0")],
        }
        for filename, packages in locks.items():
            path = self.root / filename
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("".join(f'[[package]]\nname="{name}"\nversion="{version}"\n'
                                    for name, version in packages), encoding="utf-8")
        graph = {(name, "v" + version) for name, version in locks["hosts/tauri/Cargo.lock"]}
        with patch.dict(self.module, {
            "output": lambda command: "\0".join(locks),
            "native_packages": lambda *options: set() if options else graph,
        }):
            specs = self.module["desktop_specs"]()
        self.assertEqual(len(specs), 1)
        self.assertIn(specs[0], {"gui@1.0.0", "gui@2.0.0"})

    def test_apply_refuses_any_preview_path_outside_dependency_caches(self):
        lean = self.root / "target/lean"
        deps = lean / "deps"
        deps.mkdir(parents=True)
        elsewhere = self.root / "other-project"
        elsewhere.mkdir()
        (deps / "elsewhere").symlink_to(elsewhere, target_is_directory=True)
        for path in (self.root / "target/release/deps/libgui.rlib",
                     lean / "examples/agent_worker", deps / "elsewhere/artifact"):
            with self.subTest(path=path):
                preview = subprocess.CompletedProcess([], 0, f"{deps}/libgui.rlib\n{path}\n", "")
                with (patch.dict(self.module, {"desktop_specs": lambda: ["gui"]}),
                      patch.object(sys, "argv", [str(SCRIPT), "--apply"]),
                      patch.object(subprocess, "run", return_value=preview) as run):
                    with self.assertRaisesRegex(SystemExit, "outside the lean dependency cache"):
                        self.main()
                    run.assert_called_once()
                    self.assertIn("--dry-run", run.call_args.args[0])


if __name__ == "__main__":
    unittest.main()
