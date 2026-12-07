"""Scalar worker v4 binding for application-owned synchronous operation handlers."""

import asyncio
import json
import re
import time
import uuid


PROFILE = "lese.operations"
MAX_U64 = 2**64 - 1
KIB = 1024
_TYPES = {"integer", "string", "boolean", "none", "optional_string", "string_list"}
__all__ = ["execute", "exchange", "OperationRejected", "WorkerError"]


class OperationRejected(Exception):
    """A handler can raise this before any mutation, with a short public error code."""

    def __init__(self, code):
        if not isinstance(code, str) or not re.fullmatch(r"[a-zA-Z0-9_]{1,64}", code):
            raise ValueError("invalid operation rejection code")
        super().__init__(code)


class WorkerError(Exception):
    """The worker ended the run with a validated error frame and a positive exit code."""


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _fields(obj, *names):
    _require(isinstance(obj, dict) and obj.keys() == set(names), "unexpected object fields")


def _decode(raw):
    def object_fields(pairs):
        obj = dict(pairs)
        _require(len(obj) == len(pairs), "duplicate JSON field")
        return obj

    def metadata_number(token):
        _require(re.fullmatch(r"0|[1-9][0-9]*", token), "invalid metadata number")
        return int(token)

    return json.loads(raw, object_pairs_hook=object_fields, parse_int=metadata_number,
                      parse_float=metadata_number, parse_constant=metadata_number)


def _encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _scalar(kind, value, *, to_wire=False):
    if kind == "integer":
        if to_wire:
            _require(type(value) is int and 0 <= value <= MAX_U64, "expected a u64")
            return str(value)
        _require(isinstance(value, str) and re.fullmatch(r"0|[1-9][0-9]{0,19}", value),
                 "expected a canonical decimal integer")
        number = int(value)
        _require(number <= MAX_U64, "integer exceeds u64")
        return number
    if kind == "boolean" and type(value) is bool:
        return value
    if kind in ("none", "optional_string") and value is None:
        return value
    if kind in ("string", "optional_string") and isinstance(value, str):
        _require(len(value.encode("utf-8")) <= 4096, "oversized string")
        return value
    if kind == "string_list" and isinstance(value, list):
        _require(len(value) <= 64 and all(isinstance(item, str) for item in value)
                 and sum(len(item.encode("utf-8")) for item in value) <= 4096, "invalid string list")
        return value.copy()
    raise ValueError("value does not match declared type")


def _identifier(name):
    return (isinstance(name, str) and re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]{0,63}", name)
            and name not in ("fn", "true", "false", "none", "body") and not name.startswith("_lese_"))


def _qualified(name):
    return isinstance(name, str) and len(name) <= 128 and "." in name and all(_identifier(s) for s in name.split("."))


def _catalog(operations):
    _require(1 <= len(operations) <= 32, "invalid operation count")
    declarations = {}
    for op in operations:
        _fields(op, "name", "parameters", "result", "capability")
        name, params = op["name"], op["parameters"]
        _require(_qualified(name) and name not in declarations and _qualified(op["capability"]),
                 "invalid operation name or capability")
        _require(isinstance(params, dict) and len(params) <= 8 and op["result"] in _TYPES
                 and all(_identifier(key) and t in _TYPES for key, t in params.items()), "invalid signature")
        declarations[name] = {**op, "parameters": params.copy()}
    return declarations


async def _send(stream, frame, limit):
    line = _encode(frame) + b"\n"
    _require(len(line) <= limit, "outbound frame too large")
    stream.write(line)
    await stream.drain()


async def exchange(worker, *, window, epoch, operations, source, arguments, grants, dispatch):
    """Serve one fresh scope on a caller-owned subprocess; return its validated wire report.

    Operations follow the scalar catalog schema. grants is a live collection of capability
    names; only its initial members can be used during this run. dispatch(name, arguments)
    runs synchronously in the caller's event loop and returns a Python scalar.
    """
    _require(all(isinstance(label, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,64}", label)
                 for label in (window, epoch)), "invalid scope")
    scope = dict(window=window, epoch=epoch, session=uuid.uuid4().hex)
    declarations = _catalog(operations)
    initial = list(grants)
    admitted = set(initial)
    _require(len(initial) == len(admitted) and admitted <= {op["capability"] for op in declarations.values()},
             "invalid operation grant")
    await _send(worker.stdin, dict(agent_worker_version=4, kind="start", profile=PROFILE,
                                   scope=scope, source=source, arguments=arguments,
                                   operations=list(declarations.values()), grants=initial), 128 * KIB)
    challenges = set()
    expect_error = False
    while True:
        line = await worker.stdout.readuntil(b"\n")
        received = time.monotonic()
        _require(len(line) <= 512 * KIB, "worker frame too large")
        frame = _decode(line.decode("utf-8"))
        _require(frame["agent_worker_version"] == 4, "unexpected worker version")
        kind = frame["kind"]
        _require(not expect_error or kind == "error", "expected error terminal after failed reply")
        if kind != "request":
            break
        _fields(frame, "agent_worker_version", "kind", "challenge", "request")
        _require(len(line) <= 64 * KIB, "oversized request")
        challenge, req = frame["challenge"], frame["request"]
        _require(len(_encode(req)) <= 32 * KIB, "oversized inner request")
        _require(isinstance(challenge, str) and re.fullmatch(r"[a-f0-9]{64}", challenge)
                 and challenge not in challenges, "invalid or repeated challenge")
        _fields(req, "transport_version", *scope, "request_id", "budget_ms", "operation", "arguments")
        serial = len(challenges) + 1
        identity = dict(transport_version=1, **scope, request_id=serial)
        _require(serial <= 256 and type(req["transport_version"]) is int and type(req["request_id"]) is int
                 and all(req[k] == v for k, v in identity.items()), "foreign or out-of-order request")
        _require(type(req["budget_ms"]) is int and 0 < req["budget_ms"] <= 5000, "invalid budget")
        deadline = received + req["budget_ms"] / 1000
        name = req["operation"]
        _require(isinstance(name, str) and name in declarations, "undeclared operation")
        op = declarations[name]
        _fields(req["arguments"], *op["parameters"])
        values = {key: _scalar(t, req["arguments"][key]) for key, t in op["parameters"].items()}
        cap = op["capability"]
        _require(cap in admitted and cap in grants, "ungranted request reached the application")
        _require(worker.returncode is None, "worker exited before dispatch")
        _require(time.monotonic() < deadline, "request expired before dispatch")
        challenges.add(challenge)
        try:
            value = dispatch(name, values)
        except OperationRejected as error:
            reply = dict(**identity, status="rejected", value=None, error=str(error))
        except Exception:
            reply = dict(**identity, status="uncertain", value=None, error="handler_failed")
        else:
            try:
                encoded = _scalar(op["result"], value, to_wire=True)
            except ValueError:
                reply = dict(**identity, status="uncertain", value=None, error="invalid_result")
            else:
                reply = dict(**identity, status="ok", value=encoded, error=None)
        # A synchronous handler can request cancellation. StreamWriter.write
        # hands off bytes before drain can deliver that cancellation.
        await asyncio.sleep(0)
        _require(worker.returncode is None, "worker exited before reply")
        if reply["status"] == "ok":
            if cap not in grants:
                reply.update(status="uncertain", value=None, error="grant_revoked")
            elif time.monotonic() >= deadline:
                reply.update(status="uncertain", value=None, error="deadline_exceeded")
        expect_error = reply["status"] != "ok"
        _require(len(_encode(reply)) <= 32 * KIB, "oversized inner reply")
        await _send(worker.stdin, dict(agent_worker_version=4, kind="reply", challenge=challenge,
                                       reply=reply), 64 * KIB)

    _require(await worker.stdout.read(1) == b"", "trailing data after terminal frame")
    code = await worker.wait()
    if kind == "error":
        _fields(frame, "agent_worker_version", "kind", "error")
        _require(code > 0 and isinstance(frame["error"], str)
                 and 0 < len(frame["error"].encode("utf-8")) <= KIB, "invalid worker error")
        raise WorkerError(frame["error"])
    _require(kind == "report" and code == 0, "expected successful worker report")
    _fields(frame, "agent_worker_version", "kind", "report_json")
    raw = frame["report_json"]
    _require(isinstance(raw, str) and len(raw.encode("utf-8")) <= 128 * KIB, "invalid report")
    report = _decode(raw)
    _fields(report, "schema_version", "kind", "profile", "result", "effects", "fuel_remaining")
    _require(type(report["schema_version"]) is int and report["schema_version"] == 1
             and report["kind"] == "operation_task_run" and report["profile"] == PROFILE,
             "unrecognized report")
    _require(type(report["effects"]) is int and report["effects"] == len(challenges)
             and type(report["fuel_remaining"]) is int and 0 <= report["fuel_remaining"] <= 10000,
             "invalid Effect or Fuel count")
    _fields(report["result"], "type", "value")
    _scalar(report["result"]["type"], report["result"]["value"])
    return report


async def execute(worker_path, **task):
    """Start one worker, run exchange with its supplied keyword arguments, and close the child."""
    worker = await asyncio.create_subprocess_exec(
        str(worker_path), "--serve", stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE, limit=512 * KIB)
    try:
        return await asyncio.wait_for(exchange(worker, **task), 10)
    finally:
        if worker.returncode is None:
            try:
                worker.kill()
            except ProcessLookupError:
                pass
        # Consume buffered stdout as well so a paused reader cannot stall wait().
        await asyncio.wait_for(worker.communicate(), 2)
