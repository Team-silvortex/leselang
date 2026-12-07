# LeseLang scalar SDK for Python

`leselang-operations` connects Python 3.8+ applications to a host-selected
worker implementing the `lese.operations` v4 binding. The SDK uses the Python
standard library at runtime. Run this command from the source checkout
with the application's virtual environment active.

```sh
python -m pip install ./packages/python
```

With setuptools and wheel already installed, use
`python -m pip install --no-index --no-build-isolation ./packages/python`
for an offline install. Install the worker executable separately.

## Save and independently read a draft

Run this example with the worker path as the first argument.

```python
import asyncio
import sys

from leselang_operations import execute


async def publish(worker):
    draft = {"title": "", "writes": 0}
    operations = [
        dict(name="draft.save", parameters={"title": "string"}, result="none", capability="draft.write"),
        dict(name="draft.read", parameters={}, result="string", capability="draft.read"),
    ]

    def dispatch(name, arguments):
        if name == "draft.save":
            draft["title"] = arguments["title"]
            draft["writes"] += 1
            return None
        return draft["title"]

    report = await execute(
        worker, window="editor", epoch="boot", operations=operations,
        source="fn main(title: string) = bind(saved: draft.save(title: title), body: draft.read())",
        arguments={"title": "Reviewed draft"}, grants={"draft.write", "draft.read"},
        dispatch=dispatch,
    )
    assert report["effects"] == 2
    assert report["result"] == {"type": "string", "value": "Reviewed draft"}
    assert draft == {"title": "Reviewed draft", "writes": 1}


asyncio.run(publish(sys.argv[1]))
```

Handlers receive native Python values. The six supported scalar types map
to `int` (unsigned 64-bit), `str`, `bool`, `None`, `str | None` and lists
of strings. The returned report retains the wire representation, including
decimal strings for integers. [Scalar limits and encoding](../../docs/operations-host-protocol.md)

`execute` starts one worker and closes it after the run. Use `exchange`
to drive an already-open asyncio subprocess with the same keyword arguments.
The caller then owns its lifetime and timeout. The SDK checks the initial
grants and their current membership before dispatch. Handlers run
synchronously on the calling event loop. Keep them short and check
application-specific authority immediately before committing a write.

When a handler returns, the exchange yields to its event loop before
writing the reply. Cancellation takes effect at that point. If the direct
worker is already known to have exited, the exchange raises `ValueError`
and discards the pending reply. The SDK rechecks the grant and deadline
before acknowledging a successful handler. Earlier commits stay with the
application.

A handler may raise `OperationRejected("reason_code")` when it has refused
the operation before a write. A deadline or revocation after a write can
leave the write committed. A clean worker error raises `WorkerError`.
The application can use an independently authorized read to reconcile its
state. [Independent Python Consumer](../../consumer/python/meter.py)
