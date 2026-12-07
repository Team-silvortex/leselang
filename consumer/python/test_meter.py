"""Protocol boundaries that a conforming real worker does not cross."""

import asyncio
import json
from pathlib import Path
import sys
import time
from types import SimpleNamespace
import unittest
import uuid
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
        stdout.feed_data(json.dumps(frame).encode("utf-8") + b"\n")
    stdout.feed_eof()
    return SimpleNamespace(stdout=stdout, stdin=SimpleNamespace(write=Mock(), drain=AsyncMock()), returncode=None,
                           wait=AsyncMock(return_value=code))


async def run_exchange(worker, app, task=fixture):
    with patch.object(uuid, "uuid4", return_value=SimpleNamespace(hex="test")):
        return await meter.run_case(meter.sdk.exchange, worker, task["operations"], task["source"], task["arguments"],
                                    task["grants"], app)


async def scripted_worker(frames, *, after_report_hex="", exit_code=0):
    # The child waits for the start or previous reply before emitting each frame.
    peer = """
import sys
for frame in sys.argv[3:]:
    if not sys.stdin.buffer.readline():
        sys.exit(2)
    sys.stdout.buffer.write(frame.encode("utf-8") + b"\\n")
    sys.stdout.buffer.flush()
sys.stdout.buffer.write(bytes.fromhex(sys.argv[1]))
sys.stdout.buffer.flush()
sys.exit(int(sys.argv[2]))
"""
    return await asyncio.create_subprocess_exec(
        sys.executable, "-c", peer, after_report_hex, str(exit_code), *map(json.dumps, frames),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)


class TerminalChecks(unittest.IsolatedAsyncioTestCase):
    async def test_host_failure_diagnostics_match_the_committed_state(self):
        executable = Path(__file__).resolve().parents[2] / "target/lean/leselang-agent-worker"
        for initial, reply, writes, diagnostic in [
            (meter.MAX_U64, "balance", 0, "host rejected: balance_overflow"),
            (10, "string", 1, "host uncertain: invalid_result"),
        ]:
            with self.subTest(diagnostic=diagnostic):
                app = meter.Meter(str(initial), reply)
                worker = await asyncio.create_subprocess_exec(
                    str(executable), "--serve", stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
                try:
                    with self.assertRaises(meter.sdk.WorkerError) as failure:
                        await asyncio.wait_for(meter.sdk.exchange(
                            worker, window="meter", epoch="python", operations=fixture["operations"],
                            source=fixture["source"], arguments=fixture["arguments"], grants=fixture["grants"],
                            dispatch=app.dispatch), 5)
                finally:
                    if worker.returncode is None:
                        worker.kill()
                    _, stderr = await worker.communicate()
                self.assertEqual(app.observations(), dict(add_calls=1, read_calls=0,
                                 committed_writes=writes, balance=str(initial + writes)))
                self.assertEqual(str(failure.exception), diagnostic)
                self.assertEqual(stderr.decode().strip(),
                                 f"Agent worker: {diagnostic}; outcome may be partial; no retry")

    async def test_cancelling_the_exchange_after_commit_drops_the_reply(self):
        executable = Path(__file__).resolve().parents[2] / "target/lean/leselang-agent-worker"
        worker = await asyncio.create_subprocess_exec(
            str(executable), "--serve", stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
        app = meter.Meter("10", "balance")

        def dispatch(name, values):
            result = app.dispatch(name, values)
            task.cancel()
            return result

        try:
            with patch.object(worker.stdin, "write", wraps=worker.stdin.write) as write:
                task = asyncio.create_task(meter.sdk.exchange(
                    worker, window="meter", epoch="python", operations=fixture["operations"],
                    source=fixture["source"], arguments=fixture["arguments"], grants=fixture["grants"],
                    dispatch=dispatch))
                with self.assertRaises(asyncio.CancelledError):
                    await asyncio.wait_for(task, 5)
                self.assertEqual([json.loads(call.args[0])["kind"] for call in write.call_args_list], ["start"])
            self.assertEqual(app.observations(), dict(add_calls=1, read_calls=0, committed_writes=1, balance="11"))
        finally:
            if worker.returncode is None:
                worker.kill()
            await worker.communicate()

        readback = await meter.sdk.execute(
            executable, window="meter", epoch="python", operations=fixture["operations"],
            source="fn main() = meter.read()", arguments={}, grants=["meter.read"], dispatch=app.dispatch)
        self.assertEqual(readback["result"], {"type": "integer", "value": "11"})
        self.assertEqual(readback["effects"], 1)
        self.assertEqual(app.observations(), dict(add_calls=1, read_calls=1, committed_writes=1, balance="11"))

    async def test_observed_worker_exit_after_commit_retires_the_pending_reply(self):
        worker = worker_with([request(1, "meter.add", {"amount": "1"})])
        app = meter.Meter("10", "balance")

        def dispatch(name, values):
            result = app.dispatch(name, values)
            worker.returncode = 0
            return result

        with patch.object(uuid, "uuid4", return_value=SimpleNamespace(hex="test")):
            with self.assertRaisesRegex(ValueError, "worker exited before reply"):
                await meter.sdk.exchange(worker, window="meter", epoch="python",
                                         operations=fixture["operations"], source=fixture["source"],
                                         arguments=fixture["arguments"], grants=fixture["grants"], dispatch=dispatch)
        self.assertEqual(worker.stdin.write.call_count, 1)  # Only the start frame.
        self.assertEqual(app.observations(), dict(add_calls=1, read_calls=0, committed_writes=1, balance="11"))

    async def test_fresh_exchange_with_same_application_preserves_its_balance(self):
        app = meter.Meter("10", "balance")
        for expected in ("11", "12"):
            terminal = dict(agent_worker_version=4, kind="report", report_json=json.dumps({
                "schema_version": 1, "kind": "operation_task_run", "profile": "lese.operations",
                "result": {"type": "integer", "value": expected}, "effects": 2, "fuel_remaining": 9994,
            }))
            observed = await run_exchange(worker_with([
                request(1, "meter.add", {"amount": "1"}), request(2, "meter.read", {}), terminal,
            ], code=0), app)
            self.assertEqual(observed["balance"], expected)
        self.assertEqual(app.committed_writes, 2)

    async def test_sync_handler_losing_its_deadline_or_grant_never_acknowledges_the_write(self):
        for loss in ("deadline", "grant", "queued_grant_revocation"):
            with self.subTest(loss=loss):
                clock = [time.monotonic()]
                worker = worker_with([request(1, "meter.add", {"amount": "1"}),
                                      dict(agent_worker_version=4, kind="error", error="outcome_uncertain")])
                app = meter.Meter("10", "balance")
                grants = fixture["grants"].copy()

                def dispatch(name, values):
                    result = app.dispatch(name, values)
                    if loss == "deadline":
                        clock[0] += 5.1
                    elif loss == "grant":
                        grants.remove("meter.write")
                    else:
                        asyncio.get_running_loop().call_soon(grants.remove, "meter.write")
                    return result

                with patch.object(uuid, "uuid4", return_value=SimpleNamespace(hex="test")), \
                        patch.object(time, "monotonic", side_effect=lambda: clock[0]):
                    with self.assertRaises(meter.sdk.WorkerError):
                        await meter.sdk.exchange(worker, window="meter", epoch="python",
                                                 operations=fixture["operations"], source=fixture["source"],
                                                 arguments={}, grants=grants, dispatch=dispatch)
                reply = json.loads(worker.stdin.write.call_args.args[0])["reply"]
                self.assertEqual(reply["status"], "uncertain")
                self.assertIsNone(reply["value"])
                self.assertEqual(app.observations(), dict(add_calls=1, read_calls=0, committed_writes=1, balance="11"))

    async def test_worker_exit_before_dispatch_preserves_only_earlier_writes(self):
        add = request(1, "meter.add", {"amount": "1"})
        read = request(2, "meter.read", {})
        report = dict(agent_worker_version=4, kind="report", report_json=json.dumps({
            "schema_version": 1, "kind": "operation_task_run", "profile": "lese.operations",
            "result": {"type": "integer", "value": "11"}, "effects": 2, "fuel_remaining": 9994,
        }))
        for frames, writes, reads in [([add], 0, 0), ([add, read], 1, 0), ([add, read, report], 1, 1)]:
            with self.subTest(frames=len(frames)):
                worker = await scripted_worker(frames)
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

    async def test_shared_process_vectors_require_clean_closure_after_a_valid_report(self):
        path = Path(__file__).resolve().parents[2] / "fixtures/application-operations/consumer-admission-v1/process.json"
        corpus = json.loads(path.read_text(encoding="utf-8"))
        task = json.loads((path.parent / corpus["meter_fixture"]).read_text(encoding="utf-8"))
        ids = [case["id"] for case in corpus["cases"]]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertTrue({"valid-report-clean-exit", "valid-report-trailing-lf", "valid-report-nonzero-exit"} <= set(ids))
        report = dict(schema_version=1, kind="operation_task_run", profile="lese.operations", **task["expected"])
        frames = [request(1, "meter.add", {"amount": "1"}), request(2, "meter.read", {}),
                  dict(agent_worker_version=4, kind="report", report_json=json.dumps(report))]
        for case in corpus["cases"]:
            with self.subTest(case=case["id"]):
                app = meter.Meter(corpus["initial_balance"], "balance")
                worker = await scripted_worker(frames, after_report_hex=case["stdout_after_report_hex"],
                                               exit_code=case["exit_code"])
                try:
                    exchange = asyncio.wait_for(run_exchange(worker, app, task), 5)
                    if case["expected_admission"] == "accept":
                        observed = await exchange
                        self.assertEqual(observed["outcome"], "reported")
                        for field, value in task["expected"].items():
                            self.assertEqual(observed[field], value)
                    else:
                        self.assertEqual(case["expected_admission"], "reject")
                        reason = ("trailing data after terminal frame" if case["stdout_after_report_hex"]
                                  else "expected successful worker report")
                        with self.assertRaisesRegex(ValueError, reason):
                            await exchange
                    self.assertEqual(await asyncio.wait_for(worker.wait(), 5), case["exit_code"])
                    self.assertEqual(app.observations(), corpus["expected_host"])
                finally:
                    if worker.returncode is None:
                        worker.kill()
                    await worker.communicate()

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
