# Cleanup acknowledgement recovery

`DirectTeardown` records each attempt's business-cleanup outcome with
`POST /cleanup-operations/acknowledge`. A lost response or a transient 5xx does not prove that
the Service did not commit that acknowledgement. This document defines the bounded,
state-aware recovery protocol, its runner-visible records, and its fail-closed lease
behaviour. The Service-owned operation record, strict seven-field schema, state route, lease
generation fence, and compare-and-set transition are unchanged.

The protocol applies only to the acknowledgement path. Registration, owner binding, resource
deletes, absence read-backs, and unrelated requests keep their existing single-attempt
behaviour.

## Protocol

`DirectTeardown` freezes the existing seven-field acknowledgement body once:
`operation_id`, `lease_generation`, `product_result`, `teardown_result`, `scope_state`,
`resource_refs`, and `quarantine_reason`. It serializes that object once, computes
`body_sha256` over the UTF-8 bytes, and sends those exact bytes on every actual POST. Each
POST and state GET receives fresh machine authorization through `machineAuthHeaders`.

The owner-binding response is validated before it becomes the baseline
`(operation_id, phase, state_version)`. A matching direct HTTP 200 confirms only when the
parsed operation state has the expected operation id, phase `lease_terminal`, the exact
intended `product_result`/`teardown_result`/`scope_state` triple, and a forward state version
when the binding baseline is available. A clean validated 200 closes the attempt's
business-cleanup declaration immediately, with no state GET and no report attachment.

Every other acknowledgement outcome is non-confirmed:

1. The E2E awaits the `cleanup-acknowledgement-request` attachment before reading state or
   replaying. A persistence failure forbids replay but still permits the read-only state
   confirmation path.
2. The E2E reads `GET /cleanup-operations/{operationId}/state` once with fresh machine
   authorization.
3. A state with the same operation id, phase `lease_terminal`, a state version after the
   binding baseline, and the exact intended result triple confirms the acknowledgement without
   another POST. This confirmation is recorded as `confirmed_by_state`.
4. A replay is permitted only after a 5xx or thrown transport failure on the preceding POST,
   and only while the state has the same operation id, an acknowledgement-eligible nonterminal
   phase at exactly the baseline state version, null `product_result`/`teardown_result`/
   `scope_state`, `active_tasks = 0`, `pending_outbox = 0`, a remaining POST attempt, and a
   successfully persisted request record.
5. The replay sends the identical acknowledgement bytes once with fresh authorization. A
   validated matching 200 confirms it, or one final state read may confirm a matching terminal
   state. Confirmation after a replay is recorded as `committed_after_replay`.
6. A definite 4xx, a non-200 2xx or 3xx response, or a malformed/mismatched direct 200 never
   authorizes another POST. Its one state read may still confirm an exact already-terminal
   acknowledgement; otherwise the acknowledgement is unresolved with
   `acknowledgement_refused`.
7. Unavailable, thrown, malformed, changed, missing, or conflicting state fails closed. State
   reads are never retried on their own.

The acknowledgement-eligible nonterminal phases are `owner_bound`, `resource_capture_open`,
`teardown_claimed`, `business_cleanup_committed`, `identity_delete_pending`, and
`identity_absence_verified`.

## Bounds and authority

One `finalize()` sends at most two acknowledgement POSTs (the initial request plus at most
one replay) and at most two state GETs, with one GET after each non-confirmed POST. There is
no sleep, timer, raised timeout, independent GET retry, or teardown-wide retry. `finalize()`
latches one promise for its success, unresolved rejection, and concurrent callers; earlier
deletes and read-backs also run only once.

The state read does not echo `lease_generation`. The operation id is bound to the expected
lease generation at registration, drift is refused, and every replay carries that same
`lease_generation`. The Service rejects a generation mismatch, refuses an already-terminal
operation, and compares-and-sets on stored version, phase, and generation. Version equality is
only the read-time replay preflight; the Service CAS remains authoritative. A same-generation
eligible transition between the GET and POST can still be accepted at the newer version. No
wrong-generation commit or terminal rewrite is possible.

### Rule C: linked-work counts

`active_tasks` and `pending_outbox` must both be zero for replay eligibility. An exact
matching terminal state with nonzero counts still confirms and closes the declaration, with
the counts recorded as diagnostics in the outcome attachment. The Service does not gate
terminal acknowledgement on linked work, and a direct-200 response carries zero placeholder
counts while the state read exposes live counts. Vetoing only a terminal state read would make
the same committed state release or retain depending on which transport response arrived.

The pre-existing possibility that a Service-committed `passed`/`released` terminal still has
linked work is therefore unchanged by this protocol. Closing that risk requires a separate
Service terminal-eligibility decision.

## Attachments

The compile-time `reportAcknowledgement` seam is required on `DirectTeardownOptions`. The
production adapter in
[cleanup-acknowledgement-report.ts](../tests/support/cleanup-acknowledgement-report.ts) calls
Playwright `testInfo.attach`; the three production constructors pass
`createAcknowledgementReporter(testInfo)`, so `testInfo` stays opaque to `DirectTeardown`.
Both attachments use content type `application/json`.

### `cleanup-acknowledgement-request`

This record is attached once after the first non-confirmed POST, before the state GET or
replay. Its allowlist is exactly:

| Field | Value |
| --- | --- |
| `schema_version` | `1` |
| `record_type` | `anywear_e2e_cleanup_acknowledgement_request` |
| `operation_id` | Registered cleanup operation id |
| `lease_generation` | Expected operation lease generation, at least 1 |
| `recorded_state_version` | Validated owner-binding response's `state_version` |
| `acknowledgement_body` | Exact serialized seven-field body sent on every POST |
| `body_sha256` | 64 lowercase hex characters over the UTF-8 bytes of `acknowledgement_body` |

The body remains bounded by the Service schema: at most 256 resource references whose ids
are at most 128 characters, and a quarantine reason of at most 512 characters.

The record contains no authentication header, signature, secret, request id, expiry, email,
subject, raw response or error, stack, URL, or unrelated ledger identifier. Each actual
request still carries fresh machine authorization; authorization is never persisted.

### `cleanup-acknowledgement-outcome`

This best-effort record is attached for confirmed-by-state, committed-after-replay, and
unresolved outcomes. Its allowlist is exactly:

| Field | Value |
| --- | --- |
| `schema_version` | `1` |
| `record_type` | `anywear_e2e_cleanup_acknowledgement_outcome` |
| `operation_id` | Registered cleanup operation id |
| `lease_generation` | Expected operation lease generation |
| `outcome` | `confirmed_by_state`, `committed_after_replay`, or `unresolved` |
| `post_attempts` | Actual POST attempts, `1` or `2` |
| `state_reads` | Actual state reads, `1` or `2` |
| `failure_code` | Closed failure code on `unresolved`; `null` otherwise |
| `last_phase` | Last validated known operation phase, or `null` |
| `last_state_version` | Last validated state version, or `null` |
| `last_active_tasks` | Last validated linked active-task count, or `null` |
| `last_pending_outbox` | Last validated linked outbox count, or `null` |
| `business_cleanup` | `closed` on confirmation; `left_open` on unresolved |

The closed failure vocabulary is:

| Failure code | Meaning |
| --- | --- |
| `acknowledgement_refused` | A definite refusal, non-200 2xx/3xx, malformed/mismatched direct 200, or replay refusal left no matching terminal confirmation |
| `acknowledgement_state_unavailable` | The state read was non-200, malformed, unavailable, or threw |
| `acknowledgement_state_conflict` | A valid state read did not match the operation, eligibility, baseline version, null-result, or zero-count replay preconditions, and no exact terminal confirmation applied |
| `acknowledgement_retry_budget_exhausted` | Two POSTs and two state reads were exhausted while the operation stayed eligible |
| `acknowledgement_not_persisted` | The request record could not be attached, so replay was forbidden |

An outcome-attachment failure is caught: it never changes a confirmed result and never masks
the original unresolved error.

## Lease observability

An unresolved acknowledgement leaves the runner-local attempt declaration `open`, annotates
it with the closed failure code and cleanup operation id, and throws a sanitized
`CleanupAcknowledgementUnresolvedError` naming only those two values. The worker lease gate
appends the note to its existing retained reason, keeps the teardown result `partial`,
retains the identity before any Cognito call, and never releases the lease. The unchanged
account-budget manifest records that note in `retainedReason` beside its existing
`reconcileBy` bound.

The annotation follows Rule P: it is open-only. It never creates or closes a declaration,
never changes its state, email, teardown result, or reason, and is a no-op when the
declaration is absent, closed, or `none`.

The existing `reconcile` operation remains the separate resolver of the retained identity.
Its record reports only its own identity, action, and outcome; it carries no acknowledgement
failure code or cleanup operation id and is unchanged by this protocol. The cleanup operation
id links the Playwright report to the uploaded account-budget manifest. The account ledger's
`leaseGeneration` and `leaseId` are unrelated random identifiers and are not the join key.
See [Account reconcile runbook](account-reconcile.md).

## Report visibility and limits

The Playwright adapter uses inline attachment bodies, which Playwright 1.62 serializes as
base64 in the existing `test-results/beta-e2e-report.json` uploaded in
`beta-e2e-diagnostics-*`. No workflow, Playwright configuration, package, dependency, or
artifact-name change is needed.

The request record is awaited before a replay, but it is materialized when the report is
written; it is not a crash-durable write-ahead log. A hard worker crash still relies on the
existing retain, run-level fallback, and reconcile path. The outcome attachment is a
runner-visible diagnostic, not a write to the Service operation record.

The offline contract is covered by
[cleanup-operation.test.mjs](../scripts/cleanup-operation.test.mjs) and
[worker-cleanup.test.mjs](../scripts/worker-cleanup.test.mjs). Scenario cleanup contracts
inherit this shared note through [the scenario inventory](scenario-inventory.md).
