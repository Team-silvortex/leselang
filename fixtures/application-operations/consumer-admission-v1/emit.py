"""Write one deterministic scalar v4 vector as raw UTF-8 bytes (standard library only)."""

import argparse
import json
from pathlib import Path
import sys


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def request(corpus, operation, arguments):
    return dict(transport_version=1, **corpus["scope"], request_id=1, budget_ms=5000,
                operation=operation, arguments=arguments)


def note_arguments(corpus, target_bytes):
    # Escaping each U+0001 costs six wire bytes. Both argument values remain
    # within the 4096-byte scalar limit, even for the oversized inner vector.
    values = {"a": "\x01" * 4096, "b": "界"}
    remaining = target_bytes - len(compact(request(corpus, "meter.note", values)))
    escapes, plain = divmod(remaining, 6)
    values["b"] += "\x01" * escapes + "x" * plain
    return values


def task(corpus, case):
    if case["template"] == "note":
        return "fn main(a: string, b: string) = meter.note(a: a, b: b)", note_arguments(corpus, case["inner_bytes"])
    if case["template"] == "add":
        amount = case.get("amount", "1")
        literal = amount if str(int(amount)) == amount and int(amount) < 2**64 else "1"
        return f"fn main() = meter.add(amount: {literal})", {}
    if case.get("report_result", {}).get("type") == "string":
        return "fn main() = " + json.dumps(case["report_result"]["value"], ensure_ascii=False), {}
    return "fn main() = 0", {}


def padded(raw, size):
    if size < len(raw):
        raise ValueError("target size too small")
    return raw + b" " * (size - len(raw))


def line(frame, size=None):
    return (frame if size is None else padded(frame, size - 1)) + b"\n"


def report_frame(corpus, result, effects, case):
    raw = case.get("report_prefix", "").encode() + compact({
        "schema_version": 1, "kind": "operation_task_run", "profile": corpus["profile"],
        "result": result, "effects": effects, "fuel_remaining": 9994,
    })
    if "report_bytes" in case:
        raw = padded(raw, case["report_bytes"])
    return compact({"agent_worker_version": 4, "kind": "report", "report_json": raw.decode()})


def emit(corpus, case):
    template = case["template"]
    size = case.get("line_bytes")
    if template == "start":
        source, arguments = task(corpus, case)
        return line(compact(dict(agent_worker_version=4, kind="start", profile=corpus["profile"],
                                 scope=corpus["scope"], operations=corpus["operations"], grants=corpus["grants"],
                                 source=source, arguments=arguments)), size)
    if template == "report":
        result = case.get("report_result", {"type": "integer", "value": "0"})
        return line(report_frame(corpus, result, 0, case), size)
    if template == "add":
        amount = case.get("amount", "1")
        inner = request(corpus, "meter.add", {"amount": amount})
        result = {"type": "integer", "value": amount}
    elif template == "note":
        inner = request(corpus, "meter.note", note_arguments(corpus, case["inner_bytes"]))
        result = {"type": "none", "value": None}
    else:
        raise ValueError("unknown template: " + template)
    frame = compact(dict(agent_worker_version=4, kind="request", challenge="a"*64, request=inner))
    if "raw_arguments" in case:
        # Keep duplicate keys as bytes all the way to the receiving decoder.
        frame = frame.replace(compact(inner["arguments"]), case["raw_arguments"].encode(), 1)
    return line(frame, size) + line(report_frame(corpus, result, 1, {}))


if __name__ == "__main__":
    corpus = json.loads(Path(__file__).with_name("cases.json").read_text(encoding="utf-8"))
    cases = {case["id"]: case for case in corpus["cases"]}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case_id", choices=cases)
    selected = parser.parse_args().case_id
    sys.stdout.buffer.write(emit(corpus, cases[selected]))
