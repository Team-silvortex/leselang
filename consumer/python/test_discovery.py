"""A read-only compatibility check for a separately supplied scalar worker."""

import asyncio
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest

import check_discovery as check


ROOT = Path(__file__).resolve().parents[2]
BASE = json.loads((ROOT / "fixtures/application-operations/worker-capabilities-v1.json").read_bytes())


class DiscoveryChecks(unittest.TestCase):
    def test_additions_and_extra_capacity_leave_target_limits_fixed(self):
        caps = copy.deepcopy(BASE)
        caps["profiles"].append("future.profile")
        caps["limits"].update(max_requests=512, new_limit=1024)
        caps["catalog"]["max_operations"] = 96
        caps["new_metadata"] = {"version": 2.5}
        del caps["compile_diagnostics"]
        self.assertEqual(check.meter_policy(caps), {
            "status": "compatible", "profile": "lese.operations", "operations": 2, "max_requests": 2,
        })
        caps["catalog"]["max_operations"] = caps["limits"]["max_requests"] = 2
        self.assertEqual(check.meter_policy(caps)["status"], "compatible")

    def test_unmet_requirements_stop_admission(self):
        for path, value in (
            (("schema_version",), 2), (("schema_version",), True), (("agent_worker_version",), 5),
            (("default_profile",), "new.profile"), (("profiles",), ["javascript.operations"]),
            (("entry", "arguments"), "positional"), (("entry", "allow_nul"), 0),
            (("scalar_encodings", "integer"), "number"),
            (("limits", "initial_fuel"), 10_001), (("limits", "exchange_timeout_ms"), 4999),
            (("catalog", "max_operations"), 1), (("catalog", "min_operations"), 3),
            (("limits", "max_requests"), 1), (("limits", "max_requests"), True),
            (("limits", "max_inner_message_bytes"), None),
        ):
            with self.subTest(path=path, value=value):
                caps = copy.deepcopy(BASE)
                parent = caps if len(path) == 1 else caps[path[0]]
                if value is None:
                    del parent[path[-1]]
                else:
                    parent[path[-1]] = value
                with self.assertRaisesRegex(ValueError, path[-1]):
                    check.meter_policy(caps)

    def test_failed_query_is_unavailable_even_with_plausible_stdout(self):
        with tempfile.TemporaryDirectory() as directory:
            receipt = Path(directory) / "calls"
            obsolete = ("import sys; from pathlib import Path; p = Path(sys.argv[1]); "
                        "p.open('ab').write(repr((sys.argv[2:], sys.stdin.read())).encode()); "
                        f"print({json.dumps(BASE)!r}); sys.exit(1)")
            result = asyncio.run(check.inspect_worker(sys.executable, "-c", obsolete, str(receipt)))
            self.assertEqual(result, {"status": "unavailable"})
            self.assertEqual(receipt.read_text(), repr((["--describe-operations"], "")))

    def test_real_worker_query(self):
        name = "leselang-agent-worker.exe" if sys.platform == "win32" else "leselang-agent-worker"
        result = asyncio.run(check.inspect_worker(str(ROOT / "target/lean" / name)))
        self.assertEqual(result["status"], "compatible")

    def test_oversized_query_is_stopped_while_the_worker_is_still_running(self):
        emitter = ("import sys, time; sys.stdout.buffer.write(b'x' * 131073); "
                   "sys.stdout.buffer.flush(); time.sleep(60)")
        self.assertEqual(asyncio.run(check.inspect_worker(sys.executable, "-c", emitter))["status"], "incompatible")

    def test_additive_metadata_still_requires_a_single_valid_json_record(self):
        original = json.dumps(BASE).encode()
        for malformed in (original + b"\n{}\n", original[:-1] + b',"future":NaN}\n',
                          original[:-1] + b',"schema_version":1}\n'):
            with self.subTest(malformed=malformed[-32:]):
                emit = f"import sys; sys.stdout.buffer.write({malformed!r})"
                self.assertEqual(asyncio.run(check.inspect_worker(sys.executable, "-c", emit))["status"], "incompatible")
