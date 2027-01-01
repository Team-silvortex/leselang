# Embed LeseLang In Rust

Use `leselang_vm::embedding` to register scalar host operations, compile source,
and drive a local session with explicit Effect handoffs. This optional API is
selected by importing the module; it requires no Cargo feature, background
worker, async executor, or product repository. It adapts the existing HIR compiler
and `LocalVm`, keeping their evaluation, fuel and lifetime rules.

The registration and two-Effect loop below work on 0.3.0, 0.3.6 through 0.3.8 and 0.4.0 through 0.5.3.
Use [the 0.5.3 Cargo pin](#dependency-setup) for the scoped compiler,
operation diagnostics and opt-in verification receipts.

The complete [embedded counter](../crates/leselang-vm/examples/embedded_counter.rs)
registers `counter.add(amount: integer)`, compiles a helper/capture program and
returns **42** after two host Effects. From the repository root, fetch
the locked dependencies for both workspaces before running offline.

```sh
cargo fetch --locked
cargo fetch --locked --manifest-path consumer/Cargo.toml
cargo run --example embedded_counter --locked --offline --profile lean
cargo run --manifest-path consumer/Cargo.toml --example embedded_counter --locked --offline --profile lean
```

## Cargo dependency compatibility

For the current unpublished language crates, the embedding support policy
covers the exact Serde versions tested for that source revision. Pin the
LeseLang source revision and retain the embedding application's own `Cargo.lock`.
Cargo resolves the application's requirements
together with the library manifests. The repository lockfile records the
versions used for LeseLang's own locked builds. [Versioning guide](versioning.md)

The HIR, HIR core, syntax and runtime core crates require `serde = "=1.0.228"`
in production. The VM lists Serde directly only for development and inherits
the production requirement through those crates. A Consumer requiring
`serde = "^1.0.229"` has no version in common with that requirement.
The language crates use `serde_json` for development. The registered host
uses it in production for its wire format. The original 0.5.1 source pin
requires `=1.0.150`. The 0.5.2 and 0.5.3 manifests specify `serde_json = "1.0.157"`,
so applications can select a compatible 1.x version from 1.0.157 onward.
Update the Git revision before updating an application's lockfile.
Running the worker as a separate executable lets each project keep its own
dependency graph. [VM manifest](../crates/leselang-vm/Cargo.toml) ·
[Runtime core manifest](../crates/leselang-runtime-core/Cargo.toml) ·
[Worker manifest](../hosts/registered/Cargo.toml)

A future source revision could widen the production Serde requirements and
still reproduce repository builds from the committed lockfile with `--locked`.
Evidence for that wider range would include an independent embedding Consumer
resolving the newer Serde and running the embedding tests alongside the
existing locked checks. [Independent Consumer](../consumer/Cargo.toml)

## Register, Compile And Start

`HostBuilder::register` takes an operation name, named parameter declarations,
one scalar result type, a required capability label, and a Rust callback.
`parameter(name, scalar_type)` declares a required parameter. Use
`NamedParameter::optional(String, ScalarTypeSet)` for an optional argument;
omission supplies no value or implicit default. The callback can read arguments
by name through `Arguments::get`.

Registration checks each new signature before adding it. A rejected
declaration leaves its slot available for a corrected retry. For native hosts
with their own schemas, `OperationCatalog::new` checks the whole set.
Since 0.3.6 the catalog also provides
`OperationCatalogLimits::validate_append` for extending a prefix already
checked under the same limits. [Registration benchmark](../benchmarks/README.md#rust-host-registration)

Operation names use dot-separated ASCII identifiers. The entire operation
name, including dots, can occupy up to 128 bytes. A single-segment operation
can use that full budget. Parameter names are single identifiers of up to 64
bytes. Registration rejects lexer keywords and unqualified language builtins
and control names. Prefer names such as `counter.add` to make host ownership clear.
Multiple segments, such as `counter.state.add`, are valid in registration and
source calls. The full name is one catalog key and requires the capability
declared for that key. Registration and source calls share the 128-byte limit.
The parser also applies its source budget to the whole program.

```rust
use leselang_vm::embedding::{
    Fuel, HostBuilder, HostFailure, ScalarType, ScalarValue, parameter,
};

let total = std::cell::Cell::new(0_u64);
let mut builder = HostBuilder::new();
builder.register(
    "counter.add",
    vec![parameter("amount", ScalarType::Integer)],
    ScalarType::Integer,
    "counter.write",
    |arguments, fuel| {
        fuel.charge(1)
            .map_err(|_| HostFailure::Failed("host fuel exhausted".into()))?;
        let Some(ScalarValue::Integer(amount)) = arguments.get("amount") else {
            return Err(HostFailure::Failed("missing integer amount".into()));
        };
        let next = total.get().checked_add(*amount)
            .ok_or_else(|| HostFailure::Failed("counter overflow".into()))?;
        total.set(next);
        Ok(ScalarValue::Integer(next))
    },
)?;
let host = builder.build();
let grants = ["counter.write"];
let program = host.compile(
    "fn main() = bind(first: counter.add(amount: 19), body: counter.add(amount: 23))",
    &grants,
)?;
let mut session = host.start(&program, &grants, Fuel::new(1_000))?;
```

Callbacks may borrow local state and use `Cell` or `RefCell`; they need no
`Send`, `Sync`, or `'static` bound. Keep resource-specific policy checks inside
the callback immediately before mutation. Capability labels are host-provided
permissions, not grants that a script can manufacture.

The built host owns immutable operation metadata. `compile` validates `main`
and every helper, including cold branches, before creating an owned `Program`.
A program is tied to the host that compiled it. Start multiple sessions from
that program to reuse IR; each receives an independent scope and Fuel meter.
Callback state captured by the same host is still shared, so use separate hosts
when native state should also be isolated.

Call `host.describe()` to inspect the immutable registered operation names,
parameter domains, result types, required capabilities and local protocol
version. Discovery invokes no callbacks and grants no permissions. For native
object references, dynamic object operands, historical observations and
revision-checked action attempts, see the
[local host protocol draft](host-protocol.md). That native HIR opt-in facility
does not add object values to this scalar convenience layer.

For machine-readable discovery, `host.catalog_description(profile)` projects
the same registration into owned `native::core::discovery::CatalogDescription`
metadata. Call `.to_json()` to validate and encode one schema-version 1 JSON
record plus LF. It preserves operation/parameter order, optionality, all accepted
scalar alternatives and empty deny-all domains. Profile labels are chosen by
the embedding host; the scalar projection has no native type declarations.
The original borrowed `describe()` view remains available.

The owned DTO can outlive its host, but editing it cannot reconfigure the host
or authorize a session. Encoding has separate metadata and 256 KiB output
bounds, so a large valid native registry may fail description without affecting
compilation or execution. No registered callback or permission check runs during
projection. See [host catalog discovery](host-discovery.md) for a Rust example,
the exact JSON contract and the corresponding offline GUI catalog profiles.

## Select And Inspect A Program

`host.compile(source, grants)` keeps `main` as the default entry.
`host.compile_entry(source, entry, grants)` selects a named parameterless
function. On 0.3.0, call `host.compile_entry` for
each program. Version 0.3.6 also offers `Host::with_compiler`,
which constructs the catalog view once for several compilations. Its scoped
`compile`, `compile_entry` and `compile_task` take the same arguments as
the host methods.

```rust
use leselang_vm::embedding::{CompileError, HostBuilder, ScalarType};

let host = HostBuilder::new().build();
let source = "fn answer() = 42\nfn preview() = answer()\nfn report() = to_string(value: answer())";
let (program, report) = host.with_compiler(|compiler| -> Result<_, CompileError> {
    let preview = compiler.compile_entry(source, "preview", &[])?;
    let report = compiler.compile_entry(source, "report", &[])?;
    Ok((preview, report))
})?;
assert_eq!(program.entry_name(), "preview");
assert_eq!(program.result_type(), ScalarType::Integer);
assert_eq!(report.result_type(), ScalarType::String);
```

Each call parses and checks its complete source with the grants supplied to
that call. It returns an owned program bound to the original host. The receipt
Consumer uses one scope for lookup, observation and submission, each with
its own permissions. Starting and driving those programs still requires live
session grants. [Receipt Consumer](../consumer/tests/receipt_jobs.rs)

Entry names use the same bounded, case-sensitive identifier rules as function
declarations. Selection does not require a `main` declaration. All other
declarations, including an unselected `main`, are ordinary helpers. They still
undergo complete validation even when the selected entry never calls them.
Their host operations require the same explicit compile-time grants; unknown
operations, bad types, recursion and exceeded budgets still reject compilation.

The selected entry must take no parameters and cannot be called by itself or
any helper, including cold or unused code. A `main` that forwards to `report`
therefore prevents selecting `report`. Put shared work in a separate helper
called by both task functions. This API does not supply entry arguments or
change helper parameter binding.

`Program::entry_name()` borrows the owned selected name, and
`Program::result_type()` returns the compiler's inferred `ScalarType` without
evaluating source or invoking callbacks. The type describes a successful final
value; it does not promise termination, successful host work or continued
authorization. The program still belongs to its original host, and `start`
takes fresh live grants and Fuel for each independent session. Entry selection
does not add an execution frame, consume Fuel or change the explicit Effect
handoff below. The CLI exposes the same choice through
[`check/run --entry NAME`](language.md#select-an-entry-function).

## Supply Typed Task Inputs

Use `host.compile_task(source, entry, grants)` to admit required scalar entry
parameters. Compile once, then call `start_with_arguments` with fresh owned
values, live grants and Fuel for each session:

```rust
use leselang_vm::embedding::{Fuel, HostBuilder, Poll, ScalarType, ScalarValue};

let host = HostBuilder::new().build();
let source = r#"
fn greeting(name: string) = concat(left: "Hello, ", right: name)
fn task(name: string) = greeting(name: name)
"#;
let program = host.compile_task(source, "task", &[])?;
assert_eq!(program.parameters()[0].name, "name");
assert_eq!(program.parameters()[0].domain, ScalarType::String);
assert!(program.parameters()[0].required);

for name in ["Ada", "Lin"] {
    let mut session = host.start_with_arguments(
        &program,
        vec![("name".into(), ScalarValue::String(name.into()))],
        &[],
        Fuel::new(1_000),
    )?;
    assert_eq!(session.fuel_remaining(), 1_000);
    let Poll::Value(value) = session.poll()? else {
        return Err("expected a pure result".into());
    };
    assert_eq!(value, ScalarValue::String(format!("Hello, {name}")));
}
```

`Program::parameters()` returns immutable `EntryParameter` metadata in source
declaration order: `NamedParameter<String, ScalarType>`. All six scalar types
are available: `integer`, `boolean`, `string`, `none`, `optional_string` and
`string_list`. Every input is required, including a `none` input or an absent
`optional_string`; there are no defaults, coercions or optional entry parameters.
The program owns this metadata and does not borrow the source or entry name.

Inputs bind by exact name, so their supplied order may differ from declaration
order. Startup rejects missing, duplicate, unknown or extra inputs, mismatched
types, oversized scalar values and an exceeded execution binding limit before
creating a scope or invoking a callback. Strings and present optional strings
are at most 4,096 UTF-8 bytes; lists contain at most 64 strings and 4,096 total
UTF-8 bytes. These checks also apply to inputs the body never reads.
`StartError::ForeignProgram` preserves host identity; `StartError::Arguments`
contains an `EntryArgumentError` with named-binding failures or the original
declaration index and scalar-contract failure. Failure consumes the supplied
owned input vector and produces no session.

Validated payloads move into the initial VM locals in declaration order. Startup
does not clone scalar payloads or consume Fuel. Later reads, helper parameter
bindings, capture and re-entry follow the existing VM accounting. Native
callers still bound allocation and decoding before constructing owned input
vectors; this ingress API does not meter that preceding work or native cleanup.
The shared `bind_entry_arguments` function applies the same scalar binding and
value checks for native adapters without creating a session or granting authority.
Its returned data is not a compiled-program or permission certificate.

`compile` and `compile_entry` retain their parameterless-entry contract. The
original `start` refuses a program requiring inputs; it never fills in defaults.
`compile_task` also accepts a parameterless entry, which either startup API can
run with no inputs. All declarations and cold branches still undergo complete
compilation, and no declaration may call the selected entry. Host Effects use
the same explicit handoff below, with current grants checked at each boundary.
The CLI exposes string inputs through [`--text NAME VALUE`](language.md#supply-text-inputs).

## Drive Every Effect Explicitly

The caller owns the loop and chooses when each transition occurs:

```rust
use leselang_vm::embedding::Poll;

loop {
    match session.poll()? {
        Poll::Request(request) => {
            let authorized = session.authorize(request)?;
            let receipt = session.dispatch(authorized)?;
            session.accept(receipt)?;
        }
        Poll::Value(value) => break value,
        Poll::Awaiting => {
            // Return control to your event loop until its queued handoff is ready.
            // A synchronous loop should always retain and handle the request.
            return Err("pending host work has not been delivered".into());
        }
        Poll::Terminal(end) => return Err(format!("execution ended: {end:?}").into()),
    }
}
```

| Step | What happens |
| --- | --- |
| `poll` | Runs one language slice and yields a request, a final value, `Awaiting`, or a terminal status. It never invokes an operation callback. |
| `authorize` | Checks the request against this session and current grants, returning an opaque authorized request. |
| `dispatch` | Rechecks current authority and invokes the callback under the existing `LocalVm` lifecycle fence with its original Fuel. It returns a receipt without accepting it. |
| `accept` | Checks receipt identity, live authority, result type and value bounds. Success prepares re-entry; only the next `poll` runs the continuation. |

To associate a request with source, read `request.source_span()` before
moving it into `authorize`. It covers the complete host call in the original
program, including calls written inside helper definitions. The program owns
the byte offsets. To display line and column numbers, retain the original
source in your application and call
`diagnostics::SourceRange::from_span(source, request.source_span())`.

Requests, authorized requests and receipts cannot be cloned or forged through
this API. Keep them in a host-owned local queue when work must wait between
steps. Calling `poll` while a receipt is outstanding returns `Awaiting`; it does
not replay the callback or recharge the pending slice. The adapter provides no
external queue, worker scheduling, durable receipt serialization or retry loop.

## Revocation, Cancellation And Failure

`start` and `start_with_arguments` take a fresh set of grants for each session.
The caller can drop its input strings after the call. `session.set_grants(grants)`
replaces that session's entire set immediately. Pass `&[]` to revoke all of
its grants. A label must match the operation's registered capability exactly,
including its UTF-8 bytes. Other sessions on the same host keep their own grants.

| Where a required grant is missing | What the host can do |
| --- | --- |
| `poll` during preflight or continuation re-entry | The session fails before yielding the next request. Earlier host writes remain committed. Restoring the grant does not reopen the failed session. |
| `authorize(request)` | Recover the request from `Rejected::input`. After an explicit regrant, the host can authorize it again. |
| `dispatch(authorized)` before the callback | The callback has not run. `DispatchError::request` contains `Some(authorized)`, which the host can dispatch after an explicit regrant. |
| `accept(receipt)` after the callback | The write has already happened if the callback committed it. The session stays pending and returns the same receipt in `Rejected::input`. After an explicit regrant, pass that receipt to `accept` to continue without repeating the write. |

`session.cancel()` closes the local scope and prevents further language or
callback work. Completion, terminal failure and dropping the session also close
its lease. Cancellation after dispatch rejects a late receipt while preserving
the mutation already committed by the callback. Deliver cancellation to any
external queue or resource yourself; the VM cannot cancel arbitrary native work
or undo it.

An otherwise invalid result, such as a value of the wrong type, also retains
its original value for inspection through `Receipt::value()`. Restoring a
grant leaves result validation in force. The independent Consumer checks the
returned handles, actual writes, remaining Fuel and isolation between sessions.
[Consumer tests](../consumer/tests/embedding.rs) ·
[Live-grant measurements and allocation checks](../benchmarks/second-poll/grants.md)

### Scoped polling and native cleanup

When driving a lower-level `native::Vm` with a borrowed `LocalExecutionScope`,
use the same owner for every scoped call. Since 0.3.7,
if a successful Effect hook closes that owner during `poll_in_scope`, the
poll returns `Terminal(Cancelled)` before publishing a request or value.
Already spent Fuel stays spent. The host still checks its lease before
external work. A separate host-work callback returning `HostWorkOutcome::Pending`
continues to return its output and leave the VM awaiting until the next scoped
call observes closure. [Scoped polling checks](acceptance/README.md#2026-12-12--scoped-polling-and-fuel-diagnostics)

During initial execution and re-entry, a failed binding or capture closes
the local owner before the VM discards a prepared request and its saved
frames. A normal refusal ends in `Failed`. If the callback or a destructor
panics during evaluation, the panic propagates and a caller that catches it
observes `HostUncertain`. The VM withholds the next request, retains spent
Fuel and leaves any previous host write in place. A destructor that starts
the unwind can still observe an open lease. The VM closes the lease before
disposing of the unpublished output. Native code remains responsible for
values it already consumed. [Cleanup tests](acceptance/README.md#2026-12-12--unpublished-effects-and-log-sink-cleanup)

### Select verification receipts

In leselang-vm 0.5.3, call
`session.enable_receipts(&["documents.save", "jobs.submit"])` before the
first poll. Drive the same explicit loop. After `Poll::Value`,
`session.take_receipts()` transfers the selected results to the verifier
once. Each `OperationReceipt` carries the operation, original request ID and
an `Option<String>` identifier. A rejected acceptance contributes nothing.
An ordinary dispatch `Receipt` still belongs to the pending Effect and must
be passed to `accept`.

To supply an explicit reason, register a callback with
`HostBuilder::register_interruptible` and return
`Err(OperationFailure::interrupt("context_changed"))`. The dispatch still
ends as `HostUncertain`. Read `session.interruption()` even if receipt
collection was disabled. Ordinary `HostFailure` values can be propagated
with `?` or `.into()`. Existing `register` callbacks keep their signatures.
[Shared contract](operations-host-protocol.md#host-interruptions-and-verification-receipts)
· [Independent Rust Consumer](../consumer/tests/operation_evidence.rs)

### Callback outcomes

| Callback result | Session effect |
| --- | --- |
| `Ok(value)` | Produces a receipt; the session still awaits acceptance. |
| `Err(HostFailure::Failed(message))` | Ends the session as `Failed`. |
| `Err(HostFailure::Uncertain(message))` | Ends the session as `HostUncertain`; the host must reconcile any uncertain external effect. |
| `Err(HostFailure::Cancelled)` | Ends the session as `Cancelled`. |
| Escaping Rust panic | The existing lifecycle fence closes the scope as `HostUncertain`, then the panic continues unwinding. |

None of these outcomes roll back earlier mutations. A callback that mutates
state and then returns `Failed` retains that partial effect. Check conditions
before mutation where possible, and choose `Uncertain` when delivery cannot be
determined. There is no automatic replay after a failure or rejected receipt.

## Session logging

Use a host-owned subscriber to collect severity-filtered metadata while driving
the same session. [Session logging across hosts](session-logging.md)

## Structured Diagnostics

`leselang_vm::embedding::diagnostics` provides read-only views of the existing
compiler and runtime errors:

- `compile(&CompileError) -> Vec<Diagnostic>` preserves all syntax diagnostics
  in parser order, or reports the compiler's single admission failure.
- In 0.4.1 through 0.5.3, `compile_limit(&CompileError) -> Option<CompileLimit>`
  identifies selected bounds without the source or a catalog. Match
  `SyntaxCallDepth`, `CallSites`, `ControlNodes` or `ControlDepth` and allow
  for future variants. `None` leaves the cause unclassified.
  [Source nesting and expanded helpers](scalar-source-shape.md)
- Version 0.3.6 adds `operation_call(&host, original_source, &error)`.
  It locates an unknown operation's
  name or a named literal argument with the wrong scalar type. Pass the same
  host and source used for compilation. An argument diagnostic carries the
  operation, parameter, declared type, actual type and half-open UTF-8 byte
  span of the literal. It omits the literal value. Computed arguments,
  multi-type domains and other failures can be inspected with `compile`.
- `runtime(&Error) -> Diagnostic` describes the runtime cause without inventing
  a source position.
- Each `Diagnostic` contains `code`, `kind`, `message` and optional `span`.
  `location(original_source)` resolves a valid span to `Option<SourceRange>`.

This complete example inspects an unknown operation without invoking callbacks:

```rust
use leselang_vm::embedding::{
    HostBuilder,
    diagnostics::{self, DiagnosticKind},
};

fn main() {
    let host = HostBuilder::new().build();
    let source = "// 示例\nfn main() = example.counter.add(amount: 1)";
    let error = match host.compile(source, &[]) {
        Ok(_) => panic!("an unregistered operation must be rejected"),
        Err(error) => error,
    };
    let reports = diagnostics::compile(&error);
    let report = &reports[0];
    assert_eq!(report.kind, DiagnosticKind::UnknownOperation);
    let range = report.location(source).expect("this call has a source span");
    assert_eq!((range.start.line, range.start.column), (2, 13));
    let span = report.span.unwrap();
    assert_eq!(&source[span.start..span.end], "example.counter.add(amount: 1)");
    // Keep `error` when the host also needs the original typed HIR details.
}
```

`DiagnosticKind` is non-exhaustive. Its current categories are `Syntax`,
`Compilation`, `UnknownOperation`, `CapabilityDenied`, `Runtime` and
`HostUncertain`; `as_str()` exposes their snake-case names. Match with a
fallback for future variants. Parser codes remain unchanged; compilation uses
`LSC0001` and runtime uses `LSR0001`. Classification belongs in `kind` and the
original error, rather than comparisons of message wording.

Messages contain at most 512 Unicode scalar values, including a truncation
marker when needed. They are host-neutral and unescaped: the library does not
recommend the CLI's stdio grant for a custom operation or choose terminal,
JSON or HTML escaping. A host owns rendering, serialization and local help.
The reference CLI's optional [versioned JSON diagnostics](language.md#diagnostics-for-editors-and-agents)
are a presentation format separate from these Rust types.

Spans are half-open UTF-8 byte intervals. `SourceRange` has one-based `line` and
`column` values for its start and exclusive end; columns count Unicode scalar
values, not UTF-16 code units, graphemes or display cells. LF separates lines;
CRLF advances to the next line once at LF. `location` returns `None` for missing,
reversed, out-of-bounds or non-character-boundary spans. Supply the exact source
that produced the error: the diagnostic neither retains nor authenticates it.

Diagnostics leave the original errors, Fuel and session state intact. A host
may attach its own `Session::fuel_remaining()` value to a runtime report.
Converting an uncertain outcome does not authorize another dispatch, cancel
the session or undo earlier Effects. The low-level HIR errors and existing
`CompileError`/`Error` interfaces remain available.

## Budgets And Supported Values

`HostBuilder::new()` uses bounded defaults. Customize them with
`HostBuilder::with_limits(Limits { ..Limits::default() })`:

- `max_source_bytes` limits input before parsing.
- `catalog` bounds operation and parameter counts.
- `compilation` controls source, expanded IR, helper and compilation work limits.
- `execution` controls evaluation shape, bindings and stack frames.

Supply the initial `Fuel` when starting a session. Every language slice, capture,
re-entry and explicitly charged callback uses that same meter. There is no
implicit refill across Effects. A callback should charge before bounded work and
classify exhaustion as a failure. Native Rust remains trusted: Fuel cannot
preempt a callback that blocks or loops, and mutable meter access must not be
used to replace or refill it accidentally.

This convenience layer accepts scalar argument domains and one declared scalar
return type per operation. It validates the existing scalar string/list bounds
on replies. It does not adapt native object fields, groups, custom result
domains, durable recovery, wire protocols or GUI dispatch. Use
`leselang_vm::native` and the existing `OperationCatalog`, HIR environments and
`LocalVm` for those custom adapters; their interfaces remain available.

Native adapters can opt into typed result operands using
`CallFlowEnvironment::call_native_argument_type`, whose default refuses them,
and prepare mixed arguments with `PreparedValueCall` /
`evaluate_value_call_arguments_in_scope`. The reference `protocol_hosts` program
discovers an object, binds the native reply and passes it to observation and
action operations. Actual object/lease validation and live authority stay with
the adapter; the shared compiler and VM still own language execution. See the
[native object operand contract](host-protocol.md#native-object-operands) for
the runtime admission requirements.

`compile_catalog_typed_program` additionally admits exact host-declared helper
parameter types through `CatalogSourceEnvironment::source_type_name`; the
default hook rejects unknown type names. The AppKit and macOS AX controls hosts
map `object` and `snapshot` to their own native metadata. A helper can receive
a previously bound native result while scalar task inputs arrive separately
from Rust or the host CLI. Native values cannot be passed in through task entry
arguments, and snapshot field projections still return scalar values. The
[AppKit task](../hosts/appkit/examples/text_task.lese) and
[AX controls task](../hosts/macos-ax/examples/controls_text_task.lese) show this
combination. Application scope, native identity, observation freshness and
live authorization remain the adapter's responsibility.

The high-level failure suite runs both inside the library workspace and from
the independent consumer:

```sh
cargo test -p leselang-vm --test embedding --locked --offline --profile lean
cargo test --manifest-path consumer/Cargo.toml --test embedding --locked --offline --profile lean
cargo test --manifest-path consumer/Cargo.toml --locked --offline --profile lean
```

## Lower-Level Reference Host

The complete [native counter](../crates/leselang-vm/examples/native_counter.rs)
imports `leselang_vm::native` and implements the host contracts directly. It
uses the same real compiler and session engine, with synchronous and explicit
queued host loops. Two calls produce 42.

```sh
cargo run --example native_counter --locked --offline --profile lean
cargo run --example native_counter --locked --offline --profile lean -- --cancel
cargo run --example native_counter --locked --offline --profile lean -- --queued
cargo run --example native_counter --locked --offline --profile lean -- --queued-cancel-pending
cargo run --example native_counter --locked --offline --profile lean -- --queued-cancel-reply
```

Cancellation after the first synchronous effect retains 19. Cancelling queued
work before dispatch produces no mutation; cancelling after dispatch rejects the
late reply but retains the committed mutation. The other queued VM still reaches
42. `--deny`, `--revoke` and `--queued-revoke` deliberately exit unsuccessfully.

The example's tests cover these refusals, native failure, cold invalid input,
fuel cutoffs, stale/wrong-typed replies and isolated cancellation:

```sh
cargo test --example native_counter --locked --offline --profile lean
cargo test --manifest-path consumer/Cargo.toml --example native_counter --locked --offline --profile lean
```

## Custom Adapter Responsibilities

Supply an operation catalog with signatures, capability requirements and stable
schema identity. Bind source names against that catalog before execution. Keep
live permission checks immediately before native mutation, not only at compile
time. Validate authentic receipts against the current execution and request.

Bound source size, compilation, IR, frame depth, fuel and native callback work.
Fuel only bounds work charged through the language protocols. It cannot stop a
callback that blocks or loops forever, and replenishing a meter is host policy.

Preserve the original session and fuel across yields. Explicitly close the local
scope and deliver cancellation to any external queues or collectors. A rejected
reply is not automatically a retry authorization; a committed effect is not
rolled back by cancellation or by a failed later expression.

For a GUI host, map each operation onto the framework's dispatcher and keep
thread-affine objects local. A GUI event loop may drive polling, but Leselang
does not automatically discover widgets or adapt a toolkit. The headless GUI
consumer tests are protocol examples, not a shipping Avalonia/FFI integration.
The separate [AppKit host](appkit-host.md) demonstrates the next concrete step:
real application-owned macOS buttons and a text field, bounded control
discovery, text replacement, native target/action dispatch, typed object operands
and an explicit main-thread event pump. Its form verifies the edited value and
the value captured by Save, with input changes invalidating stale Save actions.
Its framework bridge does not alter the scalar convenience API or become a
language dependency.

The [macOS Accessibility host](macos-ax-host.md) adapts the same native contracts
to a configured TextEdit document or a Calculator window in another
process. Its profiles share the typed driver while retaining separate snapshot
types and operation policies. TextEdit's existing `Backend` and `Snapshot`
entry points remain available. The original Calculator profile exposes one window capability;
button names are bounded metadata resolved only under that capability, rather
than independent object references. Both profiles check the process and element
scope and live permission, explicitly pump their queued native operation, then
request a new observation to verify the resulting value. External AX snapshots cannot supply complete
mutation history or an atomic read/write transaction, so this adapter documents
its weaker freshness guarantee separately. The scalar convenience API and
the application-owned AppKit host keep their existing contracts.

Its additive [controls mode](macos-ax-controls.md) uses a portable
`ControlsBackend` over the same driver to list controls, resolve a key or exact
selector, observe a per-control native reference and queue a press or text
replacement. Keys are connection-local metadata and never replace native
authority. Result domains distinguish separate controls, and the expected
snapshot includes the complete observed scope so a changed dependency can
invalidate an otherwise unchanged target. This API belongs to the independent
host workspace; it does not add GUI discovery or native operands to the scalar
embedding convenience API. The original profile entry points remain usable.

For another macOS application, the host workspace exposes
[`ApplicationSpec`, `WindowInfo` and `WindowSelector`](../hosts/macos-ax/src/scope.rs),
with `ApplicationAccess` as the native connection. An embedder selects an exact
bundle path and optional PID, inspects bounded window metadata, then obtains
`ControlsAccess` by a unique metadata selector or a key from that same
connection. The selected native window remains pinned even if its title
changes; removal or replacement refuses later access. The
[application selection guide](macos-ax-applications.md) provides the CLI and
Rust flow. These remain host-side decisions before the same controls session
runs, with no framework dependency added to the language crates.

An optional [widgets catalog](macos-ax-widgets.md) extends that host-side model
to popup menus, checkbox state, item selection and scrollbar positioning. Its
separate backend and snapshot types keep the existing `ControlsBackend` and
control literals usable. Widget source still uses native references, historical
observations, explicit revision-checked delivery and a separate postcondition
observation. It does not add native GUI operands to the scalar embedding API.
The 13-operation widget catalog also supports exact role/value discovery for
controls whose text appears in `value` rather than their label. Its Finder
reference uses separate explicit window sessions and verifies native item
membership before selecting a row; the guide includes the public Rust API and
the recorded desktop flow.
An [explicit auxiliary-process grant](macos-ax-auxiliary-processes.md) extends
only the widget connection's native process policy for embedded helper views.
Its fixed process identities and shared monotonic revocation remain host
configuration; the language catalog and scalar embedding API do not change.

## Dependency Setup

The [consumer manifest](../consumer/Cargo.toml) is a working local-path example.
Use `leselang-vm` as the entry point, choosing `embedding` for the scalar
convenience API or `native` for the complete host contracts. A local consumer
needs only the VM crate for the high-level API:

```toml
[dependencies]
leselang-vm = { path = "../leselang/crates/leselang-vm" }
```

Adjust the path to your checkout. No product feature must be disabled in this
repository: all supported feature combinations remain native.

For a separate Rust application, this dependency pins the LeseLang 0.5.3 source revision.

```toml
[dependencies]
leselang-vm = { git = "https://github.com/Team-silvortex/leselang.git", rev = "4bf946f7304e55247e1cd7b174502834cfd5a697" }
```

Cargo selects the project revision through `rev` and reports the crate's
manifest version as `0.5.3` in the consuming application's lockfile.
For earlier pins and compatibility checks, see the
[source revision table](versioning.md#development-snapshots).
