"""Use only public SDK files from an application directory outside the checkout."""

import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]


class ExternalSdk(unittest.TestCase):
    def test_new_application_roundtrips_all_six_scalar_types(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory)
            sdk = app / "sdk"
            sdk.mkdir()
            for module in (ROOT / "packages/python").glob("*.py"):
                shutil.copy(module, sdk)
            shutil.copy(Path(__file__).with_name("sdk_probe.py"), app)
            result = subprocess.run(
                [sys.executable, "-S", "-B", "sdk_probe.py", str(ROOT / "target/lean/leselang-agent-worker")],
                cwd=app, env={**os.environ, "PYTHONPATH": str(sdk)},
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=30,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
