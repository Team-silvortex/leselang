# LeseLang 0.4.0 Developer Preview

[Quick start](../README.md#try-it) · [中文入门](../README.zh-CN.md#快速上手) · [Host SDKs](../packages/README.md)

This source preview is for developers who want to expose one application
action to an agent and verify the outcome. You can try it locally without
a model account or desktop access.

## First run

1. From the preview source tree, follow the [CLI quick start](../README.md#try-it).
   Expect `42`, then two lines, `first` and `second`. Remove the explicit
   grant to check that neither line prints.
2. [Build and inspect the worker](node-agent-host.md#build-and-run). Check
   for package version `0.4.0` and the operations your host needs. Reading
   the catalog grants no permission to use the operations.
3. Run the [review example](node-agent-host.md#first-gui-workflow) three
   times, one command at a time. Expect exit codes **1, 0, 1**.
   Read-only access leaves the review pending. A granted click marks it
   done once. When the handler fails after saving, the review still reads
   `done` but verification fails. Inspect the state before deciding what
   to do next.

## Coming from 0.3.8

The preview brings together the [integration guide](using-lese.md),
[中文指南](using-lese.zh-CN.md) and new recovery tests in the independent
Rust application. When two writes lose their replies, the application
[reconciles them individually](acceptance/README.md#2026-12-12--two-missing-panel-receipts)
and keeps the parent waiting for a separate decision. Storage, evidence
and recovery policy belong to the application.

The language, VM interfaces, GUI worker v3 and scalar worker v4 are
unchanged from 0.3.8. Keep your current dependency lock while you test
a separate checkout. Build the SDK and worker you plan to use, inspect
their versions and rerun a real application workflow before switching.

The [v0.4.0 release record](https://github.com/Team-silvortex/leselang/blob/v0.4.0/project/version.json) pins implementation
[`ec683971b77043b3c7cce6278f6706634a27108d`](https://github.com/Team-silvortex/leselang/commit/ec683971b77043b3c7cce6278f6706634a27108d).
Use that full SHA in a source dependency. Its own `project/version.json`
still names 0.3.8 because [registration](versioning.md#register-a-source-release)
happens in a later commit. The `v0.4.0` tag includes the registration.

## Scope and feedback

The preview ships as source. Build the [packages](../packages/README.md)
locally. Registry publication, a stable native ABI and host-independent
durable execution remain outside this preview. Fuel limits VM work.
The host must bound native handlers and check current permissions.
[Security boundaries](../SECURITY.md) · [First run and upgrade evidence](acceptance/README.md#2026-12-13--leselang-040-source-candidate)

For [integration feedback](https://github.com/Team-silvortex/leselang/issues),
include the exact commit, host, granted operation, expected outcome and
what the application retained. Use a synthetic example and keep sensitive
reports out of public issues.
