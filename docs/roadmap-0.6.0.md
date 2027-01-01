# LeseLang 0.6.0 roadmap

**Let people take over, keep what still applies and hand back the
remaining work under fresh authority.** Start
with the [existing protocols](protocol-map.md). Aim for zero new language
syntax, zero new required frame fields and no extra round trip on the
single-host path. These are design targets. [0.5.3](../project/version.json)
records the current source baseline. Its [checks](acceptance/README.md#2027-01-01--leselang-053-release-candidate)
cover mixed versions and interrupted calls. The 0.6.0 comparisons below retain the 0.5.0 control
and still require separate qualification.

**Real application feedback guides new capabilities.** Start with the
work a user could not finish or had to repeat. Use the [mainline
criteria](development-mainline.md#how-a-task-is-selected) to decide
where the problem belongs. Keep the trials below as regression checks.
Correctness, compatibility, measured performance and release checks
continue independently of new requests.

## 1. Preserve task declarations during discovery

**Passed in the independent JavaScript Consumer.** The
[original mismatch](acceptance/javascript.md#2026-12-21--directory-projection-and-context)
and the [repeat check with the 0.5.0 worker and Bridge](acceptance/javascript.md#2026-12-21--directory-task-projection)
use the same protocols. Keep the [discovery cases](../fixtures/discovery/v1.json)
as independent expectations for both catalogs.

- Derive `id`, `inputs` and `effect` once from an admitted catalog. Test
  zero, one and two named inputs, changed task names and reordered
  arguments. Preserve the host's exact input names. An absent or
  inconsistent declaration must stop publication before dispatch.
  Never use a task's spelling to classify writes. Keep GUI input mode
  and the scalar binding's native parameter order in their own adapters.
- Check the [article tasks](../consumer/javascript/agent/multi-input-catalog.mjs).
  `read_title`, `read_content` and `check_article` stay read-only.
  `publish_article` takes `title` and `content` and writes. Check the same
  projection against the [generated inventory catalog](../fixtures/host-semantics/stock-tasks-v1.json).
- Discover without invoking handlers. With fresh approval execute through
  the original binding and verifier. Count actual writes separately.
  Publish only what the host offers for that object.

## 2. Use one live directory across runtimes

**Passed locally on macOS arm64.** The [mixed trial](acceptance/javascript.md#2026-12-21--mixed-directory)
put a Rust selection process, a Node service and an embedded Wasm editor
in Chrome in [one directory](host-directory.md#one-directory-across-runtimes).
The owner advanced the revision when the selection changed A → B → A,
even though the title stayed identical. A second catalog made discovery
ambiguous. Changing that other catalog left the pinned workflow live.

| Interruption observed by the original editor | Edits retained | Saves retained |
| --- | ---: | ---: |
| Before editing | 0 | 0 |
| After editing, before saving | 1 | 0 |
| After saving, before delivery | 1 | 1 |

These counts held for a selection change, native exit and restart, and
editor replacement. Each new editor received zero stale writes and saved
once after explicit selection and fresh approval. An old verified receipt
could not complete the replacement's pending save. Keep checking the actual
commit at the destination even if cancellation reached the caller first.

### Give back a smaller task

The [local draft trial](acceptance/javascript.md#2026-12-29--handing-back-an-edited-draft)
tests an intervention without requiring a person to write a program.
Typing ends the transfer. A separate choice lets the editor verify or
save the current title without another upstream read. The new agent has
no title setter. If the user intervenes again, including after the save,
the old answer cannot complete the new request.

The editor trial covers one title in one open document. It adds no
language or wire field. Let application reports show where preserving
part of a user's work during handback still breaks down.

## 3. Check recovery and tracing independently

Both trials depend on the shared directory. Neither requires the other.

**Recovery passed with local host sessions.** The [query-only reader](host-delegation.md)
followed the [application's current login](account-pairing.md#follow-the-host-session).
Old login, logout and delivery events arrived in all six orders. Returning
to the original account required a new assignment and approval. Stale
notifications left the new grant intact. The [recovery checks](acceptance/javascript.md#2026-12-21--host-session-recovery)
found one job after one lost reply and two distinct receipts after two
independent writes of identical content. Recovery submitted nothing.
When another account alone reached the goal, the first request stayed
`unknown`. The current state justified `goal_met` and [per-request proof](recovery-proof.md)
remained `unresolved`.

**Tracing passed across a local grant-owner restart.** The
[mixed directory trial](acceptance/javascript.md#2026-12-21--tracing-across-owner-restart)
compared 24 Chrome documents. Each retained one edit and one save with
logging disabled, enabled, throwing or overflowing. The caller received
no result for either interruption. The owner could distinguish a
[missing reply from a discarded one](host-directory.md#read-a-trace-after-the-caller-leaves)
when it observed the adapter finish. Old labels granted no access. The
new owner required fresh approval. An independent job recovery with
tracing disabled found one write and made zero new submissions.

The Rust task mapper now accepts the existing session subscription for
one execution. The VM, wire formats, required fields and number of
application calls stayed the same. Candidate qualification is still open.

## 4. Qualify the same candidate

This is a separate open [tensor goal](development-mainline.md). Include
the in-page handback in the candidate run. Check the new title, original
cancellation, grant retirement, upstream reads and total saves with both
trace settings. Earlier receipts remain controls for their own revisions.

- Compare [inventory](../benchmarks/inventory/README.md) reads and two-Effect
  reservations with 0.5.0. Separate cold start, sustained calls, discovery,
  dispatch and verification. For the [directory](../benchmarks/session-log.md#three-application-directory)
  measure lookup, change processing and tracing under the same load.
  Reverse run order, retain raw samples and report p50 and p95. Investigate
  repeatable regressions with profiling off before promotion.
- Keep existing call paths, Fuel, revocation and failure semantics. Retain
  the [older caller matrix](versioning.md#check-a-mixed-version-deployment).
  Add the 0.5.0 caller with all four old/new SDK and worker combinations.
  Compare the default frame fields and exchange counts. Run the
  [installed checks](testing.md) on one clean candidate, including
  `all`, `portable-tasks`, `browser-consumer` and `browser-wasm`.
  Record the revision, artifact digests, actual platforms, skips, failures
  and independent state reads.

**Before extending a format**, show two cases that the receiver must
handle differently but cannot distinguish using existing fields, bound
session state or an authoritative read. Document the smallest opt-in
change, its lifetime, older-peer behavior and measured cost. Until then,
keep relations in host data and observable dependencies. No global graph,
central scheduler, automatic retry or product-specific VM dependency is
required. The [mainline](development-mainline.md) selects the next trial.
