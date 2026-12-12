# Security Boundaries

Leselang executes against an explicitly implemented native host. Host callbacks,
destructors, clocks, storage and dispatch are trusted code, not sandboxed plugins.
Source/IR/fuel limits do not preempt arbitrary native callbacks. Scope revocation
is cooperative and cannot undo an already committed effect or survive every
process-abort scenario. Serialization alone does not authenticate a checkpoint.

Adapters must enforce current grants, authentic request/reply identity, bounded
input and native work, framework thread affinity, and durable effect settlement
when required. Do not execute untrusted scripts against an unrestricted host.

## Reporting a concern

Use [GitHub Issues](https://github.com/Team-silvortex/leselang/issues) for
ordinary integration problems. For sensitive reports, use **Report a
vulnerability** on the [Security tab](https://github.com/Team-silvortex/leselang/security)
if available. If no private channel is listed, open an issue asking only for
a private contact, without describing the issue or attaching any files.
Wait for a private channel before sharing details.

Include the revision, host assumptions, a minimal example and the expected
and actual outcome. Remove credentials and private application data.
This project makes no response-time commitment.
