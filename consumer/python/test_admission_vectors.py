"""Exercise portable scalar-v4 byte vectors at their receiving boundary."""

import asyncio
import hashlib
import json
from pathlib import Path
import runpy
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch
import uuid

import meter


ROOT = Path(__file__).resolve().parents[2]
CORPUS = ROOT / "fixtures/application-operations/consumer-admission-v1"


class AdmissionVectors(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.corpus = json.loads((CORPUS / "cases.json").read_text(encoding="utf-8"))
        generator = runpy.run_path(str(CORPUS / "emit.py"))
        cls.emit = staticmethod(generator["emit"])
        cls.task = staticmethod(generator["task"])

    def test_vector_ids_and_generated_bytes(self):
        cases = self.corpus["cases"]
        routes = {case["id"]: (case["recipient"], case["expected"]["admit"]) for case in cases}
        self.assertEqual(len(routes), len(cases))
        self.assertEqual(routes, {
            "start-frame-at-limit": ("worker", True),
            "start-frame-one-over": ("worker", False),
            "request-frame-at-limit": ("host", True),
            "request-frame-one-over": ("host", False),
            "report-frame-at-limit": ("host", True),
            "report-frame-one-over": ("host", False),
            "compact-inner-at-limit": ("host", True),
            "compact-inner-one-over": ("host", False),
            "report-text-at-limit": ("host", True),
            "report-text-one-over": ("host", False),
            "duplicate-argument": ("host", False),
            "u64-max": ("host", True),
            "u64-leading-zero": ("host", False),
            "u64-overflow": ("host", False),
            "report-leading-bom": ("host", False),
            "report-string-feff": ("host", True),
        })
        for field, limit in [("start", 131072), ("request", 65536), ("report", 524288)]:
            for suffix, length in [("at-limit", limit), ("one-over", limit + 1)]:
                name = field + "-frame-" + suffix
                case = next(case for case in cases if case["id"] == name)
                line = self.emit(self.corpus, case).splitlines(keepends=True)[0]
                self.assertEqual(len(line), length, name)
                self.assertTrue(line.endswith(b"\n"), name)
        for case in cases:
            data = self.emit(self.corpus, case)
            self.assertEqual(hashlib.sha256(data).hexdigest(), case["sha256"], case["id"])
            if "inner_bytes" in case:
                req = json.loads(data.split(b"\n", 1)[0])["request"]
                size = len(json.dumps(req, ensure_ascii=False, separators=(",", ":")).encode())
                self.assertEqual(size, case["inner_bytes"], case["id"])
            if "report_bytes" in case:
                self.assertEqual(len(json.loads(data)["report_json"].encode()), case["report_bytes"], case["id"])
            if "raw_arguments" in case:
                self.assertIn(case["raw_arguments"].encode(), data, case["id"])

    async def test_decoder_vectors_against_the_python_host(self):
        for case in self.corpus["cases"]:
            if case["recipient"] != "host":
                continue
            with self.subTest(id=case["id"]):
                data = self.emit(self.corpus, case)
                stdout = asyncio.StreamReader(limit=512 * 1024 + 1)
                stdout.feed_data(data)
                stdout.feed_eof()
                worker = SimpleNamespace(stdout=stdout, stdin=SimpleNamespace(write=Mock(), drain=AsyncMock()),
                                         returncode=None, wait=AsyncMock(return_value=0))
                calls, commits = [], []

                def dispatch(name, arguments):
                    calls.append(name)
                    if name == "meter.add":
                        commits.append(arguments["amount"])
                        return arguments["amount"]
                    if name == "meter.note":
                        commits.append((arguments["a"], arguments["b"]))
                        return None
                    raise AssertionError(name)

                scope = self.corpus["scope"]
                source, args = self.task(self.corpus, case)
                with patch.object(uuid, "uuid4", return_value=SimpleNamespace(hex=scope["session"])):
                    operation = meter.sdk.exchange(worker, window=scope["window"], epoch=scope["epoch"],
                                                   source=source, operations=self.corpus["operations"],
                                                   grants=self.corpus["grants"], arguments=args, dispatch=dispatch)
                    expected = case["expected"]
                    if expected["admit"]:
                        result = await operation
                        self.assertEqual(result["result"], expected["result"])
                        self.assertEqual(result["effects"], len(calls))
                    else:
                        with self.assertRaises(ValueError):
                            await operation
                self.assertEqual((len(calls), len(commits)), (expected["dispatches"], expected["commits"]))

    async def test_start_frame_vectors_against_the_real_worker(self):
        for case in self.corpus["cases"]:
            if case["recipient"] != "worker":
                continue
            with self.subTest(id=case["id"]):
                worker = await asyncio.create_subprocess_exec(
                    str(ROOT / "target/lean/leselang-agent-worker"), "--serve",
                    stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
                try:
                    worker.stdin.write(self.emit(self.corpus, case))
                    await worker.stdin.drain()
                    terminal = json.loads(await asyncio.wait_for(worker.stdout.readline(), 5))
                    expected = case["expected"]
                    self.assertEqual(terminal["kind"], "report" if expected["admit"] else "error")
                    if expected["admit"]:
                        report = json.loads(terminal["report_json"])
                        self.assertEqual(report["effects"], expected["dispatches"])
                        self.assertEqual(report["result"], expected["result"])
                    self.assertEqual(await asyncio.wait_for(worker.wait(), 5) == 0, expected["admit"])
                    self.assertEqual(await worker.stdout.read(), b"")
                    self.assertEqual((expected["dispatches"], expected["commits"]), (0, 0))
                finally:
                    if worker.returncode is None:
                        worker.kill()
                    await worker.communicate()
