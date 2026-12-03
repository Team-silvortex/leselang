"""Protocol boundaries that a conforming real worker does not cross."""

import asyncio
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

import meter


fixture = json.loads((Path(__file__).resolve().parents[2] /
                      "fixtures/application-operations/two-effects.json").read_text(encoding="utf-8"))


def request(serial, operation, arguments):
    return dict(agent_worker_version=4, kind="request", challenge=f"{serial:064x}",
                request=dict(transport_version=1, window="meter", epoch="python", session="test",
                             request_id=serial, budget_ms=5000, operation=operation, arguments=arguments))


def worker_with(frames, code=1):
    stdout = asyncio.StreamReader()
    for frame in frames:
        stdout.feed_data(meter.encode(frame) + b"\n")
    stdout.feed_eof()
    return SimpleNamespace(stdout=stdout, stdin=SimpleNamespace(write=Mock(), drain=AsyncMock()), returncode=None,
                           wait=AsyncMock(return_value=code))


async def run_exchange(worker, app):
    with patch.object(meter.uuid, "uuid4", return_value=SimpleNamespace(hex="test")):
        return await meter.exchange(worker, fixture["operations"], fixture["source"], fixture["arguments"],
                                    fixture["grants"], app)


class TerminalChecks(unittest.IsolatedAsyncioTestCase):
    async def test_worker_exit_before_dispatch_preserves_only_earlier_writes(self):
        add = request(1, "meter.add", {"amount": "1"})
        read = request(2, "meter.read", {})
        report = dict(agent_worker_version=4, kind="report", report_json=json.dumps({
            "schema_version": 1, "kind": "operation_task_run", "profile": meter.PROFILE,
            "result": {"type": "integer", "value": "11"}, "effects": 2, "fuel_remaining": 9994,
        }))
        # Wait for start, then for one reply before sending each subsequent frame.
        peer = """
import sys
for frame in sys.argv[1:]:
    if not sys.stdin.buffer.readline():
        sys.exit(2)
    print(frame, flush=True)
"""
        for frames, writes, reads in [([add], 0, 0), ([add, read], 1, 0), ([add, read, report], 1, 1)]:
            with self.subTest(frames=len(frames)):
                worker = await asyncio.create_subprocess_exec(
                    sys.executable, "-c", peer, *map(json.dumps, frames),
                    stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
                app = meter.Meter("10", "balance")
                readuntil = worker.stdout.readuntil
                remaining = len(frames)

                async def read_frame(separator):
                    nonlocal remaining
                    frame = await readuntil(separator)
                    remaining -= 1
                    if remaining == 0:
                        # The last frame is buffered and direct child exit is already observable.
                        await worker.wait()
                    return frame

                try:
                    with patch.object(worker.stdout, "readuntil", read_frame):
                        exchange = asyncio.wait_for(run_exchange(worker, app), 5)
                        if frames[-1]["kind"] == "report":
                            self.assertEqual((await exchange)["outcome"], "reported")
                        else:
                            with self.assertRaisesRegex(ValueError, "^worker exited before dispatch$"):
                                await exchange
                finally:
                    if worker.returncode is None:
                        worker.kill()
                    await worker.communicate()
                self.assertEqual(app.observations(), dict(add_calls=writes, read_calls=reads,
                                                         committed_writes=writes, balance=str(10 + writes)))

    async def test_balance_overflow_is_rejected_before_commit(self):
        for write_reply in ("balance", "string"):
            with self.subTest(write_reply=write_reply):
                app = meter.Meter(str(meter.MAX_U64), write_reply)
                worker = worker_with([request(1, "meter.add", {"amount": "1"}),
                                      dict(agent_worker_version=4, kind="error", error="balance_overflow")])
                observed = await run_exchange(worker, app)
                self.assertEqual(observed, dict(outcome="failed", add_calls=1, read_calls=0,
                                                committed_writes=0, balance=str(meter.MAX_U64)))
                reply = json.loads(worker.stdin.write.call_args.args[0])["reply"]
                self.assertEqual((reply["status"], reply["value"], reply["error"]),
                                 ("rejected", None, "balance_overflow"))

    async def test_uncertain_write_disallows_a_followup_read_or_success_report(self):
        for followup in (request(2, "meter.read", {}), dict(agent_worker_version=4, kind="report")):
            with self.subTest(kind=followup["kind"]):
                app = meter.Meter("10", "string")
                worker = worker_with([request(1, "meter.add", {"amount": "1"}), followup])
                with self.assertRaisesRegex(ValueError, "expected error terminal"):
                    await run_exchange(worker, app)
                self.assertEqual(app.observations(),
                                 dict(add_calls=1, read_calls=0, committed_writes=1, balance="11"))
                self.assertEqual(worker.stdin.write.call_count, 2)  # start and uncertain reply
                reply = json.loads(worker.stdin.write.call_args.args[0])["reply"]
                self.assertEqual(reply["status"], "uncertain")

    async def test_signal_death_cannot_validate_an_error_terminal(self):
        worker = worker_with([dict(agent_worker_version=4, kind="error", error="denied")], code=-9)
        with self.assertRaisesRegex(ValueError, "invalid worker error"):
            await run_exchange(worker, meter.Meter("10", "balance"))

    async def test_oversized_inner_request_stops_before_dispatch(self):
        app = meter.Meter("10", "balance")
        worker = worker_with([request(1, "meter.add", {"amount": "1" * (32 * 1024)})])
        with self.assertRaisesRegex(ValueError, "oversized inner request"):
            await run_exchange(worker, app)
        self.assertEqual(app.add_calls, 0)


if __name__ == "__main__":
    unittest.main()
