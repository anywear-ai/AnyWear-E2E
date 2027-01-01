# AnyWear E2E

System-level tests for a reviewed combination of `AnyWear-Client` and
`AnyWear-Service`. This repository owns only behavior that crosses deployable
boundaries; repository-local tests remain with the Client or Service.

## Test Boundary

- Browser behavior with mocked APIs belongs in `AnyWear-Client`.
- Route and database tests belong in `AnyWear-Service`; CDK and infrastructure contract tests belong in `AnyWear-Infra` after the controlled ownership cutover.
- Browser flows that use both the real Client and Service belong here.
- Real cloud smoke tests belong here and must be explicitly tagged.

## Prerequisites

- Node.js 24
- pnpm 11.18.0
- AWS credentials for the Beta test identity boundary
- Deployed Beta Client and Service endpoints with HTTPS

## Setup

Install dependencies from this repository:

```bash
pnpm install --frozen-lockfile
```

Configure the ignored `.env` from `.env.example` with `E2E_STAGE=beta`,
`E2E_EXTERNAL_SERVERS=true`, the deployed `E2E_CLIENT_URL` and `E2E_SERVICE_URL`,
and Beta's Cognito IDs. The deployment workflows load the identity IDs from
`/anywear/beta/cognito_user_pool_id` and `/anywear/beta/cognito_client_id` in SSM.
Do not commit `.env` or Playwright authentication state.

The deployed gate profile sets two workers, two active-account slots and **30** new
account leases per run for the `full` operation. The 22-test `@regression` selection
contains 20 account-leasing tests: seventeen declare `retries: 0` (12 `agent-chat`,
3 `vto`, 2 `wardrobe`) and consume one lease each, while the three default-retry
leasers (`account-deletion`, `auth-startup`, `worker-smoke`) can take initial + two
CI retries = three attempts each, at most nine leases. Worst-case demand is
17 + 9 = 26, leaving four leases of headroom under the cap of 30; the two
`rejection-contract` probes lease no worker account. Deleted attempts still count
against the per-run quota (failed run `52234519321` had 19 deleted attempts when
the twentieth leasing test hit the old cap of 19). `E2E_MAX_ACTIVE_ACCOUNTS` stays
2 = `E2E_WORKERS`: each attempt leases one worker account, and no scenario holds
two simultaneous active identities.
There is no quarantine budget: a teardown that cannot prove deletion
records the identity `retained` with a reason and a `reconcileBy` bound, and the `reconcile`
operation resolves it inside 24 hours (#217). Beta registration is gated by the exact
tester allowlist, so an attempt may only use a listed address: each Playwright parallel slot
leases one of the eight stable worker-pool addresses
(`e2e-beta-worker-0-chromium@anywear.local` … `e2e-beta-worker-7-chromium@anywear.local`) and
`E2E_WORKER_SLOT_OFFSET` selects the first slot when a slot allocation must avoid one in use.
The identity is created and confirmed through the protected Cognito admin path, its mirror
row is provisioned by the provision-only Beta test-support function (`invokeProvision` sends
the exact subject/email to the pinned immutable version ARN), it is deleted during worker
teardown, and its lease is released only after the subject is read back deleted. Ordinary
gate runs never mutate the allowlist and need no real tester mailbox. The retired
synthetic address family and `custom:e2e_bootstrap` marker are no longer written; a historical
captured identity in either worker family stays deletable.
The operations of the gate entry share a non-cancelling Beta account-pool
concurrency group. Each run uploads its account-budget manifest, and the `reconcile`
operation reads the previous seven days of those manifests plus the CloudTrail
`AdminCreateUser` history to clear a leftover without operator input. That
read-only CloudTrail lookup is hard-bounded to **1500 events over at most 30 pages
of 50** (30 derived as `ceil(1500 / 50)`). The measured seven-day window from
failed run `52238103056` had 1006 events across 21 pages, so the cap keeps 494
events (~49.1%) of headroom and still fails closed at the event or page bound.
Details and the full date-bin volume are in
[docs/account-reconcile.md](docs/account-reconcile.md).

Per-test cleanup is ordinary owner-authorized DELETE/readback in `DirectTeardown`, including
owner DELETE of every captured Agent conversation. The acknowledgement protocol and its
machine-auth surface are retired. A separate exact captured-subject Service-cleanup selector,
newly implemented as E2E-local scope in #566,
(`service-cleanup-selector.json`, version 1) records each captured `{runScope, sub, email}`
as `pending` or `cleared`; suite-end cleanup and `reconcile` send its exact pending subjects to
the existing bulk cleanup job and clear an entry only after a verified result.

## Commands

```bash
pnpm check             # explicit core contracts, lint, typecheck and safe discovery
pnpm test:core         # the registered offline identity/cleanup/deployment-evidence/artifact contracts
pnpm test:tool-regressions # the one retained offline operational-support test file
pnpm test:deferred-sqs  # two source-only SQS prototype test files; manual #58 review
pnpm audit             # fail on high/critical dependency advisories
pnpm test:smoke        # on-demand deployed Beta diagnostic, @smoke only
pnpm test:regression   # the release-gating deployed selection, @regression only
pnpm test:full-stack   # deployed Beta scenarios marked @full-stack
pnpm test              # the release-gating selection: identical to test:regression
pnpm report            # open the latest HTML report
```

Playwright verifies the configured deployed stage endpoints. Browser execution fails
closed unless the stage is Beta or Production, external servers are selected, and both URLs use
HTTPS. Test discovery and source checks do not connect to the deployed environment.

The explicit file lists in [package.json](package.json) are the suite registry. A new
test file needs an ownership/classification decision before it enters an executed
suite; a filename wildcard cannot select a routine or release gate. The
[scenario inventory](docs/scenario-inventory.md) is that classification for the
deployed scenarios: each one's policy class, intent, selecting invocation, evidence
level, cleanup contract and red-result meaning, plus the admission rule a new
scenario must satisfy.

| Command | Owner and trigger | Actual effects and evidence |
| --- | --- | --- |
| `check` / `test:core` | E2E maintainers; the automatic Check entry (`pull_request` and `merge_group`) and the gate preflight source preparation | Offline fixtures, temporary files/Git repositories, lint, typecheck and discovery; no credentials, cloud calls or deployed result |
| `test:tool-regressions` | E2E operational-tool maintainers; the automatic Check entry's `tool-regressions` job on every `pull_request` and `merge_group` event | The retained SSE replica-attribution contract: mocked AWS/fetch and temporary files; no AWS/App credentials or live diagnostic proof |
| `test:deferred-sqs` | Repository maintainer under [#58](https://github.com/git-malu/AnyWear/issues/58); manual future-protocol review only | Two offline ARM/ACK/FIRE prototype files; no live transport, trusted AWS identity or receipt proof, and no #54 acceptance claim |
| `test:smoke` | E2E maintainers; the `smoke` operation of the protected gate entry | Real login/dashboard/wardrobe navigation using a bounded worker identity and existing cleanup contract; diagnostic only |
| `test:regression` / `test` | E2E maintainers; the `full` operation's protected Beta gate suite step, or explicit local investigation | The release-gating business scenarios, including identity creation and cleanup and external VLM/provider work; only this operation carries the release gate |
| `test:full-stack` | E2E maintainers; explicit local investigation | Every cross-repository scenario; not a release-gating selection on its own |

The release gate, the smoke diagnostic and automatic leftover expiry are separated by the
signed `operation` field, not by a workflow boundary, a step or a job. One protected
dispatch surface, the gate entry in `beta-e2e.yml`, carries `full`, `smoke` and `reconcile`.
There is no qualification ledger any more (#358): `full`'s own run is the verdict, so the
release decision is that run's `conclusion`, its run name (operation, trigger, the expected
Service commit and, when the dispatch named one, the expected agent commit, and the
dispatching run URL of a workflow dispatch or the `@<actor>` a hand dispatch states) and its
`beta-e2e-diagnostics-*` artifact. A `smoke` or
`reconcile` run can therefore neither produce nor withhold the verdict the `full` run
carries, and a reconcile result is never substituted for gate evidence. The
[scenario inventory](docs/scenario-inventory.md) states which verdict each invocation
carries.

`reconcile` runs twice: as a job before every gate suite, so a run starts from a
reconciled environment, and as a daily dispatch of the same protected `workflow_dispatch`
entry by `AnyWear-Infra`'s scheduled entry (`schedule.yml`, `trigger=scheduled`). That entry
only dispatches — the execution guard requires `workflow_dispatch`, so a `schedule` event on
the gate entry would fail closed — and the dispatched run is what joins the
`beta-e2e-account-pool` concurrency group and holds the Beta credential. This repository
keeps no schedule entry of its own: the daily dispatch has one starter, in the writer
repository. Its runbook is [docs/account-reconcile.md](docs/account-reconcile.md).

The registered core files retain account-budget, Cognito cleanup, deployment-evidence,
cleanup operation, wardrobe cleanup, worker cleanup, account reconcile and
deployed-scenario
declaration contracts plus the live-tuple contracts: `deployment-evidence.test.mjs`
(the live identity, the supported-Client floor, the before/after stability check and the
frozen four asset names), `e2e-environment.test.mjs` (the worker identity capture, its
comparison and the product-or-environment verdict), `service-release.test.mjs` (the immutable
Service release identity, the four-asset gate, the five-asset transition and the
no-asset-read rule), and
`entry-census.test.mjs`, which asserts the two-entry face, the one manual dispatch surface,
the credential ordering, the absence of an approval job, the absence of a `record` job and of
the retired dispatch literals, and the single `ENABLE_BETA_MUTATION` name. `test:core` also
owns
`scripts/reconcile-accounts.test.mjs`, which asserts the reconcile diff, the captured address
grammar, the seven-day window and 24-hour bound, the closed `anywear_e2e_account_reconcile`
v1 record and the fail-closed paths offline, without credentials, cloud calls or deployed
reads. The live-tuple contracts protect the observed
deployed identity, the supported-Client floor and the immutable release binding; their
offline assertions remain required by `check` without claiming actual publication or a real
gate run.

The automatic `Check` entry's `tool-regressions` job runs the one retained operational-support
test file, its implementation and shared evidence/source contracts, and the lockfile.
`quality.yml` carried no path
filter, so that job now runs on every check rather than only on its former path set; the
cost is recorded in the PR body for #163. Both jobs have only `contents: read` and no
deployment environment or credential steps. SQS prototypes are excluded from both routine
core and tool checks and retain their [source-only handoff](scripts/beta-sqs-boundary-handoff.md).
The accepted [testing principles](https://github.com/anywear-ai/AnyWear-Meta/blob/main/operations/test/test-governance.md)
define the classification, cost, evidence, admission and retirement policy this
repository applies.

## Execution Policy

Pull requests do not run cross-repository browser E2E as a required check. The E2E
Check entry runs the explicitly registered core test files,
the credential-free tool regressions, lint, type checking, and Playwright test discovery. Client and Service workflows remain responsible for their
required unit, repository integration, contract, database, and browser integration tests.

The `smoke` operation of the protected gate entry is an on-demand deployed Beta
diagnostic and runs only the small `@smoke` subset. It reads the live deployed tuple,
exercises Beta's real identity boundary, re-observes the tuple before it reports, and
carries no gate verdict. It does not run a local database or mutate the deployment.
Only the `full` operation runs the release-gating suite.

The protected `pnpm test` suite step is reserved for the `full` operation of the gate
entry, and it runs the release-gating selection. Only a passing `full` run against the live
tuple it read before and after the suite gates the deployment that Production
may consume. The
[scenario inventory](docs/scenario-inventory.md) records which scenarios that step's
selection contains; a diagnostic result is not part of it and carries no release
verdict in either direction.

The run keeps its own Playwright JSON report as diagnostics, not as a verdict: the suite
step writes `test-results/beta-e2e-report.json` (the path the job environment declares as
`E2E_REPORT_PATH`) and the `beta-e2e-diagnostics-*` artifact retains it beside the live
identities, the worker-environment captures and the error contexts. Nothing derives a
pass/fail claim from those bytes — the run's `conclusion` is the verdict — and no other
repository downloads the artifact. The
[scenario inventory](docs/scenario-inventory.md) remains the classification contract for the
selection, and `tests/scenario-declarations.test.mjs` keeps the spec titles and the inventory
agreeing about every tag; that parser is now its only consumer.

Test classification is explicit: `@smoke` marks the small, stable critical path for the
on-demand Beta diagnostic; `@regression` marks the scenarios admitted to the
release-gating selection; `@full-stack` marks cross-repository scenarios. The
rejection-contract scenario carries only `@regression`, because it observes the deployed
Service without crossing the Client boundary. A tag selects; the
[scenario inventory](docs/scenario-inventory.md) states the class and the verdict.
Dev verification remains in the Client and Service unit and integration suites.

The non-skipped `worker-smoke.spec.ts` signs in with the existing leased
`workerAccount` fixture and opens Dashboard and Wardrobe. Provisioning, budget,
protected execution, retention and Service/Cognito cleanup controls remain shared with
the deployed selection. `auth.spec.ts` and its `E2E_PUBLIC_REGISTRATION_OPEN` switch are
retired: registration is gated by the Beta tester allowlist in the Cognito `PreSignUp`
trigger, so public self-registration is no longer a product surface for the scenario to
observe. The [scenario inventory](docs/scenario-inventory.md) records the retirement and its
replacement coverage.

The manual `Beta E2E gate` entry (`beta-e2e.yml`) is the single protected dispatch
surface, with the required operation menu `full` (release gate), `smoke` (diagnostic) and
`reconcile` (automatic leftover expiry). Its
dispatch also carries
`expected_service_commit` and `expected_client_commit` (`full` only), `expected_agent_commit`,
`expected_agent_image_digest` and `agent_url` (`full` only, given together and only beside
`expected_service_commit`), `trigger` (`manual`,
`deploy-smoke` for the deployment smoke hook, `deploy-gate` for the deploy chain's
gate, `release-gate` for a deliberate human re-gate, `scheduled` for the
daily reconcile dispatch from `AnyWear-Infra`'s scheduled entry) and
`dispatched_by` (the HTTPS URL of the run that dispatched the gate, empty for a hand dispatch,
whose run name states `@<actor>` instead, and accepted only from a run an app identity created),
and the credential-free
preflight validates that combination before any credential job — a value on `manual`, a
non-HTTPS value, or a value from a run a person created — like a retired trigger
spelling — is refused there by name. For an operator
dispatch
(`trigger=manual`, all three operations, or `trigger=release-gate`) the preflight also
performs the outbound writer admission (#344): it lists the nonterminal `AnyWear-Infra` writer
runs (`mutate.yml` and the scheduled entry) through a read-only `AnyWear-Infra` App token and
refuses only when a foreign run's gate job (`e2e-hold` or `e2e-gate` for `mutate.yml`; `hold`
or `e2e-gate` for the scheduled entry, the dual acceptance of #491 Step A until Gate C retires
the old names) is still nonterminal, failing open with a warning when a list cannot be read;
only a `release-gate` gate that `AnyWear-Infra`'s scheduled entry dispatched names its own
writer run in `dispatched_by` and is admitted by that one comparison, while a hand dispatch
carries no value and so can exempt no holding writer. The automated dispatches
(`deploy-gate`, `deploy-smoke`, `scheduled`) are started by the writer inside its held run
and skip the read, so they cannot be refused by a queued writer. Each run is named
`Beta E2E gate: <operation> · <trigger> · service=<expected_service_commit or -> agent=<expected_agent_commit or -> · by <dispatched_by or @actor>`
(exactly the shape `AnyWear-Meta` ADR-0027 §4 pins);
that name is the cross-repository read contract (`AnyWear-Infra` filters its run list by the
`Beta E2E gate: full` prefix and reads the run's URL back from its own dispatch). The `full` operation is the
production-readiness gate for an already-deployed Beta environment. It reads the live Client
`build-metadata.json`, the live Service `/health` and, when the dispatch named the agent
triple, `GET <agent_url>/chat/health`, compares them with the dispatch expectation, verifies
that the live Service commit resolves to an immutable Service release, runs the
release-gating deployed selection (including the
rejection-contract leg that proves the deployed Service refuses a Client below the reviewed
floor), and re-reads the identities it compared, requiring an identical tuple. A green `full` run
is the complete
release decision; there is no separate approval action or approval Environment, no sealed
record to verify, and the audit
trail is the `workflow_dispatch` event (actor and time) plus the run object and its
`beta-e2e-diagnostics-*` artifact. A failed, mismatched, or changed deployment, or a worker task
definition that changed during the suite, cannot make that run green. The suite runs and the
diagnostics artifact carry GitHub's artifact retention, subject to its configured
repository or organization ceiling; nothing outside this run depends on the artifact, so an
expired artifact loses reader convenience and no gate capability. Persistent
S3 evidence storage will be reconsidered only if long-term audit or rollback requirements arise.

## Runtime Reliability Evidence

### Tester Admission Verification (Historical)

The one-time deployed synthetic allowlist acceptance and recovery workflows were
retired after the feature's acceptance completed. Their historical evidence, including
the owner's real email-code and normal-login confirmation, is recorded in
[AnyWear issue #59](https://github.com/git-malu/AnyWear/issues/59). The ordinary
`full` and `smoke` operations of the gate entry do not mutate tester policy or claim to
verify a real tester mailbox. Future changes to admission behavior should define only the
focused tests needed for that change; the retired deployed harness is not a standing release gate.

The wardrobe scenario verifies repeated `Idempotency-Key` confirmation before and after
completion, recovery after a browser reload, consistent terminal state in two browser
pages, and a monotonic state version. It requires a successful `ready` state, so a
provider failure cannot pass merely because the processing indicator disappears.

Expanded Beta and Production reliability drills are deferred to
[AnyWear issue #58](https://github.com/git-malu/AnyWear/issues/58); they are not current
personal closed-Beta acceptance gates and have not been passed. The manual runtime-drill
and dedicated runtime-recovery workflows were retired under
[issue #79](https://github.com/git-malu/AnyWear/issues/79). Historical Actions runs and
artifacts remain available as evidence of their actual outcomes.

The retained manual runtime instrumentation ladder was retired under
[#213](https://github.com/git-malu/AnyWear/issues/213), together with the admission mode it
operated: `runtime-drill`, `runtime-window-controls`, `nonpaid-runtime-controls`,
`runtime-one-shot`, `runtime-no-start`, `runtime-identity-creation`, `beta-runtime-adapter`
and their exclusive support modules, fixtures and tests. Their admission-window half had no
subject once Beta registration became the only admission decision, and their fault-injection
half had no workflow caller since #79; the testing policy's retirement rule requires an
ongoing owner and trigger for retained tooling, and Git history plus the original run
artifacts preserve their provenance. The credential-free `sse-replica-attribution` contract
is the one retained operational-support regression. Any future expanded-release work must
first select the smallest required risk-based scope in issue #58; the historical
fault-injection design is not an instruction to rerun its full matrix or rebuild a separate
control platform.

The deployed Client must serve the exact reviewed build at an HTTPS URL, support its
browser routes, and expose `/build-metadata.json`. The Client-owned Beta workflow publishes
the static build to the Beta PlatformStack's CloudFront distribution. The gate reads that
endpoint from the workflow constants `E2E_CLIENT_URL` / `E2E_SERVICE_URL` in
`beta-e2e.yml` (beside `AWS_ACCOUNT_ID` / `AWS_REGION`), so an operator does **not**
set `BETA_CLIENT_URL` or edit the `beta` environment for a gate run; those
environment-scoped copies are unused by this workflow. If a distribution is recreated, the two
workflow constants move with it in one reviewed change.

## CI Model

The gate reads the live deployed tuple; the committed compatibility pin, its tools and
its two documents are **deleted** (#192), and no gate path reads a committed
deployment file: `beta-e2e.yml`, `pnpm check`, `test:core` and `test:list` were
already pin-free. The former measurement workload was the last executed reader of the pin,
and it was deleted with the sizing apparatus. The last expected-tuple readers were the manual
drill and recovery CLIs, retired under
[#213](https://github.com/git-malu/AnyWear/issues/213), so no tracked command reads a
deployed tuple and no new reader of a committed deployment file may be added.

The live tuple is:

- the Client at `E2E_CLIENT_URL`: `/build-metadata.json` with `schema_version: 3`,
  `component: 'AnyWear-Client'`, `source_commit`, `client_version` and `built_at`;
- the Service at `E2E_SERVICE_URL`: `/health` with `status: 'ok'`, `service_commit`,
  `image_digest` and `minimum_client_version`;
- the agent at `agent_url`: `/chat/health` with `agent_commit`, `agent_image_digest`,
  `chat_protocol: 'durable-checkpoint-v1'`, Agent `schema_version: 8` and the **existing**
  health field `minimum_client_version` = the Service global compiled floor **27** (not the
  Agent chat floor), when the dispatch named the agent triple. The Agent chat floor **28**
  is advertised only by `GET /chat/capabilities` (`min_client_version: 28`;
  `durable_checkpoint`, `checkpoint_memory`, `structured_proposals` and `task_activity`
  all v1 at `min_client_version: 28`) and
  enforced on stateful `/chat/**` requests. The chat surface is the #559
  checkpoint-memory one (ADR-0059: one conversation-scoped LangGraph thread owned by
  the official `agent_checkpoints` saver, the accepted manifest pointer and the slim
  R-b reply-attempt table). The current qualification tuple is Client compiled 29 /
  Agent chat floor 28 / Service global compiled floor 27. The delivered Service under
  qualification reports schema 35 / journal 42 ending at
  `0041_e2e_cleanup_protocol_removal`; E2E reads only `schema_version` from `/readyz`,
  and the journal, the catalog and the absent `service_actions` table /
  `service_action_id` columns are Service/Infra-owned evidence. There is no AG-UI, run,
  event-journal, thread-tree, graph-approval or Option S `durable-messages` fallback.

**Approved Beta waiver (Option A, #559).** The single existing `anywear_agent`
database-owner login and secret is shared by the Agent runtime task family and the
`agent-migrate` one-shot; no second runtime database role or secret exists. The two
task families and code paths remain distinct: runtime declares `ddl:false` /
`calls_setup:false`; the migrate one-shot declares `ddl:true` / `calls_setup:true`.
Runtime is **not** DML-only at the PostgreSQL grant layer. The contract validation
item "runtime role DML-only tests" is waived as an approved Beta limitation and is
not claimed as satisfied. The sealed `checkpointer` declaration
(`checkpointer-contract.json`, carried by `agent-schema.json`) records the exact
honest `schema_privileges` strings
`single_database_owner_login_runtime_code_dml_only` (runtime) and
`single_database_owner_login` (migrate); `scripts/checkpoint-memory-contract.mjs`
pins that exact object offline.

**What the deployed E2E qualification observes — and does not.** The deployed
candidate scenarios read the live tuple through `/build-metadata.json`,
`/chat/health`, `/chat/readyz`, `/chat/capabilities`, Service `/health` and
`/readyz` (E2E reads only `schema_version` from `/readyz`), and exercise the HTTP
admission/history/reply/card/deletion flows. They do not read the database, the
sealed Agent artifact bytes or internal checkpoint state: saver setup/readiness
(four tables, migration rows 0..5), forced summarization/compaction/truncation,
the official empty-baseline checkpoint, two-connection token/deadline/sweeper/crash
races, the delivered Service journal 42 ending at
`0041_e2e_cleanup_protocol_removal`, its catalog and the removed action surface
(absent `service_actions` table / `service_action_id` columns) and the rich v7→v8
import are Agent, Service and Infra qualification, not E2E evidence.
`scripts/checkpoint-memory-contract.mjs` and `scripts/checkpoint-chat-dto.test.mjs`
are offline contract pins for `pnpm test:core`, not proof that a deployed
implementation behaves that way.

**VTO outcome-projection amendment (Meta PR #424, contract §6.1/§9.1).** The public
history `action` DTO now carries the required typed `effect_id: UUID | null`: non-null
only for a submitted `vto.start` card (the accepted generation id), null for every
non-submitted VTO state, a legacy card and every wardrobe action. After a submitted
VTO card, the Client reads the existing owner-scoped `GET /vto/generations/{id}` on
mount/reload/focus/reconnect and projects the current Service outcome into the same
immutable card. While visible it polls about every 10s; the only terminal outcomes are
`Complete`/`Failed`; 404/deleted/foreign shows no-longer-available and stops; an
unknown status, timeout or 5xx stays `submitted` + temporary-unavailable and is retried
while visible; hidden/unmounted stops. The Agent action state stays `submitted`, no
outcome enters checkpoints or the manifest, no new assistant message or model run is
created, and there is no new Service route/DDL or Agent SSE. The Client Allow candidate
asserts the happy path on the deployed tuple: the submitted card reads the existing
owner-scoped GET (counted page GETs), paints the `Complete` result image inside the
same card and proves that `<img>` actually loaded (`complete && naturalWidth > 0`) with
`data-image-id` matching the Service read and final generation imageId. Its signed https
src must match the origin/pathname of any oracle-permitted display/original/url-fallback
rendition set for that same imageId (never comparing signature strings across independent
GETs): Service enqueues the display derivative asynchronously in the same transaction as
Complete, so the first Complete read may expose only original/url and a later GET may add
display with the same imageId/state_version; both painted outcomes are valid. A different
imageId, foreign origin, arbitrary pathname, unsupported thumb or unsigned URL is rejected.
It keeps Agent state `submitted` with `effect_id` equal to the generation id, publishes
no new message or checkpoint, and a reload/focus re-reads the outcome without another
Allow POST.
Failure/unavailable copy, the ~10s cadence, hidden-document stop, `state_version`
ordering, historical-branch projection, split accepted-retry (`/submitted` only; never
Allow again), genuinely unresolved same-key retry and wardrobe accepted-only
`Check Wardrobe` with no polling are covered by Client-owned component/browser tests;
the E2E offline contract tests pin the DTO `effect_id` rule and the poll-gate vocabulary
and add `matchVtoResultRendition`/`vtoOutcomeResultRenditionCandidates` coverage: an
original-only Complete first read followed by the same state_version read with display
accepts both as the same imageId, while mismatched data-image-id, foreign origin,
arbitrary pathname, unsupported thumb and unsigned/non-https/malformed URLs are rejected.
That deterministic delayed-derivative regression is pure Node helper coverage, not
deployed E2E evidence.

**`show_wardrobe_images` image_activity DTO.** The public history `MessageView.parts[]`
union also admits a structured `image_activity` part projected from a successful root
`show_wardrobe_images` tool result (the wardrobe-images manual-test fix; no Service,
DB or schema change). It appears after the existing `tool_call`/`tool_result` parts
and carries `images`: 1..4 descriptors exactly `{image_id, item_id, name}` — canonical
lowercase UUID ids, a non-empty `name` bounded to 200 characters, no URL/signed-URL/base64
field. The ephemeral SSE `event: tool` end frame for a successful
`show_wardrobe_images` may carry the same optional `images` descriptor array; other
tools, start frames and failed end frames omit it. The E2E candidate parser and
raw-history part-type allowlist accept and strictly validate this DTO;
`scripts/checkpoint-chat-dto.test.mjs` carries the pure-Node valid/invalid descriptor
and tool-event tests. No deployed chat scenario deterministically forces the live
model to call the read-only `show_wardrobe_images` tool, so no deployed E2E proof of
image_activity rendering is claimed: it is offline DTO/parser coverage only, and
Client-owned component/browser tests own the rendered image activity.

The same optional `event: tool` extension adds bounded facts only on a `task`
start frame: `subagent_type` (a valid lowercase identifier, ≤64 chars,
`/^[a-z][a-z0-9_-]*$/`), `title` (non-empty, at most 200 Unicode code points) and
`description` (a string of at most 200 Unicode code points, so 200 emoji is
legitimate), parsed by the Agent from root `task` call args.
Malformed values are omitted by the Agent, and other tools/phases omit both. The
history `TaskCardPart` also admits the Agent-public optional `subagent_type`, which
the E2E parser validates by the same identifier rule and preserves when present
(absent otherwise). The E2E tool-event parser/types and pure-Node tests accept and
validate these fields (reject wrong types, oversize values, non-identifier
`subagent_type`, or any event field on a non-task-start frame) and verify
uppercase UUID hex is rejected everywhere the DTO parsers require a canonical
lowercase UUID. This is offline DTO/parser coverage only: no candidate assertion or
deployed proof is added for these fields. Full accepted child-transcript restoration
is pending an Analysis/Meta amendment and is not claimed by this E2E change.

**Structured native proposals and O7 task activity (Meta #427/#428, contract §9.2–§12).**
The approved contract adds two positive capability gates, exactly
`structured_proposals: {version:1,min_client_version:28}` and
`task_activity: {version:1,min_client_version:28}`. The candidate tuple scenario now
asserts both; offline validators reject a missing or changed gate. A new Client
requires `structured_proposals` and refuses an old fence-producing Agent; an old
Client plus a new Agent stays compatible on the same DTO/stream because the server
suppresses proposal records. Old writers must be drained/excluded before native
admission, and an old writer must not be rolled back to after native turns. These
mixed-fleet and drain conditions are offline contract pins and Client/Agent tests,
not deployed E2E evidence.

The three exact root-only proposal tools (`anywear_propose_vto_outfit`,
`anywear_propose_vto_items`, `anywear_propose_wardrobe_add_item`) and their
acknowledgements never appear in public history, SSE or generic tool UI. The E2E
DTO/stream parser rejects exactly those reserved names in public `tool_call`,
`tool_result` and `tool` records; old or misspelled names remain ordinary tools.
Invalid or malformed proposals settle `complete` with zero cards, no error code and
no notice; `proposal_not_registered` is not used for ordinary invalid proposals.
`ActionPart` is unchanged apart from the optional #563 garment preview described
below, and a new-prose fence is not parsed into a card. Accepted
legacy machine-formatted text may be omitted by the Client with the fixed disclosure
`Legacy machine-formatted text was omitted. Saved action cards are authoritative.`
plus an incomplete notice where applicable; the E2E offline fixtures carry that
disclosure and the contract pins record the legacy-only display rule, not a live
observation. The candidate action-card scenarios still wait for an accepted manifest
`ActionPart` after a natural try-on sentence; they do not inspect the suppressed
proposal tool call/arguments or the invalid-proposal matrix, which belong to
Agent/Client tests. No deployed proof of the native proposal path is claimed.

**O7 compact task activity.** The optional additive `TaskCardPart.tool_activity`
accepted envelope is `{version:1, entries:[{activity_id,tool_name,state}],
truncated:boolean, incomplete?:boolean}`: `activity_id` is a stable canonical
lowercase UUID, `tool_name` is only `query_wardrobe` or `get_weather`, and accepted
`state` is terminal `done`/`failed` only. The strict parser rejects running in the
accepted DTO, duplicates, extra argument/result fields, more than 16 entries per
task, more than 64 per reply and an envelope over 8192 UTF-8 bytes; `incomplete` is
an optional boolean. The additive ephemeral SSE `task_activity` event carries
`{reply_id,task_id,activity_id,tool_name,state:'running'|'done'|'failed',order}` plus
optional bounded root `title`, `subagent_type` (≤64 lowercase identifier) and
`description` (≤200 code points); the parser accepts all three live states for the
two child tools and rejects unknown/extra fields and out-of-bound context. Pure-Node
tests pin these shapes and caps. There is no deterministic deployed path forcing the
read-only scout tools, so no candidate assertion or live proof is added; absent
`tool_activity` remains the valid summary-only fallback. Full child transcript
restoration remains out of scope and pending an Analysis/Meta amendment.

**A2 Stop semantics.** The approved companion semantics allow the cancelled snapshot
to preserve only the latest durably checkpointed visible partial; a displayed but
uncheckpointed tail (including an entire in-flight first response) may be lost on
Stop or reload. Stop adds no new public status, error or dedicated field; existing
`cancelled`/`stopped` remain. The E2E Stop scenario asserts the terminal cancelled
reply, terminal timestamp and stable accepted history, but deliberately asserts no
partial-text completeness. The pinned semantics are offline documentation/tests,
not deployed E2E evidence.

**#529 "Change selection" cancelled.** The chooser/selection-revision feature is
deleted. The public `MessageView.parts[]` union no longer contains
`selection_choice`: the E2E parser rejects that part type for both user and assistant
messages, its dedicated helper is removed and no Change selection candidate
assertion remains. The Agent capability set no longer advertises
`try_on_selection`; the exact capability member set drops it and a response that adds
it back is rejected as not exactly the capability set. Ordinary outfit/item selection
remains in the frozen direct Service request and structured proposal arguments
(`outfit_id` / `wearable_item_ids`), with its existing validation preserved. Offline
negative tests pin both removals; candidate-only, no deployed proof.

**Garment preview on try-on cards (Meta #432, Meta main `9a26e55357470085731c1835424a58cb1d80c295`, contract §6.2).**
The approved #563 amendment adds only optional
`preview?: { items: { item_id, name, image_id }[] }` to a new nonlegacy
`vto.start` ActionPart. The closed shape allows 1–5 items with exactly
`item_id`/`name`/`image_id`, canonical lowercase UUID item and image ids, distinct
`item_id` values (an `image_id` may repeat), a nonempty trusted name of at most 120
Unicode code points, and a whole serialized preview of at most 4,096 UTF-8 bytes.
Absence is accepted; old, invalid and legacy v7 cards and every `wardrobe.add_item`
card have no preview. The E2E read parser is tolerant and all-or-nothing: malformed,
over-bound, duplicate or unsupported preview drops only the whole preview and the
action remains valid/readable. Only the three allowlisted data fields are copied —
no URL, object key, base64/MIME/dimensions, owner/outfit/cost/outcome field or
selection/expansion state. Preview is proposal-time data only and immutable across
states, reloads and outcome reads; the Client resolves frozen `image_id`s through
the existing owner-scoped `POST /images/urls` with its current bearer, never an
extra Allow request or Service action call. No new manifest version, capability,
floor, Agent schema/migration, SSE, polling or Service route/DDL is added, and no
#529 chooser or `try_on_selection` is revived. Candidate assertions on existing
try-on-card scenarios now require the accepted new card's preview item ids to equal
the saved outfit response order and to remain identical through declined/unknown/
submitted/reload/outcome reads (candidate-only, unrun). Two new candidate deployed
scenarios in `tests/agent-chat.spec.ts` add actual Client DOM/UI qualification:
real outfit and garment-list proposals through the deployed model → accepted
`vto.start` → `Proposed garments` region; frozen order and captions; ordinal
accessible names/alt; real uploaded images loaded from owner-signed URLs; no raw
ids/URLs/object keys in visible text or accessibility attributes beyond the
permitted transient `src` (non-visible `data-*` hooks carry the accepted ids);
localStorage/sessionStorage/IndexedDB/CacheStorage scan for signed URLs; frozen
item ids/captions at 1024×768 (5 columns), 390×844 (3) and 320×568 (2); one- and
five-entry 4:5 frames without overflow; no chooser/clickable preview controls.
The real Allow path runs for both forms: originals remain expanded while real
`Pending`/`Processing`, during `Complete` before the real result bytes load, on
`Failed`/404/503, and on a broken result after a loaded Complete (route-controlled
outcome/result URL only; real Client/Agent/Service and real generation). A real
loaded Complete collapses by default; the disclosure target stays in the DOM
hidden with a stable `aria-controls`, tiles leave the accessibility tree,
Enter/keyboard expansion retains focus, same-result refresh keeps manual
expansion, a newer `state_version` resets to default collapsed, and reload/new
page/new BrowserContext login show originals while the outcome is re-read before
collapsing after actual load. `/images/urls` browser requests are counted for one
batch per expanded mount and zero hidden re-signing after default collapse; visible
text/attributes and persistent storage are scanned for preview/result signed URLs.
These candidates are unrun, candidate-only and do not claim deployed proof until
the worker dispatches the authorized full E2E. Client-owned mocked/synthetic-image
tests remain supplemental and are not deployed qualification. Old-writer drain/
replacement is required before preview-bearing cards are minted.

**Preview Allow request and generation-response schema.** The candidate
`clickPreviewAllow` helper returns the browser's actual POST request body and the
Service's parsed 202 response body separately. The saved-outfit request is exactly
`{outfit_id}` with no extra keys; the explicit garment-list request is exactly
`{wearable_item_ids}` in the accepted requested order. The 202 response is the
closed `VtoGenerateResponseSchema` `{generation_id, outfit_id}` with both canonical
lowercase UUIDs — it always carries the created/reused `outfit_id` and never the
request's `wearable_item_ids`. The saved-outfit path also checks response
`outfit_id === outfit.id`; the list path checks the returned id is an existing
owner Outfit whose member set matches the requested garments. `parseVtoGenerateResponse`
and its pure-Node tests pin exact response keys/UUIDs. Candidate run 52231086719
failed because an earlier assertion read the request-only `wearable_item_ids` from
this response; that E2E assertion defect is fixed here, with preview/lifecycle
assertions and all route-gate protections unchanged.

**Candidate preview-route gate lifecycle.** The held result-image and outcome-GET
route gates in `tests/support/route-gates.ts` track every handler invocation.
`dispose()` releases the gate, awaits all current handler invocations (including
the single `route.continue()` of each held request) to settle, and only then calls
`page.unroute()`; it is idempotent and its `finally` cleanup releases held routes
on assertion failure. The route-controlled failure test's synthetic outcome
route and the one-shot new-version route use the same tracked installer. This
ordering matters for Playwright 1.62, whose `page.unroute()` auto-continues an
in-flight route while the removed handler is current; unroute before handler
settlement causes a second continue (`Route is already handled!`), the harness
failure seen in candidate run 52227558227. The deterministic fake-route regression
in `scripts/route-gate-lifecycle.test.mjs` checks one continue per route for
single and simultaneous held GETs, idle-before-unroute and idempotent dispose; it
runs in `pnpm test:core`. This is E2E harness-only coverage: product assertions
are unchanged and no Client/Service change is claimed.

#358 removed the third member: the repository's own full-resource platform hash snapshot
(the platform hash snapshot, #228) existed to seal a run's result into an immutable ledger. The
platform's stability across the suite is now carried by the identity reads the run made — two,
or three when the dispatch named the agent triple — and by the retained writer/starter mutex,
so no committed stage-parameter list or observation region list is read on the live path.

The two endpoints are workflow constants in `beta-e2e.yml` (the same values as the
`beta` environment's `BETA_CLIENT_URL`/`BETA_SERVICE_URL`). They are constants because the
environment-free `preflight` must read the live tuple before any credential job, and a job
without `environment: beta` cannot resolve environment-scoped variables. If a distribution is
ever recreated, the constants move with it in one reviewed change.

The only committed input on the live path is
[`minimum-supported-client.json`](minimum-supported-client.json): `{ "version": 27 }`. It
states the reviewed Service global compiled floor — the Client commit it used to name was
read by the deleted oldest-Client leg. The current qualification tuple is Client compiled
29 / Agent chat floor 28 / Service global compiled floor 27, with the unchanged #559
`durable-checkpoint-v1` protocol and `durable_checkpoint`, `checkpoint_memory`,
`structured_proposals` and `task_activity` all v1 at `min_client_version` 28. The
file's `version` must equal the live Service's `minimum_client_version`, and a
disagreement is refused — never resolved by picking the oldest version — with a message
that says to sync the file. Every direct Service request in the deployed suite presents
that Service floor (27) in the `X-AnyWear-Client-Version` header; direct Agent requests
present the chat floor 28 resolved from the capability. The
`tests/rejection-contract.spec.ts` scenarios prove the Service global compiled floor 27,
unchanged since #559, and the Agent `/chat/health` declaration (protocol, schema 8,
existing `minimum_client_version` 27) while preserving the bearer-only
`GET /chat/deletions` exemption; the first `tests/agent-chat.spec.ts` scenario reads the
Agent chat floor 28 from `/chat/capabilities`, proves the Agent's stateful chat floor
with a valid owner bearer, and checks the retired AG-UI/run/tree Agent route paths answer
404 at the deployed edge. The delivered Service has no action surface because #559
removed it and #566 did not restore it; its `/chat/actions/**` route removal is
Service/Infra-owned evidence: the shared edge sends `/chat/*` to the Agent, so E2E does
not claim a Service-direct route-removal probe.

`AnyWear-Service`'s deploy chain verifies its own sealed artifact before deploying it; E2E
independently verifies that the live Service commit resolves to an immutable
`service-artifacts-<service sha>` GitHub release whose tag resolves to that same commit and
whose four expected assets — `pre-sign-up.zip`, `post-confirmation.zip`, `runtime-policy.json`
and `service-schema.json` — are each uploaded with a non-empty size and a published
`sha256` digest (`scripts/service-release.mjs`). The gate reads the release and the tag ref
through the GitHub API and downloads no release asset, so the image digest stays in the live
`/health` identity and is no longer compared with a release field. No AWS credential is
requested before that read succeeds. A pre-change five-asset release, which also carries the
retired `service-artifacts.json` manifest, stays gateable during the 5→4 transition: the
gate requires the four names it consumes and ignores the extra asset, and it never reads or
parses the manifest.

## Gate verdict

There is no qualification ledger. #358 deleted the v4 record, its producer and verifier, the
`record` job and the two artifacts a release consumer used to download. What remains is the
`full` run itself:

| Question the old record answered | Where the answer lives now |
| --- | --- |
| What was expected, and from which source? | the run name's third segment (`service=<sha> agent=<sha>`, each `-` when the dispatch supplied none) and the dispatch event |
| Which Client, Service, agent and E2E revisions ran? | the `preflight` step summary and the identity reads; the agent revision is named when the dispatch named the triple; the E2E revision is the run's `head_sha` |
| Which immutable Service release was verified? | the `preflight` step summary's release line, read by `scripts/service-release.mjs` |
| Did the deployment change during the suite? | `Confirm deployed identities remained stable` fails the run; the worker-environment verdict attributes a red suite |
| Which tests ran, and how? | `beta-e2e-diagnostics-*` carries `test-results/beta-e2e-report.json` with the raw results and the error contexts |
| Was the run green? | the run's `conclusion` — the only verdict |

`full` gates the tuple from its own reads, with no cross-run comparison: it collects the live
Client and Service identities — and the agent identity when the dispatch named the triple —
before the suite, runs the release-gating selection, and reads the same observation again
after the suite, refusing any difference. The reads must be identical. The consumer-side drift gate that compared the deploy-smoke observation of the same
release with this run's observation was removed (#259), because decision D2(c) of
[#226](https://github.com/git-malu/AnyWear/issues/226) dropped the precondition it enforced;
`smoke` keeps its own revision evidence for the operator.

The release decision is that green `full` run: there is no `record` job, no approval job, no
approval Environment and no `Approved`/`Rejected` state. The `workflow_dispatch` event (actor
and time) and the `full` run object are the audit trail. A failed run produces nothing to
release, and nothing outside this repository keeps a copy of its verdict.

## Private retrieval and observation

Private retrieval uses separate GitHub App readers. The immutable Service release identity is
read with a token scoped to `AnyWear-Service` (Contents/Actions read): the gate reads the
release and its tag ref only and downloads no release asset. `scripts/github-read.mjs` owns the
`gh` seam and the per-repository token scoping that renames the one allowed reader to
`GH_TOKEN` and removes every other reader token. The E2E deployment-record download chain
(`trusted-deployment-inputs.mjs`), the cross-repository Infra observer checkout
(`infra-source.mjs`), the recovery owner-artifact reader and the cleanup diagnostic reader
(`account-recovery-inputs.mjs`, `beta-cleanup-diagnostic.mjs`) are deleted.

AWS credentials are assumed after the live-tuple gate. The dedicated
`beta-e2e-qualification-role` (the name is frozen by #358) still reads what the surviving
operations need: named SSM parameters (the Cognito user pool and client ids, the tester
allowlist), the Cognito admin plane for account provisioning and deletion, the wardrobe
bucket's `s3:GetObject`, the `api`/`worker` log groups, the auto-tagging DLQ receive/visibility
pair, CloudTrail `LookupEvents` for account attribution, and `cloudformation
describe-stacks` for `AnyWearRuntimeStack-beta`'s cleanup capability version output
(`scripts/cleanup-capability.mjs`) plus `AnyWearPlatformStack-beta`'s
`E2eTestControlVersionArn` output (`scripts/test-control-capability.mjs`). It also receives
the `lambda:InvokeFunction` grant on that one published function version. #358 removed the
full-resource platform hash snapshot, so
the seven discovery families that existed only for it — list/describe of stacks, templates,
Lambdas, queues and CloudFront distributions — have no reader here any more. The matching IAM
narrowing is `AnyWear-Infra`'s source change and takes effect at the next authorized
`deploy-platform`, not with this repository's merge, so the live role stays wider than that
source until that deployment runs.

## Ordinary E2E execution

The former offline cross-repository builder gate was retired with the `selection`
contract. The Service deploy chain verifies its own sealed artifact before it
deploys, and the gate independently verifies that the live Service commit resolves to
an immutable `service-artifacts-<sha>` release whose tag resolves to that commit and whose
four expected assets carry published digests (`scripts/service-release.mjs`), without
executing the retired Service parser, reading a manifest or downloading a release asset.

Verify that Infra/Client/legacy writers have ceased before allocating an E2E
gate window. Repository-local concurrency
does not serialize those other repositories. Keep `ENABLE_BETA_MUTATION` unset or
`false` during preparation. For an authorized protected Beta dispatch, set or verify:

| Variable | Required value |
| --- | --- |
| `ENABLE_BETA_MUTATION` | `true` only after role/access/cutover gates pass; the single stage switch shared by the system |
| `E2E_CLEANUP_SERVICE_SOURCE_SHA` | Full reviewed deployed Service source SHA, derived by each job from its own deployment evidence and never configured |
| `E2E_CLEANUP_SERVICE_IMAGE_DIGEST` | Reviewed deployed Service image digest, derived by each job from its own deployment evidence and never configured |
| `E2E_WORKER_SLOT_OFFSET` | Allocated first slot, integer 0 through 7; the selected workers must fit within slots 0 through 7 |
| `AWS_ACCOUNT_ID`, `AWS_REGION` | `650880818323`, `ap-east-1` |

The cleanup capability version is not configured here. `scripts/cleanup-capability.mjs resolve`
reads the version ARN `AnyWearRuntimeStack-beta` publishes as a stack output at run time, pins it
for the job and appends the value and the output it came from to the run's step summary; the
`full`, `smoke` and `reconcile` entries all take the value from that one read, and each re-checks
it against the deployment before the first account or deletion and again before every new cleanup
execution. The former `BETA_CLEANUP_STATE_MACHINE_VERSION_ARN` repository variable is retired.

The provision-only function version is likewise not configured. `scripts/test-control-capability.mjs resolve`
reads `AnyWearPlatformStack-beta`'s fixed `E2eTestControlVersionArn` output once per `full` or
`smoke` job, pins it as `E2E_TEST_CONTROL_VERSION_ARN`, and refuses an absent, malformed or
`$LATEST` value; the suite step re-reads the output and refuses drift before the first
identity is provisioned. `reconcile` provisions no identity and reads no such pin.

The cleanup Service source and image are not configuration. `preflight` reads the deployed
Service `/health` (`service_commit` and `image_digest`) and proves that the commit names exactly
one published, immutable `service-artifacts-<sha>` release whose tag resolves to that commit and
whose four assets carry published `sha256:` digests (`scripts/cleanup-source.mjs verify`); a
`reconcile` dispatch, which is outside the live-identity gate, runs that proof on its own. The
`preflight` job publishes the proved pair as `reviewed_service_commit` and
`reviewed_service_image_digest` for `full` and `smoke` only, and each of those jobs derives
`E2E_CLEANUP_SERVICE_SOURCE_SHA` and `E2E_CLEANUP_SERVICE_IMAGE_DIGEST` from its own deployment
evidence and compares the two pairs before the first account or deletion
(`scripts/cleanup-source.mjs gate`). A scheduled `reconcile` pins no pair, so a deployment replaced
while it runs does not refuse the reconciliation; an in-suite `reconcile` inherits the
gate run's pin and compares. Every refusal is one sentence carrying `unset`, `malformed`,
`absent` or `drift`, both values, the operation, and the grammar that applied —
`^[0-9a-f]{40}$` for the commit and `^sha256:[0-9a-f]{64}$` for the digest. The former
`E2E_CLEANUP_SERVICE_SHA` repository variable is retired: no workflow, script or test reads it, and
`pnpm check` refuses its reintroduction.

The protected Beta environment, exact repository/owner IDs, main workflow dispatch,
the single gate entry and the explicitly stated `operation` establish source
identity. `execution-guard.mjs --source-only` checks that identity before credentials,
including that the operation is one of `full`, `smoke` or `reconcile` and that
the workflow ref is the entry the operation map names. After
assuming the dedicated `beta-e2e-qualification-role`, each operation job captures fresh
STS account/principal values and checks the exact account, role and region. Those
values are supplied by the workflow, not dispatch inputs. The default guard requires
that captured principal before observations, suite and mutation boundaries, including
Cognito deletion after a fixed cleanup operation wait. Missing or mismatched identity
retains the cleanup manifest, and the `reconcile` operation resolves it inside its bound.
`full` has a 90-minute job bound; `smoke` has a 60-minute bound;
`reconcile` has a 15-minute bound and stops starting work after 720 seconds so the record
is still written. All three share
the `beta-e2e-account-pool` concurrency group with cancellation disabled. Verify
all local/Actions/CFN/ECS/nested Service jobs have ceased before handing the
environment to another writer; timeout alone never releases it.

The Infra-owned versioned Step Functions cleanup capability invokes Service's fixed
application-data task. The ordinary gate cleanup and the `reconcile` operation
submit the same strict normal-mode envelope and enter the same resume/verify/
retry rule. The Service cleanup deletes the captured users' objects under
`wearable-items/<sub>/`, `base-photos/<sub>/` and `outfit-generations/<sub>/`, plus the
`task-attempts/vto/<vto_id>/` staging objects of their captured generations, reads absence
back by listing, and only then
deletes their PostgreSQL rows; it reports `objects` and `objectsMissing` in its committed result; `reconcile` requires both counters before it
deletes an identity, so a Service release that cannot prove the object phase leaves the
identity retained. A retained record whose captured subject and worker-family address (a stable
pool row, or a historical run-scoped address of that run) are intact is
resolved by the same reviewed cleanup — capability tuple, Service commit proof, absence
readback and ledger `deleted` with the original reason preserved — while a record whose
ownership is unproven is reported and never deleted. The
reconcile path is in [docs/account-reconcile.md](docs/account-reconcile.md). The account artifact preserves the capability execution,
source/image binding and exact cleanup request before any Cognito deletion, including
when later cleanup fails. Legacy `service-cleanup-run.json` records remain accepted as
historical operation input; new runs use `service-cleanup-operation.json`. E2E does not
check out a mutable cleanup helper or pass the Lifecycle/Cleanup task roles. Service's
surviving operator must select the dedicated `CleanupTaskRoleArn` with no fallback to
the old Lifecycle role. Its legacy image still needs narrowly reviewed data-cleanup
permissions for the two Beta DLQs, while tester-allowlist controls remain outside that role.
None of these operations deploy CDK, change the tester allowlist, or revive the retired
runtime drill.

Operation evidence uses schema 4 and records initiation, observed terminal state,
a separate `proof_status`, and the `proof_origin` that produced a verified proof. Step
Functions success alone does not permit identity deletion: E2E first rechecks the exact
execution input/version, both stopped ECS tasks, their immutable definitions,
image/source, fixed command and log paths, and the unique
`ANYWEAR_BETA_CLEANUP_RESULT=` Service completion marker. When a stopped task has aged
out of ECS's one-hour retention, the same proof is read once from that cleanup task's own
completion marker in its execution-output stream; when that marker has expired as well, a
previously verified operation record for the exact execution, uploaded with an earlier
run's artifact, stands in its place with its envelope, request, execution, instance, task
identities and committed counters all re-proved. A cleanup with none of those surviving
refuses at `task_proof` and the identity stays retained. The marker's envelope hash binds
the actual ECS command bytes, while its request hash binds the original captured worker
JSON. Requests exceeding ECS's 8192-byte serialized override bound are rejected before
starting an execution.

DLQ counters may include messages that the fixed Service implementation proves
belong to deleted terminal tasks. E2E validates nonnegative counters and refuses an
unassigned diagnostic `known_message`; those counters alone do not establish
per-message ownership. Source/image-bound Service validation and live unrelated
data/message preservation evidence provide that acceptance boundary.

The automatic reconcile and the ordinary gate cleanup
share one rule. For the
exact captured run scope, the entry point resolves one deterministic execution name,
`beta-cleanup-<runScope>-<requestHash16>`; an absent generation 0 is started under the
current version and normal envelope. It resumes that execution while it is `RUNNING`,
verifies the committed result when it has `SUCCEEDED`, and only when it is terminal
non-success performs the bounded predecessor check: the execution `describe` that
established the terminal state, then one inventory pass over the three bounded cleanup
task families (`beta-anywear-cleanup`, `beta-anywear-cleanup-verify` and
`beta-anywear-cleanup-acceptance`) asking ECS only for `RUNNING`-desired tasks. The
inventory never reads `lastStatus`: any returned task refuses the next start, and an
inventory that cannot complete refuses as well. A task still draining with a `STOPPED`
desired status is therefore outside this single-inventory check. Otherwise the dispatch
starts `beta-cleanup-<runScope>-<requestHash16>-retry1` once, or resumes or verifies that
name when it already exists.

The one 90-day migration reconcile carries an explicit migration allowance that no other
dispatch has (#217). Only when both ordinary generations already exist and are terminal
non-success, and one bounded predecessor check shows the cleanup families stopped, it starts
`beta-cleanup-<runScope>-<requestHash16>-migration1` once. The migration name is derived from
the same envelope, so the captured `runScope`, the request hash and the cleanup operation
identity are preserved rather than re-scoped. That name is resumed when it is `RUNNING` and
verified when it is `SUCCEEDED`; when it is itself terminal non-success the dispatch refuses
and starts nothing else, so a scope never reaches a fourth execution. The allowance never
manufactures its own precondition: a migration dispatch that finds the retry absent refuses
instead of starting it, while generation 0 keeps its ordinary behavior so a scope with no
execution is still cleaned. The ordinary reconcile, `full`, `smoke` and the gate
teardown leave the allowance unset and keep the two-name rule above.

The original-owner-evidence read and its validators are removed with the manual `recover`
operation (#217). Nothing sets `E2E_CLEANUP_ORIGINAL_EVIDENCE_PATH` any more, so the dispatch
reads only its own current captured request, and the cleanup regression proves a supplied path
is ignored. The current run scope, the ordinary teardown and `reconcile` are the only producers.

A captured run scope therefore carries at most two ordinary executions: the base deterministic
name and one `-retry1` (plus the migration-only `-migration1` name described above, which only
the 90-day migration reconcile may start). A retry newly started by this rule uses the current
version and normal envelope. An existing retry that binds the current pair is resumed when it
is `RUNNING` and verified when it is `SUCCEEDED`, under that envelope and version. A recorded
retry that is already terminal non-success refuses the same way: it records
`refusal_phase`/`refusal_category`, starts no third execution and
deletes no identity. An execution that binds neither — for example a retry started
under an intermediate reviewed tuple — is refused fail-closed: the
dispatch records `refusal_phase`/`refusal_category`, starts no third execution and deletes
no identity. The retry is the only retry: there is no attempt number, attempt input,
predecessor artifact or execution-history hash, and no second cessation sample.

Every dispatch always emits `operation_mode: 'normal'` and no `recovery_attempt`; the
envelope keeps the optional attempt field only because the Service validates it.
`validateCommitted` still compares both echoed fields, so a Service that echoes an
attempt is refused. Partial Cognito reconciliation never shrinks the canonical cleanup
request. Shared account-pool
concurrency does not establish a cross-repository writer allocation; that remains an
operational preflight gate.

The `full` and `smoke` operations accept `worker_slot_offset` (default `0`) for
allocating the run's two worker slots; for example `2` selects slots 2 and 3 without
reusing slots 0 and 1. The admission pre-flight uses the same offset: it requires every
pool address this run can lease, and only those, to be on the tester allowlist before the
first account exists. `reconcile` uses no slot: it resolves the exact captured
emails/subjects a retained manifest records. An offset does
not establish cessation of other jobs or authorize use of occupied slots: verify
outstanding executions, tasks and manifests are reconciled before reuse.

## Environment change during a suite

A gate run can span a deployment rotation, and the run now says so instead of
reporting the platform's recovery as a product failure. The workflow records the
identity of the worker(s) serving Beta immediately before and immediately after the
suite - the worker service's task ARN set and the task definition those tasks run - and
compares them. `scripts/e2e-environment.mjs` reads that identity from the
workflow, which holds the scoped AWS credentials; the Playwright spec reads no AWS and
decides no environment change, so the module owns the verdict
shape and the comparison rules while the spec keeps recording what it observed.

- `.e2e-inputs/beta-environment-before.json` and
  `.e2e-inputs/beta-environment-after.json` are the two captures; the
  after-capture runs even when the suite failed.
- `test-results/beta-environment-verdict.json` is the verdict: `environment-changed`,
  `unchanged`, or `unavailable` when an input is missing or malformed, with
  `product_failure_asserted` and the exact worker task ARNs that appeared and
  disappeared.

A verdict of `environment-changed` **replaces the product-failure report**: the run
states that the platform was redeployed under the suite and that no product failure is
asserted. It does not turn the run green. When the suite failed, the job still ends
non-success. The converse is equally strict: a
case that fails while the worker identity is unchanged is still a product failure, and a
check that could not be established is reported as `unavailable` so the failure keeps
standing instead of being explained away. An `incomplete` suite - one that was cancelled
or ended by the job timeout and so neither passed nor produced a product failure -
asserts no product failure either, because none was established; its red run comes from
the cancelled step. The verdict is a conservative label rather than per-case causation -
the captures bracket the suite and cannot say when a rotation happened relative to the
interrupted case - so a genuine product failure that coincides with a worker replacement
is reported as an environment change and must be re-adjudicated by a re-run.

The verdict is attribution evidence, not a gate of its own (#358). Its former blocking
half refused a verdict for a passing suite measured across two worker task
definitions; with no record there is no consumer for that refusal. The window it covered is
now closed by two retained controls: the writer/starter mutex keeps a deployment holding the
tuple while its gate runs, and `Confirm deployed identities remained stable` fails the run
when the Client or Service identity moved. A rotation of worker task ARNs on one unchanged
definition is still recorded and never blocks, and the reason line says which of the two
happened: an added-only change reads as a scale-out, not as workers being replaced. Run
[38879938899](https://github.com/git-malu/AnyWear-E2E/actions/runs/38879938899) is that
rotation - its suite passed, the verdict recorded 2 worker task(s) appeared and none removed
with the task definition unchanged. A redeployment that replaces the deployed tuple is
caught separately by `Confirm deployed identities remained stable`.

The capture is unconditional for every gate run, because a deployment change
invalidates the run's own evidence of any kind.
