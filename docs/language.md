# LeseLang Scalar Language And CLI

The `leselang` executable describes its host catalog and formats, checks and
runs source. Checking and running
use the current scalar language profile and the same compiler and session
engine as Rust embedding. Executable programs are UTF-8 source files containing
`fn` declarations and a selected entry function. The default entry is `main`;
`check` and `run` can select another function with `--entry NAME`. Entries are
parameterless by default; `--text NAME VALUE` explicitly supplies string task
inputs.
The `.lese` extension is a convention; the CLI accepts any file path.

## Run A Program

From this checkout, with the pinned Rust toolchain and dependencies fetched:

```sh
cargo run -p leselang-vm --bin leselang --locked --offline --profile lean -- check examples/arithmetic.lese
cargo run -p leselang-vm --bin leselang --locked --offline --profile lean -- run examples/arithmetic.lese
cargo run -p leselang-vm --bin leselang --locked --offline --profile lean -- run examples/two_effects.lese --allow stdio
```

The arithmetic program prints `42`. The Effect program prints `first` and
`second` on separate lines. To use the executable directly, build it with
`cargo build -p leselang-vm --bin leselang --locked --offline --profile lean`;
it is then available at `target/lean/leselang`.

```text
leselang describe [--diagnostic-format text|json]
leselang check FILE [--entry NAME] [--text NAME VALUE]... [--allow stdio] [--diagnostic-format text|json]
leselang run FILE [--entry NAME] [--text NAME VALUE]... [--allow stdio] [--fuel N] [--trace-effects] [--diagnostic-format text|json]
leselang fmt FILE [--check] [--diagnostic-format text|json]
leselang --help
leselang --version
```

Use `-` as the input path to read source from standard input. Use `--` before
a path beginning with a hyphen. `-h` and `-V` are aliases for help and version.
The source limit is 16 KiB. `run` starts with 10,000 units of Fuel by default;
`--fuel N` supplies an unsigned integer budget, including zero.

`check` parses, resolves operations and checks types and limits without invoking
host callbacks. It is quiet on success. `run` executes the program and prints its
final scalar value as a JSON literal, except that a final `none` produces no
extra line. String results are escaped and quoted; lists use JSON arrays. An
absent `optional_string` prints `null`, while a present one prints its quoted
string. `std.print` writes its text directly, without result-value quoting. Diagnostics go to
standard error. Exit status is `0` for success, `2` for command-line usage
errors, and `1` for input, formatting, compilation, execution or discovery failures.

## Inspect The Host Catalog

`leselang describe` writes one versioned JSON catalog record to standard
output, followed by LF. It describes the same `std.print` registration used by
`check` and `run`: its required `message: string` operand, `none` result and
`stdio` capability label. It requires no source file, permission grant or VM
session and invokes no callback. The output describes supported operations;
it does not grant the listed capability.

```sh
target/lean/leselang describe
target/lean/leselang describe --diagnostic-format json
```

Both commands emit the same catalog format. `--diagnostic-format` affects
errors on standard error only. `describe` accepts no file or execution options
such as `--allow`, `--fuel`, `--entry` or `--text`. Registration or encoding
failure uses `LSD0001`; output write/flush failure uses `LSD0002` without retry.
The [host discovery guide](host-discovery.md) specifies the shared JSON schema,
256 KiB encoded output cap and offline AppKit/AX profiles. Host catalogs list
host operations, not the pure language builtins or a source file's task entries.

## Select An Entry Function

Use an explicit entry to keep several tasks in one source file. For example,
[the named-entry example](../examples/entry_points.lese) has `preview` and
`report` tasks that share an `answer` helper; it has no `main`:

```sh
target/lean/leselang check examples/entry_points.lese --entry preview --allow stdio
target/lean/leselang run examples/entry_points.lese --entry preview --allow stdio
target/lean/leselang run examples/entry_points.lese --entry report --allow stdio
```

`preview` returns `42`. `report` delivers two Effects, printing `answer: 42`
and `report complete`. Even `preview` requires `--allow stdio` at compilation:
the compiler validates every declaration and branch, including unselected
functions and unused helpers. Selecting an entry does not remove other source
or exempt it from operation, permission, type or resource checks.

The selected function must exist and, without `--text`, take no parameters. No function may call
the selected entry, including an unused helper or a cold branch. In particular,
`fn main() = report()` prevents selecting `report`: `main` would call the
entry. Have independent task functions call a shared helper instead. When a
different function is selected, `main` is an ordinary helper and may itself be
called. Without `--entry`, `main` is selected.

`--entry` may appear before or after the file, at most once per `check` or
`run`. Names are case-sensitive ASCII identifiers of 1–64 bytes, starting with
a letter or underscore and continuing with letters, digits or underscores;
`body`, `fn`, `true`, `false` and `none` are reserved. Invalid option values are
usage errors (exit 2). A missing declaration, a parameterized entry without
`--text`, or a violation of the entry-call rules is a compilation failure
(exit 1). The option terminator
`--` still makes subsequent arguments file names. Entry selection is a
compilation choice; it adds no dispatch, retry or Fuel charge.

Rust hosts use [`Host::compile_entry`](embedding.md#select-and-inspect-a-program)
and can inspect the selected name and inferred scalar result type before
starting a session.

## Supply Text Inputs

Use `--text NAME VALUE` to supply a required string parameter without editing
the source. The value is data: LeseLang does not parse it as an expression,
expand source text or interpret escape sequences. Shell quoting still controls
which bytes reach the executable. This example supplies a name to a reusable
task and prints `"Hello, Ada"`:

```sh
printf '%s\n' 'fn greet(name: string) = concat(left: "Hello, ", right: name)' |
  target/lean/leselang run - --entry greet --text name 'Ada'
```

`check` accepts the same inputs and validates their complete named signature
and scalar bounds without creating a session or invoking a host operation:

```sh
printf '%s\n' 'fn greet(name: string) = concat(left: "Hello, ", right: name)' |
  target/lean/leselang check - --entry greet --text name 'Ada'
```

Supply each declared input exactly once. Inputs may appear in any order,
before or after the file; the host binds them in declaration order. The CLI
accepts at most eight `--text` options, with unique parameter names following
the same 1–64 byte identifier rules as `--entry`. Each value must be UTF-8 and
at most 4,096 bytes. An empty string is valid. The next argument is always the
value, even when it starts with `-`; quote values containing spaces or newlines.
`--` ends option parsing as usual, so put task options before that terminator.

Malformed options, duplicate input names and oversized values are usage
errors (exit 2). Missing or unknown parameters and a string supplied to another
declared type are input failures (exit 1, code `LSI0002`, phase `input`), with
no source span or session Fuel value. If no `--text` is present, the original
parameterless compilation path applies; a parameterized entry is still a
compilation error. `--text` cannot be used with `fmt`.

All declarations remain checked, including unused helpers and cold Effects;
text inputs cannot grant capabilities or exempt a branch from validation.
Starting with validated inputs consumes no Fuel; reading them during execution
uses the existing VM costs. Rust hosts can supply all six scalar types through
[`Host::compile_task` and `start_with_arguments`](embedding.md#supply-typed-task-inputs).
The standalone CLI deliberately exposes string ingress through this option.

## Format Source Without Losing Comments

`fmt` writes formatted source to standard output. It never modifies the input
file. `fmt --check` writes no formatted source and succeeds only when the input
already matches the formatter's output byte for byte. A difference, including
line endings or a missing final newline, exits with status 1 and a diagnostic.
This makes the same command usable with an editor or a CI check:

```sh
target/lean/leselang fmt examples/arithmetic.lese
target/lean/leselang fmt examples/arithmetic.lese | target/lean/leselang fmt --check -
printf '%s\n' 'fn main() = 42' | target/lean/leselang fmt --check --diagnostic-format json -
```

Formatting is a syntax operation. It accepts syntactically valid declarations
without requiring a `main`, registered host operations, capability grants or
successful type checking. For example, an external GUI host's source can be
formatted by this CLI even though its operations are absent from the CLI's
catalog. Formatting neither invokes callbacks nor establishes that the program
can execute. Use `check` separately for the current scalar CLI profile.

The formatter preserves the spelling and order of every non-whitespace token,
including strings and existing commas. It retains `//` comment text, order and
placement between the same neighboring tokens; a line comment remains a line
comment. String contents such as `//`, escapes and literal CRLF are not treated
as layout. Layout whitespace uses LF, two-space indentation and a blank line
between declarations. Original CR bytes inside comment or string tokens remain
unchanged, so a preserved comment line can still end in CRLF; the formatter
does not promise to convert every line ending in the file. Nonempty calls use
multiple lines; empty calls without internal comments stay compact. Function
parameter signatures stay compact unless a comment requires a line break.
Commas are neither added nor removed.
Formatting already formatted source produces the same bytes.

The CLI applies its 16 KiB limit to both input and formatted output. Syntax
errors and oversized output are rejected before writing any formatted source;
an operating-system write failure can still leave partial stdout and is not
retried. `--check` can be supplied once and only to `fmt`; `--entry`, `--text`, `--allow`
and `--fuel` do not apply to formatting. Input `-`, the `--` option terminator and diagnostic
format selection behave as for the other commands.

Rust callers can use the independent syntax API directly:

```rust
use leselang_syntax::format_source;

fn main() {
    let source = "// Keep this note.\nfn helper()=host.window.find()";
    let formatted = format_source(source).expect("valid syntax");
    assert!(formatted.contains("// Keep this note."));
    assert_eq!(format_source(&formatted).unwrap(), formatted);
}
```

`format_source(&str)` returns `Result<String, Vec<Diagnostic>>` and starts from
the original source. It applies the syntax crate's 256 KiB input/output budget;
hosts with a smaller source budget must also check the formatted size. The
older `format(&SyntaxTree)` API keeps its existing AST-based, comment-erasing
behavior and may produce different layout. Use `format_source` for source
editing that must retain comments.

## Diagnostics For Editors And Agents

The default `text` diagnostics retain file/line information and readable source
excerpts where available. Select `--diagnostic-format json` for one JSON object
per diagnostic line on standard error. Successful commands leave standard
error empty by default. Use `run --trace-effects` to observe a successful run.

After building the executable, these commands exercise successful checking,
a compilation failure and a runtime failure respectively:

```sh
target/lean/leselang check --diagnostic-format json examples/arithmetic.lese
printf '%s\n' 'fn main() = missing()' | target/lean/leselang check --diagnostic-format json -
printf '%s\n' 'fn main() = div(left: 1, right: 0)' | target/lean/leselang run --diagnostic-format json -
```

The last two commands intentionally exit with status 1. Parse standard error
one line at a time; it is a stream of records, not one JSON array. Standard
output remains a separate stream and may contain an earlier committed Effect
even when execution later fails. The format option applies to `check`, `run`
and `fmt`, may be supplied once, and accepts exactly `text` or `json`.

Arguments are processed in order. Put `--diagnostic-format json` immediately
after `check`, `run` or `fmt` in an agent invocation so subsequent usage errors also
use JSON. An error before that option has been successfully parsed uses the
default text format; an unknown command or malformed format value cannot opt
into JSON retroactively. `--` still ends option parsing.

The version 1 diagnostic record has these fields:

| Field | Contract |
| --- | --- |
| `schema_version` | Integer `1`, identifying this CLI diagnostic presentation schema. |
| `severity` | `"error"`. |
| `phase` | `"syntax"`, `"compile"`, `"runtime"`, `"input"`, `"usage"`, `"format"` or `"discovery"`. |
| `code` | Original parser `LSE...` code, or `LSC0001` for compilation, `LSR0001` for runtime, `LSI0001` for source input, `LSI0002` for task-input binding and `LSU0001` for usage failures. Formatting uses `LSF0001` for a `--check` difference, `LSF0002` for output exceeding the CLI limit and `LSF0003` for an output write failure; the syntax formatter's `LSE2002` output-limit error also has phase `format`. Discovery uses `LSD0001` for registration/encoding failures and `LSD0002` for output failure. |
| `kind` | Public diagnostic category: `syntax`, `compilation`, `unknown_operation`, `capability_denied`, `runtime` or `host_uncertain`; CLI presentation adds `input`, `usage`, `format` and `discovery`. |
| `message` | Descriptive text, bounded to 512 Unicode scalar values. Wording is not a parsing contract. |
| `path` | Input path display text, or `null` when no path applies. Non-UTF-8 operating-system paths use a lossy UTF-8 display; this is not a round-trippable file identifier. Standard input uses `"-"`. |
| `path_truncated` | Whether the displayed path was shortened to 256 Unicode scalar values. |
| `span` | `null`, or `{ "start": N, "end": N }` describing a half-open UTF-8 byte interval in the original source. |
| `range` | `null`, or `{ "start": { "line": N, "column": N }, "end": { "line": N, "column": N } }` for the same interval, with an exclusive end. Lines and columns start at 1; columns count Unicode scalar values. |
| `help` | CLI-specific advice, or `null`. It does not grant permission or authorize retry. |
| `fuel_remaining` | Remaining original session Fuel when known for a runtime failure; otherwise `null`. |

If a separator is missing before a named argument or parameter, the
parser points to the following name. Check the preceding item for a
missing comma. If the requested entry is absent, the highlighted
declaration can be valid. The CLI's `help` names the selected entry
(`main` by default). For [this multi-entry file](../examples/entry_points.lese),
use `leselang check examples/entry_points.lese --entry preview --allow stdio`.

LF separates source lines, with CRLF advancing once at LF. Columns are neither
UTF-16 offsets nor terminal display widths; an editor using another coordinate
system must convert them against the original source. Invalid or unavailable
locations have both `span` and `range` set to `null`. Runtime error records
have no location. The optional Effect trace identifies the source call when
execution has reached a host request.
Formatting diagnostics do not consume Fuel. Parser failures during `fmt` retain
their syntax category and original source spans; a formatting difference is
not reported as a syntax or type error.

Consumers should check `schema_version`, use `phase`/`kind`/`code` for
classification and tolerate unknown fields and future categories. JSON object
field order and exact `message`/`help` wording are not stable interfaces. Strings
are JSON-escaped, not terminal-rendered; decoded text still needs the escaping
appropriate to its destination. This schema describes diagnostic presentation,
not an Effect transport, VM checkpoint or general stable FFI ABI. Rust hosts
can use the same [public diagnostic views](embedding.md#structured-diagnostics)
without depending on the CLI or its serialization.

## Trace Host Effects

Use `run --trace-effects` to see when the VM requests each host operation,
when the host authorizes and dispatches it, and when the VM accepts the reply.
For example, capture the trace while the two calls to `std.print` write
`first` and `second` to the terminal.

```sh
target/lean/leselang run --diagnostic-format json --trace-effects --allow stdio examples/two_effects.lese 2>effects.jsonl
cat effects.jsonl
```

Each trace line is a JSON object with `schema_version: 1`, `kind: "effect_trace"`,
an `event` and the `fuel_remaining` at that boundary. The example produces ten
records in order.

| Event | When it appears |
| --- | --- |
| `session_started` | The CLI has started the session. |
| `effect_requested` | Polling yielded an Effect. |
| `effect_authorized` | The session authorized dispatch. |
| `effect_dispatched` | Dispatch returned a reply for the VM. |
| `effect_accepted` | The VM accepted the reply. |
| `session_completed` | The VM completed and the CLI successfully handled its final output. |
| `session_failed` | The run failed. The record includes the diagnostic `code` and the failing `stage` (`poll`, `authorize`, `dispatch`, `accept` or `output`). |

The four `effect_*` events repeat for each request. Use `effect_index` to
distinguish calls to the same `operation`. In this example both operations are
`std.print`, with indices 1 and 2. A failure inside an Effect also carries
these fields. Indices start over in each session.

Each active Effect record also carries `path`, `path_truncated`, `span` and
`range` using the diagnostic conventions above. The interval covers the
entire host call in the original source. Calls inside a helper point into
the helper definition. Repeated execution of one call has the same range
and a different `effect_index`. Session boundaries outside an active Effect
omit the location fields. Argument values, return values, source text and
authorization tokens are omitted.

Add `--fuel 15` to the command above to stop during the second dispatch.
The first print is already visible. The `session_failed` trace record points
to line 3, column 11 in `examples/two_effects.lese`, the start of the second
`std.print`.

To see what survives a failed run, print one line before a failing conversion.

```sh
printf '%s\n' 'fn main() = bind(done: std.print(message: "first"), body: parse_integer(value: "bad"))' |
  target/lean/leselang run --diagnostic-format json --trace-effects --allow stdio - 2>failure.jsonl
cat failure.jsonl
```

The run exits with status 1. Standard output still contains `first`. After the
accepted print, `session_failed` reports the `poll` stage and the runtime
diagnostic explains the conversion failure. Input and compilation errors,
including a missing `--allow stdio` grant, precede session start and produce
only the diagnostic. Diagnostics default to text. The commands above select
JSON so an agent can parse every stderr line and distinguish trace records by
`kind`.

Trace writes are best effort. A trace write failure does not interrupt
execution, so a file can end before the final event. To verify a side effect,
inspect the host's output or read back its state. A failed host write may have
already changed that state. Tracing neither retries nor rolls back the operation.
See [host verification conditions](host-semantics.md).

### Subscribe to one session

Give the CLI the same opaque ID as the calling agent to correlate their
records. The ID accepts 1–64 ASCII letters, digits, dots, underscores or
hyphens. Standard output carries the program's output. Session observations
use JSON Lines on standard error.

```sh
target/lean/leselang run --diagnostic-format json --log-session job-42 --log-level debug --allow stdio examples/two_effects.lese
```

Select records with `kind == "lese_log"` and `session_id == "job-42"`.
Each has `schema_version: 1`, a `level`, an `event` and `fuel_remaining`.
Effect observations include the one-based `effect_index` and the catalog
`operation`. The unified record omits source locations, diagnostic text,
arguments and replies. Process diagnostics have their own record kinds.
The caller chooses where to send or retain each stream.

`--log-session` defaults to the `info` threshold. In the example,
`debug` receives ten records, `info` receives the two session boundaries,
and `warn` or `error` receives zero records on success. A run that fails
after session startup emits `session_failed` at `error` with its `stage`.
Omitting `--log-session` disables unified events. Supplying `--trace-effects`
as well emits the original source-located trace alongside the unified stream.

## Expressions, Names And Helpers

Every function body is one expression. Calls use named arguments, including
arithmetic; there are no infix `+` or `*` operators. Argument labels must match
the declaration and may be written in a different order. Comments start with
`//`; line breaks and indentation are whitespace, and a trailing comma is
allowed in a call.

Keep an agent's explanation outside the submitted source, or prefix each
explanation line with `//`. A bare `Done` after the function body produces
`LSE1006`. With `已完成` the lexer also reports `LSE0002` for each unknown
token before the parser reports `LSE1006`. Both inputs stop before execution.

Host operation names may contain multiple dot-separated identifiers, such as
`gui.window.find`. The full name is one catalog key, matched exactly by the
host; dots do not import modules, discover objects or grant capabilities.
The CLI still registers only `std.print`.

```text
fn double(n: integer) = mul(left: n, right: 2)
fn main() = double(n: 21)
```

The CLI accepts the scalar type names below for helper parameters. A typed
host can also declare native types for helpers. For example, the
[registered host](../hosts/registered/src/catalog.rs) supplies `object` and
`snapshot`. Its [publication task](../consumer/javascript/publish.lese) passes
a snapshot to `input_ready`. If the type after `:` is missing, `LSE1204`
points to the next token. Choose a type supported by the target host.

Return types are inferred. Helpers have their own local scope, may call
other helpers and may contain host operations. Recursive or mutually recursive
helpers are rejected. The compiler checks unused helpers and unchosen branches
too. Unreachable code does not hide unknown operations or type errors.
For generated tasks, compare [sixteen reads with different nesting and
grouped helpers](scalar-source-shape.md).

`bind` names a result for its `body`. The first argument's label is the new
local name; `body` is reserved by this form. A binding can hold a pure result or
a host Effect's reply. Names are immutable and cannot shadow an active local.

```text
fn main() = bind(
    answer: add(left: 19, right: 23),
    body: to_string(value: answer),
)
```

Here `answer` holds the result, and `value` is the parameter declared by
`to_string`. Writing `to_string(answer)` gives `LSE1106` at the closing
parenthesis. Use the parameter name from the function or host signature
on the left of the colon and the local name on the right.

The same rule applies to literals and nested calls. In
[`two_effects.lese`](../examples/two_effects.lese), writing
`std.print("first")` gives `LSE1105` at the string. The signature calls
for `std.print(message: "first")`. Omitting `body:` before the second
`std.print` gives `LSE1106` at the dot. Both diagnostics show the
`name: value` form. The parser leaves the choice of name to the caller.

## Scalar Values

| Type | Example | Meaning |
| --- | --- | --- |
| `integer` | `42` | Unsigned 64-bit integer, from 0 through 18446744073709551615. |
| `boolean` | `true`, `false` | Boolean value. |
| `string` | `"hello"` | UTF-8 text, at most 4,096 bytes. |
| `none` | `none` | A unit value. |
| `optional_string` | `optional_string(value: "hello")` or `optional_string(value: none)` | Present or absent text; absence is distinct from an empty string. |
| `string_list` | `strings(first: "a", second: "b")` | Ordered strings, at most 64 items and 4,096 total UTF-8 bytes. |

There are no signed integer or floating-point values. Arithmetic is checked:
overflow, subtraction below zero, and division or remainder by zero fail rather
than wrapping. String literals support `\"`, `\\`, `\n`, `\r` and `\t`
escapes. Unicode characters may be written directly. In a closed string,
`LSE1108` selects the first unsupported escape, including its backslash,
even if the opening quote is on an earlier line.

`strings()` makes an empty list. Its argument labels must be unique, but they
are not stored as list keys; values retain source order. Lists contain strings
only. Optional values and lists are constructed through these functions rather
than special bracket syntax.

## Pure Operations

All binary operations below take `left:` and `right:`; unary operations take
`value:`. Values are not coerced between types.

| Operations | Accepted inputs and result |
| --- | --- |
| `add`, `sub`, `mul`, `div`, `rem` | Two integers → integer. |
| `lt`, `le`, `gt`, `ge` | Two integers → boolean. |
| `eq`, `ne` | Two values of the same scalar type → boolean. |
| `and`, `or`; `not` | Booleans → boolean. `and` and `or` short-circuit their right operand. |
| `concat` | Two strings → string. |
| `contains` | String and string → substring match. String list and string → exact element match. Both return a boolean. |
| `starts_with`, `ends_with` | Two strings → boolean. |
| `len` | String or string list → integer. String length counts Unicode scalar values, not bytes or grapheme clusters. |
| `char_at` | String and zero-based integer index → optional string. |
| `split` | String and separator string → string list. |
| `join` | String list and separator string → string. |
| `append` | String list and string → string list. |
| `item_at` | String list and zero-based integer index → optional string. |
| `optional_string`; `has_value` | Wrap string/none as optional string; test an optional string for presence. |
| `value_or` | Optional string and fallback string → string. The fallback is evaluated only when absent. |
| `to_string` | Integer, boolean or string → string. |
| `parse_integer`; `parse_boolean` | String → integer or boolean. Integer parsing accepts ASCII decimal digits only; boolean parsing accepts exactly `"true"` or `"false"`. |

Out-of-range `char_at` and `item_at` return an absent optional string. Character
indices, like string `len`, address Unicode scalar values.

Use list membership when an operation returns names or identifiers. For example,
this program returns `true` with `--text name save` and `false` with
`--text name sav`.

```text
fn main(name: string) = contains(
  left: strings(first: "save", second: "open"),
  right: name
)
```

List membership uses the same case-sensitive string equality as `eq`, including
for Unicode text. An empty list returns `false` for every query. An empty
string matches a list that contains an empty entry. A list supplied by a host
uses the same rules. Bind the reply, then pass the membership result to
`choose` to control a later Effect, as in the
[filter selection program shared by Rust, Node and C# Consumers](../fixtures/application-operations/list-membership.json).

## Branching And Recovery

`choose` takes a boolean `when` and two same-type branches. It evaluates only the
selected branch. A branch may contain a host Effect, but the condition must be
pure.

```text
fn main() = choose(when: true, then: 42, otherwise: 0)
```

`recover(value: ..., fallback: ...)` handles arithmetic failures and invalid
integer/boolean text from pure expressions. Both expressions must have the same
scalar type. It evaluates the fallback only when the value produces one of
those recoverable failures.

```text
fn main() = recover(value: div(left: 1, right: 0), fallback: 42)
```

It does not catch type errors, Fuel exhaustion, size/iteration limits, revoked
permissions or host failures. Host operations cannot be placed inside `recover`.
See [choice_recovery.lese](../examples/choice_recovery.lese) for a complete
program combining the forms.

## Bounded Loop And Fold

`loop` maintains one scalar state. The first argument label names it, `while`
is a pure boolean condition, and `next` produces a replacement of the initial
state's type. The result is the state when the condition becomes false.

```text
fn main() = loop(
    n: 1,
    while: lt(left: n, right: 16),
    next: mul(left: n, right: 2),
    limit: 4,
)
```

`limit` is a literal integer from 0 through 1,024, bounding successful updates.
If another update is needed after that budget, evaluation fails. Fuel is a
separate budget charged during the loop.

`fold` traverses a string list in order, carrying one scalar accumulator. Its
first non-reserved argument label names the accumulator. `item` is a literal
string naming the local variable for the current list entry. `next` must retain
the accumulator's type. An empty list returns the initial value.

```text
fn main() = fold(
    total: 0,
    items: strings(first: "Lese", second: "Lang"),
    item: "word",
    next: add(left: total, right: len(value: word)),
    limit: 2,
)
```

This returns `8`. A fold's literal `limit` ranges from 0 through 64 and must
cover the list's item count. Initializers, conditions, collections and update
expressions in these scalar forms must be pure; pure helpers are allowed.
Perform a host Effect with `bind` outside the loop or fold, then use its scalar
reply. See [bounded_loop.lese](../examples/bounded_loop.lese) and
[fold_strings.lese](../examples/fold_strings.lese).

## Host Effects And CLI Permissions

The CLI registers one reference host operation:

```text
std.print(message: string) → none
```

Grant it with `--allow stdio` on either `check` or `run`. Without that grant,
programs referring to it fail compilation, including references in cold
branches or unused helpers. The grant permits standard output only; the CLI
provides no filesystem, network or process operations to the language.

```text
fn main() = bind(
    first: std.print(message: "first"),
    body: std.print(message: "second"),
)
```

The host handles each operation through explicit `poll → authorize → dispatch
→ accept` before the next language slice runs. If a later expression or write
fails, earlier output remains visible. `std.print` charges the UTF-8 message
length plus one unit before writing, appends a newline and flushes. An I/O error
is classified as an uncertain host outcome because some output may already
have been written. Fuel bounds accounted work and does not preempt arbitrary
native code. No asynchronous scheduler is installed.

This CLI profile has no modules/imports, recursive functions, mutable global
variables, arbitrary objects or `seq`/`all`/`repeat` orchestration forms. The
broader native HIR protocols remain available to custom Rust hosts. To register
your own operations or adapt resources and event loops, use the independent
[Rust embedding guide](embedding.md).
