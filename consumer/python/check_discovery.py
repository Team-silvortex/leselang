"""Check the Python meter's worker requirements without submitting a task."""

import argparse
import asyncio
import json
from pathlib import Path
import subprocess


OPERATIONS = 2
REQUESTS = 2
MAX_DISCOVERY_BYTES = 128 * 1024

# Local policy for this two-call target and the scalar formats it implements.
IDENTITY = {"kind": "scalar_worker_capabilities", "schema_version": 1, "agent_worker_version": 4,
            "default_profile": "javascript.operations"}
REQUIREMENTS = {
    "entry": {"name": "main", "arguments": "named_strings", "allow_nul": False,
              "max_arguments": 8, "max_argument_bytes": 4096, "max_total_argument_bytes": 16384},
    "scalar_encodings": {"integer": "canonical_u64_decimal_string", "string": "string", "none": "null",
                         "optional_string": "string_or_null", "boolean": "boolean", "string_list": "string_array"},
    "catalog": {"min_operations": OPERATIONS, "max_operations": OPERATIONS, "max_parameters_per_operation": 8,
                "max_identifier_bytes": 64, "max_qualified_name_bytes": 128},
    "limits": {"initial_fuel": 10000, "exchange_timeout_ms": 5000, "max_requests": REQUESTS,
               "max_source_bytes": 16384, "max_scalar_string_bytes": 4096, "max_string_list_items": 64,
               "max_string_list_total_bytes": 4096, "max_start_frame_bytes": 131072,
               "max_exchange_frame_bytes": 65536, "max_inner_message_bytes": 32768,
               "max_report_json_bytes": 131072, "max_terminal_frame_bytes": 524288},
}


def meter_policy(caps):
    """Return this target's own envelope, or identify an incompatible requirement."""
    def require(condition, field):
        if not condition:
            raise ValueError(field)

    require(isinstance(caps, dict), "record")
    for key, expected in IDENTITY.items():
        require(type(caps.get(key)) is type(expected) and caps[key] == expected, key)
    profiles = caps.get("profiles")
    require(isinstance(profiles, list) and all(isinstance(p, str) for p in profiles)
            and "lese.operations" in profiles and caps["default_profile"] in profiles, "profiles")
    for group, requirements in REQUIREMENTS.items():
        fields = caps.get(group)
        require(isinstance(fields, dict), group)
        for name, reference in requirements.items():
            value = fields.get(name)
            require(type(value) is type(reference), f"{group}.{name}")
            if name == "min_operations":
                matches = 0 <= value <= reference
            elif name.startswith("max_"):
                matches = value >= reference
            else:
                matches = value == reference
            require(matches, f"{group}.{name}")
    return {"status": "compatible", "profile": "lese.operations", "operations": OPERATIONS,
            "max_requests": REQUESTS}


def distinct_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate discovery field")
    return fields


def invalid_constant(_):
    raise ValueError("invalid JSON number")


class DiscoveryOutput(asyncio.SubprocessProtocol):
    """Collect one small record and close the child and its pipes on overflow."""

    def __init__(self):
        self.closed = asyncio.get_running_loop().create_future()
        self.raw = bytearray()
        self.oversized = False

    def connection_made(self, transport):
        self.transport = transport

    def pipe_data_received(self, fd, data):
        if len(self.raw) + len(data) > MAX_DISCOVERY_BYTES:
            self.oversized = True
            self.transport.close()
        elif not self.oversized:
            self.raw.extend(data)

    def connection_lost(self, exc):
        self.closed.set_result(exc)


async def inspect_worker(*command):
    try:
        transport, capture = await asyncio.get_running_loop().subprocess_exec(
            DiscoveryOutput, *command, "--describe-operations", stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except OSError:
        return {"status": "unavailable"}
    try:
        error = await asyncio.wait_for(asyncio.shield(capture.closed), timeout=5)
    except asyncio.TimeoutError:
        return {"status": "unavailable"}
    finally:
        transport.close()
        await capture.closed
    if capture.oversized:
        return {"status": "incompatible"}
    if error is not None or transport.get_returncode() != 0:
        return {"status": "unavailable"}
    try:
        if not capture.raw.endswith(b"\n") or capture.raw.count(b"\n") != 1:
            raise ValueError("discovery frame")
        record = json.loads(capture.raw.decode("utf-8"), object_pairs_hook=distinct_fields, parse_constant=invalid_constant)
        return meter_policy(record)
    except (ValueError, RecursionError):
        return {"status": "incompatible"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("worker", type=Path)
    result = asyncio.run(inspect_worker(str(parser.parse_args().worker.resolve())))
    print(json.dumps(result))
    raise SystemExit(0 if result["status"] == "compatible" else 1)
