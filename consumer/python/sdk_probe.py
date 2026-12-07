"""A standalone two-operation application. Run with an installed leselang-operations and a worker."""

import asyncio
import sys

from leselang_operations import execute


async def probe(worker):
    source = "fn main() = bind(first: palette.sample(), body: palette.save(item: first))"
    for kind, value, wire in (
        ("string", "赤", "赤"), ("integer", 2**64 - 1, str(2**64 - 1)),
        ("boolean", False, False), ("none", None, None),
        ("optional_string", None, None), ("optional_string", "", ""),
        ("string_list", ["", "緑"], ["", "緑"]),
    ):
        declarations = [
            dict(name="palette.sample", parameters={}, result=kind, capability="palette.read"),
            dict(name="palette.save", parameters={"item": kind}, result=kind, capability="palette.write"),
        ]
        saved = []

        def dispatch(name, arguments):
            if name == "palette.sample":
                assert arguments == {}
                return value
            assert name == "palette.save" and arguments == {"item": value}
            saved.append(arguments["item"])
            return saved[-1]

        report = await execute(worker, window="palette", epoch="local", operations=declarations,
                               source=source, arguments={}, grants=["palette.read", "palette.write"],
                               dispatch=dispatch)
        assert report["profile"] == "lese.operations" and report["effects"] == 2
        assert report["result"] == {"type": kind, "value": wire}
        assert saved == [value]


if __name__ == "__main__":
    asyncio.run(probe(sys.argv[1]))
