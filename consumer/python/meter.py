"""Independent Python meter application using the LeseLang scalar SDK."""

import argparse
import asyncio
import json
from pathlib import Path
import re
import sys

try:
    import leselang_operations as sdk
except ModuleNotFoundError as error:
    # Keep the repository demo runnable directly before installing the local package.
    source = Path(__file__).resolve().parents[2] / "packages/python"
    if error.name != "leselang_operations" or not (source / "leselang_operations.py").is_file():
        raise
    sys.path.insert(0, str(source))
    try:
        import leselang_operations as sdk
    finally:
        sys.path.pop(0)


MAX_U64 = 2**64 - 1


def require(condition, message):
    if not condition:
        raise ValueError(message)


def object_fields(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "duplicate JSON field")
    return obj


def metadata_number(token):
    require(re.fullmatch(r"0|[1-9][0-9]*", token), "invalid metadata number")
    return int(token)


def decode(text):
    return json.loads(text, object_pairs_hook=object_fields, parse_int=metadata_number,
                      parse_float=metadata_number, parse_constant=metadata_number)


def wire_integer(text):
    require(isinstance(text, str) and re.fullmatch(r"0|[1-9][0-9]{0,19}", text),
            "expected a canonical decimal integer")
    number = int(text)
    require(number <= MAX_U64, "integer exceeds u64")
    return number


class Meter:
    def __init__(self, initial_balance, write_reply):
        require(write_reply in ("balance", "string"), "unknown write reply mode")
        self.balance = wire_integer(initial_balance)
        self.write_reply = write_reply
        self.add_calls = self.read_calls = self.committed_writes = 0

    def dispatch(self, operation, arguments):
        if operation == "meter.read":
            self.read_calls += 1
            return self.balance
        require(operation == "meter.add", "unknown meter operation")
        amount = arguments["amount"]
        self.add_calls += 1
        if self.balance + amount > MAX_U64:
            raise sdk.OperationRejected("balance_overflow")
        self.balance += amount
        self.committed_writes += 1
        return "wrong type" if self.write_reply == "string" else self.balance

    def observations(self):
        return dict(add_calls=self.add_calls, read_calls=self.read_calls,
                    committed_writes=self.committed_writes, balance=str(self.balance))


async def run_case(execute, worker, operations, source, arguments, grants, meter):
    expected = iter(("meter.add", "meter.read"))

    def dispatch(name, values):
        if name != next(expected, None):
            raise sdk.OperationRejected("unexpected_meter_effect")
        return meter.dispatch(name, values)

    try:
        report = await execute(worker, window="meter", epoch="python", operations=operations,
                               source=source, arguments=arguments, grants=grants, dispatch=dispatch)
    except sdk.WorkerError:
        return dict(outcome="failed", **meter.observations())
    require(report["result"] == {"type": "integer", "value": str(meter.balance)},
            "reported result differs from the application's balance")
    return dict(outcome="reported", result=report["result"], effects=report["effects"],
                fuel_remaining=report["fuel_remaining"], **meter.observations())


async def run(worker_path, fixture_dir):
    success = decode((fixture_dir / "two-effects.json").read_text(encoding="utf-8"))
    failures = decode((fixture_dir / "failure-vectors.json").read_text(encoding="utf-8"))
    require(failures["entry"] == "main", "unexpected fixture entry")
    require(sorted(case["id"] for case in failures["cases"]) == ["missing-grant", "post-write-invalid-result"],
            "missing or duplicate failure scenario")
    expected = success["expected"]
    success_case = dict(id="two-effects", source=success["source"], arguments=success["arguments"],
                        grants=success["grants"], write_reply="balance",
                        expected=dict(outcome="reported", **expected, balance=expected["result"]["value"],
                                      add_calls=1, read_calls=1, committed_writes=1))
    balance_cases = [{**success_case, **case} for case in success.get("balance_cases", [])]
    for case in [success_case, *failures["cases"], *balance_cases]:
        source = case.get("source", failures["source"])
        meter = Meter(case.get("initial_balance", failures["initial_balance"]), case["write_reply"])
        observed = await run_case(sdk.execute, worker_path, success["operations"], source,
                                  case.get("arguments", {}), case["grants"], meter)
        require(observed == case["expected"], f"{case['id']} observation differs: {observed!r}")
        print("LESE_METER " + json.dumps(dict(id=case["id"], observed=observed)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("worker", type=Path)
    parser.add_argument("fixture_dir", type=Path)
    args = parser.parse_args()
    asyncio.run(run(args.worker.resolve(), args.fixture_dir))
