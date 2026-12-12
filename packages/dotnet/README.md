# LeseLang.Operations for .NET

Reference `LeseLang.Operations.csproj` from a .NET 10 application, or reference
its built assembly. The SDK uses the .NET base class library. Applications
supply the worker executable, their operation handlers and live grants.
The [C# host guide](../../docs/dotnet-host.md) shows how to register and run
a scalar operation through `OperationHost`.
Use [`ExecuteVerifiedAsync`](../../docs/dotnet-host.md#verify-selected-identifiers)
to compare selected identifiers with the application's state after completion.
Handlers can call `context.Interrupt(code)` to stop an Effect with a public
reason. The application decides how to reconcile any earlier writes.

For a local NuGet feed, run this from the repository root.

```sh
dotnet pack packages/dotnet/LeseLang.Operations.csproj --artifacts-path target/dotnet -o FEED
```

In the receiving project, add a `PackageReference`
to `LeseLang.Operations` with the version from the generated package. Run
`dotnet restore --source FEED` using the absolute feed directory.

`WorkerWire` provides the lower-level JSON Lines framing used by the scalar
host and the independent registered GUI peer. Keep one reader for each worker
stdout stream. Await each read or peek before starting another.

```csharp
var output = new LeseLang.Operations.WorkerWire(stdout);
var bytes = await output.ReadFrameAsync(cancellationToken);
using var document = LeseLang.Operations.WorkerWire.Parse(bytes);
```

The returned bytes include LF and remain valid across subsequent reads.
The reader caps a frame at 512 KiB. Parsing enforces strict UTF-8, unique
JSON fields and the depth limit. The protocol peer checks the selected
version, request size and scope, then calls `TryAcceptChallenge` on the
session's reader before dispatch. A false result retires the session.
Each reader admits up to 256 distinct challenges. The scalar v4 host also
checks the compact UTF-8 size of the inner request before calling the handler.
Whitespace and alternate Unicode escapes count according to the decoded record.
After a terminal report, the peer calls
`RequireEndAsync` and checks the child exit status. The
[registered GUI Consumer](../../consumer/dotnet/GuiWorker.cs) demonstrates
these steps through the SDK assembly.
