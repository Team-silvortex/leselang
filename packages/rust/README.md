# Rust source mapping for Lese interface v1

Use the optional `leselang-interface` workspace to publish tasks that an
application already knows how to perform. In 0.5.0, pin the
[source revision](../../docs/versioning.md#development-snapshots) and depend
on its `packages/rust` directory under the name `leselang-interface`. The [manual embedding API](../../docs/embedding.md)
remains available without the mapper.

## Try the inventory task

From the repository root, with the pinned Rust toolchain and
[Cargo dependencies](../../docs/testing.md) available locally, run:

```sh
cargo run -q --manifest-path consumer/Cargo.toml --locked --offline --profile lean --target-dir target --example mapped_inventory -- --interface
cargo run -q --manifest-path consumer/Cargo.toml --locked --offline --profile lean --target-dir target --example mapped_inventory -- --catalog
cargo run -q --manifest-path consumer/Cargo.toml --locked --offline --profile lean --target-dir target --example mapped_inventory
```

The first two commands print the generated JSON without constructing a
ledger. Redirect stdout to save either document. The third runs
[the independent application](../../consumer/examples/mapped_inventory/main.rs)
in process. It reserves `Spare parts`, checks the ticket against the ledger
and verifies a remaining balance of `9007199254740998`. No step requires
Node, the JavaScript SDK, a worker executable or a model service.

## Hand a verified result to another application

Version 0.5.0 exposes `ObjectReference` and `Handoff` under
`leselang_interface::schema::handoff`. The [queue Consumer](../../consumer/examples/ticket_endpoint/main.rs)
uses a generated task to advance and read a ticket, then supplies independent
confirmation once to a paired editor. The types encode the [portable data
contract](../../docs/cross-host-handoff.md#native-rust-source). Applications
own pairing, live authorization, revision checks and transport.

## Mark the application methods

```rust
use leselang_interface::{MappedHost, lese_host};

struct Shelf(u64);

#[lese_host(stock)]
#[lese_task(read_stock, "Read available units without reserving an item.", available)]
impl Shelf {
    #[lese(read, "stock.read")]
    pub fn available(&self) -> u64 { self.0 }
}

let descriptor = Shelf::INTERFACE_JSON;
let public_tasks = Shelf::CATALOG_JSON;
```

The attribute macro reads an inherent `impl` at compile time. Put the task
attributes below `#[lese_host]`. Each task names one or more marked methods
in order. See the [inventory methods](../../consumer/examples/mapped_inventory/stock.rs)
for a write followed by a read using the write's exact receipt.

- Mark public synchronous methods on a non-generic implementation. Use
  `&self` for a read and `&mut self` for a write. The application must still
  enforce those promises, including when using interior mutability.
  Unmarked methods stay outside the generated interface.
- Use named, owned parameters. Supported type spellings are `String`,
  `u64`, `bool`, `()`, `Option<String>` and `Vec<String>`. Omitting a return
  type means `()`. The first step takes only named strings. Each subsequent
  method takes the previous result as its sole argument.
- The generated call preserves Rust parameter order. The
  [interface document](../../docs/operation-interface.md) identifies inputs
  by name. Rust checks the generated calls against the actual method types.
  A malformed declaration fails compilation before registration.

## Keep execution under application control

```rust
use leselang_interface::{TaskHost, embedding::{Fuel, Poll, ScalarValue}};
use std::cell::RefCell;

let state = RefCell::new(Shelf(12));
let host = TaskHost::bind(&state)?;
let task = &host.discover().tasks[0];
let mut session = host.start(&task.id, &[], &["stock.read"], Fuel::new(10_000))?;
let value = loop {
    match session.poll()? {
        Poll::Request(request) => {
            let permission = session.authorize(request)?;
            let receipt = session.dispatch(permission)?;
            session.accept(receipt)?;
        }
        Poll::Value(value) => break value,
        _ => return Err("no completed read".into()),
    }
};
assert_eq!(value, ScalarValue::Integer(state.borrow().0));
```

Bind once per application instance. The host compiles the fixed tasks once
and starts a fresh session for each call. Supply current grants separately
from task inputs. The preflight checks all required grants before the first
Effect. Use `session.set_grants` for later changes and `session.cancel()` to
stop work. Keep borrows of the application out of dispatch. Each callback
costs one additional Fuel unit before entering the method, as in worker v4.
The VM cannot preempt native code.

The host owns commit checks, independent verification and authorization to
deliver a result. An oversized reply makes the outcome uncertain. Cancellation
can leave a committed write. Reconcile with fresh evidence before considering
another attempt. For fallible callbacks that need explicit failure categories
or custom metering, use `HostBuilder` directly.

## Observe a single mapped task

In the development checkout after 0.5.0, pass a
[`SessionLog`](../../docs/session-logging.md) to `TaskHost::start_logged`.
The ordinary `start` path keeps logging off. Both paths check the whole
task's grants and named arguments before creating a session. The sink
borrows for one execution and receives VM metadata without argument or
result values.

```rust
use leselang_interface::logging::{LogLevel, LogRecord, SessionLog};

let sink = |row: LogRecord<'_>| eprintln!("{row}");
let log = SessionLog::new("read-42", LogLevel::Debug, &sink)?;
let mut session = host.start_logged("read_stock", &[], &["stock.read"], Fuel::new(10_000), log)?;
```

Drive the session with the same poll, authorize, dispatch and accept loop.
The [native catalog](../../consumer/examples/directory_catalog.rs) uses
the directory's call label to correlate the records. The host still
decides whether to release a result to the caller.

Run `sh scripts/check.sh consumer` for the SDK, compile-time diagnostics,
[shared cases](../../consumer/tests/interface_mapping.rs) and existing
manual hosts.
