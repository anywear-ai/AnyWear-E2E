# Scenario inventory

This inventory is the per-scenario classification the [testing principles and execution
policy](https://github.com/anywear-ai/AnyWear-Meta/blob/main/operations/test/test-governance.md)
requires in place of tags alone. It records, for every tracked deployed scenario, the
governance class that policy defines, the claim it asserts, the invocation that selects
it, the cleanup contract that disposes of what it creates, and the verdict a red result
carries.

The policy owns the classes, the tag vocabulary, the scenario admission rule and the
evidence levels. This document owns which class each scenario here is, and what its
result means. Where the two could disagree, the policy governs and this document is
wrong.

## Shared cleanup selector note

Every scenario whose cleanup contract uses `DirectTeardown` shares the ordinary per-test
teardown: construction binds the attempt's local cleanup declaration, each created resource
is captured by its exact reference (including every Agent conversation under
`agent_conversation`), and `finalize` deletes the captured references through the ordinary
owner-authorized product DELETE routes, reads absence back, and closes the declaration with
the honest `passed`/`failed`/`partial` outcome. A `404` delete plus an absent read-back is
`already_absent`, never a deletion; a `200`/`204` plus absence is `removed`; a still-readable
reference is `present` and an unreadable proof is `unverified`. Only `present` and
`unverified` withhold `passed`. A teardown that is not `passed` retains the account and
fails its own gate; `reconcile` later resolves it. There is no acknowledgement protocol, no
cleanup-operation record and no machine-auth call.

The attempt-keyed `WeakMap` in `tests/support/attempt-cleanup-registry.ts` is normal
fixture wiring: it holds no retryable server state and provides no crash or cross-process
recovery. The separate exact captured-subject Service-cleanup selector, added as new
E2E-local scope in #566, is documented in [account-reconcile.md](account-reconcile.md).
The cleanup contract rows below inherit this
shared note.

## Deployed invocations

Each invocation below carries its own trigger and its own verdict. The verdicts are
separated deliberately: a diagnostic result is data about one operation, and it
can neither satisfy nor fail the release gate.

| invocation | Selects | Trigger | Verdict |
| --- | --- | --- | --- |
| `test:smoke` | `@smoke` | The `smoke` operation of the protected gate entry | Diagnostic observation of a narrow deployed path; it does not gate a release |
| `test:regression` | `@regression` | The `full` operation of the protected gate entry, as the only release-gating selection | The release gate: a red result fails the run, and a green result is the run's own verdict |
| `test:full-stack` | `@full-stack`, which every cross-repository scenario carries | Explicit operator selection | Broad deployed cross-boundary observation; not a release-gating selection on its own |
| `test` | `@regression` | Local investigation, and the `full` operation's gate suite step | Identical to `test:regression`: the release gate |
| `test:core` | The explicitly listed offline `scripts/*.test.mjs` contract files and `tests/scenario-declarations.test.mjs` | The automatic Check entry (`pull_request` and `merge_group`) and the gate preflight source preparation | Source contract result; no deployed claim |
| `test:tool-regressions` | The explicitly listed offline retained-tool files | The automatic Check entry's `tool-regressions` job on every `pull_request` and `merge_group` event | Tool source result; no deployed claim |
| `test:deferred-sqs` | The explicitly listed prospective SQS protocol files | Manual deferred-owner review | Prototype contract only |

The separation is carried by the signed `operation` field, not by a workflow boundary, a step
or a job. One protected dispatch surface, the gate entry in `beta-e2e.yml`,
carries `full`, `smoke` and `reconcile`. There is no qualification ledger any more (#358):
the verdict is the `full` run's own `conclusion`, so a `smoke` or
`reconcile` run can neither produce nor withhold it, and no artifact is attached for a
release consumer to read. The two properties separation keeps are: only `full` runs the
release-gating suite, and `execution-guard.mjs` maps each operation to that one entry, so a
run cannot be dispatched into an operation it did not state.

The pre-suite and daily `reconcile` operation's read-only CloudTrail `AdminCreateUser`
lookup is hard-bounded to **1500 events over at most 30 pages of 50**, with the page
bound derived from the event cap. Failed full run `52238103056` measured 1006 events
across 21 pages in the seven-day window, leaving 494 events (~49.1%) of headroom.
Exceeding the event cap or receiving `NextToken` after the last allowed page fails
closed before tests; the same event cap validates the recorded
`sources.cloudtrail_events` count. This bounds reconciliation only: no deployed
scenario coverage or assertion is changed.

Since [#180](https://github.com/git-malu/AnyWear/issues/180) the dispatch surface also names
the trigger and the expectation it was dispatched for: `trigger=deploy-smoke` only runs
`smoke`, `trigger=deploy-gate` only runs `full` and requires `expected_service_commit`,
`expected_agent_commit`, `expected_agent_image_digest`, `agent_url`, `worker_slot_offset=0`
and the dispatching run URL, `trigger=release-gate` only runs `full`
and requires `expected_service_commit` while it may name no agent, in which case its run name
renders `agent=-`, and `trigger=manual` covers re-runs and diagnostics.
Since [#226](https://github.com/git-malu/AnyWear/issues/226) the deploy chain's `full` uses
`deploy-gate`. `release-gate` has two producers: a person dispatching the gate directly, which
carries no `dispatched_by`, and `AnyWear-Infra`'s scheduled entry (`schedule.yml`), whose
gate job (`hold` before #491's rename to `e2e-gate`) dispatches it from inside the writer's held
run with that run's URL. A `deploy-gate` run is named `Beta E2E gate: full · deploy-gate · service=<expected_service_commit> agent=<expected_agent_commit> · by <dispatched run URL>`.
`full` compares the expected Service commit, and the expected agent commit when the dispatch
named the agent triple, with the live `/health` and `GET <agent_url>/chat/health` values,
re-reads the same identities after the suite, and verifies the immutable Service release
identity (the release tag, the commit it
resolves to and the four released assets with their published digests). The green `full` run
is the release decision, with the dispatch event (actor and time) and the run object as the
audit trail. No gate path reads a committed compatibility file; the
gate path reads `minimum-supported-client.json` as the reviewed Client floor.
`test:list` and `playwright test --list` discover tests without executing them. Discovery
reads configuration only, makes no cloud call and asserts no verdict.

`tests/scenario-declarations.test.mjs` is the offline check that keeps this document and
the spec files agreeing, and it is named on the `test:core` list so the registry states its
membership explicitly rather than by discovery.

Scenario membership is positive: a scenario is in an invocation because it carries that
invocation's tag. A scenario that loses its tag therefore leaves the release-gating
selection, which is why `tests/scenario-declarations.test.mjs` fails the offline check if
a spec stops declaring its invocation, or if this document and `package.json` stop
agreeing about the invocations that exist.

## Scenarios

### `tests/vto.spec.ts`

This file declares three scenarios: the end-to-end single-garment try-on classified in the
table below, and the two composition-path scenarios classified in the two `####` sub-sections
that follow it. All three carry the same tags, are selected by the same invocation and declare
the same cleanup contract; they differ in what they assert about the room and the outfit the
compose step produces.

| Field | Value |
| --- | --- |
| Declared title | `Virtual try-on @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | One single-garment virtual try-on completes end to end against the deployed Client and Service: the garment reaches terminal `ready`, it is staged from the Fitting Room's `Wardrobe` area into `To try on` and ticked there, survives a removal and re-add, the base photo is accepted, the generation is accepted with exactly one credit debit, reaches terminal `Complete` with a monotonic state version, returns retrievable image bytes, renders in the Client, and takes no second debit |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Deployed Client UI and Service HTTP API together, with the Service's real auto-tagging and VTO provider calls in the path |
| Actual operation | Leases a synthetic Cognito identity, creates a wardrobe item through the real Client upload flow, opens `/fitting-room` on the Fitting Rooms landing (`GET /fitting-rooms` creates the default room, so the scenario creates no room), chooses the room in the room switcher and presses `Start try-on` to enter the room-name detail, uploads one base photo through the room's own selector, stages the garment from the `Wardrobe` area with `Add <name> to try on`, ticks it in `To try on` with `Select <name>`, removes it with `Remove <name> from try on` and adds it back, then submits one VTO generation with that garment, polls it to terminal `Complete`, retrieves the generated image, and asserts the Client's rendered result |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It is the only end-to-end coverage of the VTO path; the sizing workload that also exercised it is retired by this issue's separate deletion PR |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and paid provider cost: one leased identity, one uploaded garment object, one uploaded base photo, one auto-tagging task and one VTO generation per attempt. Not separately metered |
| Side effects | Application rows, two uploaded S3 objects, provider spend, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass |
| Disposition | Retain |
| Cleanup contract | `DirectTeardown` against the attempt's own `run_scope`/`test_scope`: bind the attempt's local cleanup declaration before the first business side effect, capture the created `wardrobe_item`, `base_photo`, `outfit` and `outfit_generation` as they are created, then call `finalize` with the attempt's own authorization — the only terminal entry point. `finalize` deletes the captured refs in schema order, reads every one of them back (one routed `GET` per reference with a read route, and at most one authenticated `GET /vto/base-photos` covering the captured base photos), and records the honest outcome in the attempt's local declaration, so the record is computed from the per-reference dispositions `removed | already_absent | absent_unattributed | present | unverified` and only `present`/`unverified` withhold `passed`. Absence decides; a delete `404` is recorded as `already_absent`, never as a deletion. The same `finalize` closes the declaration with a `passed` declaration when nothing was captured, and with a `failed`, retained one when the attempt holds no bearer token. Independently of the product assertion, a teardown that is not `passed` retains the scope and fails a separate gate. The worker-lease fixture then deletes the Cognito identity and releases the lease |
| Verification rationale | The product assertion stands alone; teardown is reported beside it and never rewrites it. The terminal wait is a bound on the platform's 900 s VTO recovery floor, not a measurement of observed provider latency, so the scenario does not report the platform's own recovery as a product failure. `retries: 0` is configured, because each attempt spends real provider budget and a failed attempt must not be repeated automatically. The two-area flow is asserted as two different actions: staging a piece through `Add <name> to try on` must not tick it, the staged row's `Select <name>` is what ticks it (`Deselect <name>` with `aria-pressed="true"` afterwards and `1 / 5` in the counter), and `Remove <name> from try on` must leave the wardrobe's own list intact so the same piece can be staged again. The terminal `Complete`, the image bytes, the single debit and the Client render can only be proven by a deployed run |
| Red result means | A release-gating product failure in the try-on path, or an environment/provider condition. A `Failed` generation fails immediately instead of waiting out the recovery floor |

#### Generate path — one outfit per item set

| Field | Value |
| --- | --- |
| Declared title | `Fitting Room generate path composes one outfit per item set @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | Composing one item set twice on the render path keeps one outfit for that set: both `POST /vto/generations` answers are `202`, they carry the same `outfit_id` and different `generation_id`s, `GET /outfits` never shows a second outfit for the set, the second attempt appends exactly one `outfit_generations` row to that outfit, and exactly two credits are spent in total |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Deployed Client UI and Service HTTP API together, with the Service's real auto-tagging call and its real VTO provider calls in the path |
| Actual operation | Leases a synthetic Cognito identity, creates one wardrobe item through the real Client upload flow and waits for terminal `ready`, opens `/fitting-room` on the Fitting Rooms landing, chooses the default room in the room switcher and presses `Start try-on` to enter the room-name detail, uploads one base photo through the room's own selector, stages the garment from `Wardrobe` and ticks it in `To try on`, then submits the render path twice for that same ticked set and polls both generations to terminal `Complete` |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It is the only deployed coverage of the composition invariant that one item set has one outfit, and it is admitted here because the attempt is issued by the deployed Client's own compose step — the Client decides between the outfit it already knows and a member list of its own — while the outfit, its row count and the credit balance are read back from the Service, so neither end can be replaced by a mock |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and paid provider cost: one leased identity, one uploaded garment object, one uploaded base photo, one auto-tagging task and two VTO generations per attempt. Not separately metered |
| Side effects | Application rows, two uploaded objects, two generated result objects, provider spend, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass |
| Disposition | Retain |
| Cleanup contract | The same `DirectTeardown` contract the file's other scenarios declare, against this attempt's own `run_scope`/`test_scope`: bind the attempt's local cleanup declaration before the first business side effect, capture the created `wardrobe_item`, `base_photo`, `outfit` and both `outfit_generation` rows as they are created, then call `finalize` with the attempt's own authorization — the only terminal entry point, which deletes in schema order, reads every reference back and records the honest outcome in the attempt's local declaration. A teardown that is not `passed` retains the scope and fails a separate gate, and the worker-lease fixture then deletes the Cognito identity and releases the lease |
| Verification rationale | The product assertion stands alone; teardown is reported beside it and never rewrites it. Both terminal waits reuse the file's recovery-floor bound, so neither wait can report the platform's own recovery as a product failure. The second submit is taken after the Client's primary action is enabled again, which is how the page stops polling the first generation. `generationCount` is read from the `GET /outfits` read model the Wardrobe cards render from, so the scenario states the outfit's own row count without asking for an endpoint the Client never calls. `retries: 0` is configured, because each attempt spends two generations' worth of real provider budget |
| Red result means | A release-gating product failure in the composition path: a second outfit for one item set, a replayed `generation_id`, a second attempt that adds no row or more than one, or a credit total that is not two. An environment or provider condition is the other reading, and a `Failed` generation fails immediately instead of waiting out the recovery floor |

#### Save path — an outfit without a look

| Field | Value |
| --- | --- |
| Declared title | `Fitting Room save path stores an outfit without a look @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | Turning the compose step's switch off saves the ticked set without rendering it: `POST /outfits` carries only `wearable_item_ids`, answers `201` with the outfit read model whose `latestGeneration` and `look` are both `null` and whose `generationCount` is `0`, a second save answers `200` with the same `id`, no outfit, `outfit_generations` row or credit moves between the two saves, the Wardrobe card paints the bundled placeholder with `No look yet` instead of the image-unavailable state and offers no look-generation action, and opening Edit Outfit from the card's `Edit <name>` opener exposes the applicable enabled `Generate look` action without starting a generation |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Deployed Client UI and Service HTTP API together, with the Service's real auto-tagging call in the path and no VTO call at all |
| Actual operation | Leases a synthetic Cognito identity, creates one wardrobe item through the real Client upload flow and waits for terminal `ready`, opens `/fitting-room` on the Fitting Rooms landing, chooses the default room in the room switcher and presses `Start try-on` to enter the room-name detail, stages the garment from `Wardrobe` and ticks it in `To try on`, switches `Try it on now (1 credit)` off, saves twice, then opens the Wardrobe tab, reads the card and its placeholder, opens Edit Outfit through the card's `Edit <name>` opener, asserts the dialog's enabled `Generate look` action, and reads the card's and dialog's own requests |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It is the only deployed coverage of the path that composes an outfit at no cost, and it is admitted here because the request body and the card are the deployed Client's own output — the switch decides what the primary action is — while the outfit read model, its row count and the credit balance are read back from the Service, so neither end can be replaced by a mock |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and paid provider cost bounded to the tagging call: one leased identity, one uploaded garment object and one auto-tagging task per attempt. The save path itself spends no credit, enqueues no generation and writes no image |
| Side effects | Application rows, one uploaded object, provider spend for the tagging task, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass |
| Disposition | Retain |
| Cleanup contract | The same `DirectTeardown` contract the file's other scenarios declare, against this attempt's own `run_scope`/`test_scope`: bind the attempt's local cleanup declaration before the first business side effect, capture the created `wardrobe_item` and `outfit` as they are created, then call `finalize` with the attempt's own authorization — the only terminal entry point, which deletes in schema order (the outfit before the item that its members reference), reads both references back and records the honest outcome in the attempt's local declaration. A teardown that is not `passed` retains the scope and fails a separate gate, and the worker-lease fixture then deletes the Cognito identity and releases the lease |
| Verification rationale | The product assertion stands alone; teardown is reported beside it and never rewrites it. The request body is read from the request the Client actually sent, so a render field would fail the scenario rather than be inferred absent from the response. The never-generated state is distinguished from image-unavailable by its own criterion (`latestGeneration == null && look == null` against `look.generationId` set with `look.url == null`), the card and Edit Outfit are read from the `GET /outfits` list, and the scenario asserts that rendering the card and opening the dialog issue no single-outfit read, no generated-look object request and no generation `POST`, that the card's only interactive control is its `Edit <name>` opener with no look-generation action, and that the dialog's `Generate look` action is enabled. Switching the option is asserted not to change the ticks. `retries: 0` is configured, because the attempt still spends a paid auto-tagging call and a failed attempt must not be repeated automatically |
| Red result means | A release-gating product failure in the save path: a request that carries a render field, a second outfit for one item set, a credit or generation count that moves, a card that reports a never-rendered outfit as broken, a card that offers a look-generation action, an Edit Outfit dialog without an enabled `Generate look` action, a generation `POST` from opening the card or dialog, or an image request for a look that does not exist. An environment or provider condition is the other reading |

### `tests/wardrobe.spec.ts`

| Field | Value |
| --- | --- |
| Declared title | `Wardrobe Management @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | A wardrobe item survives the real auto-tagging pipeline: the upload is confirmed idempotently before and after the terminal state, tagging reaches `ready` with a monotonic state version across a reload and a second browser page, the item can be edited, and deletion removes it without disturbing items that pre-date the run. The batch scenario adds two photos in one action through the Add Item dialog and requires both items to appear in the wardrobe list and both to reach terminal `ready` on the page that is already open, with no reload |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Deployed Client UI and Service HTTP API together, with the Service's real provider call in the path |
| Actual operation | Leases a synthetic Cognito identity, signs in through the real Client, presigned-uploads one fixture for the idempotency scenario or two fixtures in a single add action for the batch scenario to S3, creates and mutates wardrobe items, and invokes the external VLM |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current; retired only with a caller and lifecycle decision per the policy's retention rules |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and paid provider cost: one identity, and either one uploaded object and one tagging task (the idempotency scenario) or two uploaded objects and two tagging tasks (the batch scenario) per attempt. Not separately metered |
| Side effects | Application rows, one or two S3 objects, provider spend, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass |
| Disposition | Retain |
| Cleanup contract | `DirectTeardown` against the attempt's own `run_scope`/`test_scope`: bind the attempt's local cleanup declaration before the first business side effect, capture every created `wardrobe_item` as it is confirmed, then call `finalize` with the attempt's own authorization — the only terminal entry point. `finalize` deletes the captured items in schema order through their ordinary owner DELETE routes, reads each one back with a routed `GET`, and closes the attempt's local cleanup declaration with the honest teardown outcome; it computes the record from the per-reference dispositions `removed | already_absent | absent_unattributed | present | unverified`, of which only `present`/`unverified` withhold `passed`; a delete `404` with an absent read-back is `already_absent`, never a deletion. The scenarios issue no read-back of their own: the proof precedes the local declaration inside the one call, which also closes the empty-capture and no-token cases. The worker-lease fixture records a passed attempt `deleted`, records a failed or partial attempt `retained` with its reason in the manifest, and fails a separate teardown gate. It then deletes the Cognito identity and releases the lease |
| Verification rationale | The product assertion stands alone; teardown is reported beside it and never rewrites it. A red result means a product defect or a provider failure — the scenarios require a terminal `ready`, so a provider failure cannot pass by the processing indicator disappearing. The batch scenario fails unless both rows leave processing on the open page, asserts the list gained exactly the two confirmed items, and counts document loads so a reload cannot stand in for the live delivery. `retries: 0` is configured, because a failed provider attempt must not be repeated automatically and the reconcile operation owns non-terminal resources |
| Red result means | A release-gating product failure. It is not a measurement: no measurement failure can produce it, and it cannot be excused as one |

### `tests/auth-startup.spec.ts`

| Field | Value |
| --- | --- |
| Declared title | `Session startup @smoke @regression @full-stack` |
| Policy class | Deployed smoke, and Full deployed system E2E in the release selection |
| Tags | `@smoke @regression @full-stack` |
| Intent | The real session starts, is restored across documents, and is destroyed on logout: every authenticated step observes a successful `/users/me` with a bearer header, no transient sign-in heading or login form, and no unexpected navigation to `/login`; an unauthenticated reload and a protected navigation issue no profile request; the persisted Amplify session is cleared before the next document |
| Current caller | `test:smoke` in the `smoke` operation, and the release-gating selection in `full` |
| Assertion boundary | Deployed Client UI and navigation behaviour together with the Service profile endpoint and the real identity provider's session storage |
| Actual operation | Leases a synthetic Cognito identity, signs in through the real Client, navigates, reloads, opens a second page in the same context, signs out, and reads browser storage |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current |
| Command | `pnpm test:smoke` for the diagnostic, and `pnpm test:regression` for the gate |
| Default trigger | The `smoke` operation's dispatch, and the `full` operation |
| Cost | External write and paid provider cost bounded by one leased identity and no business resource; no provider spend |
| Side effects | A Cognito identity for the duration of the attempt; in-page observation bindings |
| Evidence level | Deployed smoke for the diagnostic run; release gate as part of the complete selection |
| Disposition | Retain |
| Cleanup contract | Declares `declareNoBusinessCleanup` with `teardownResult: 'passed'`, because the attempt creates no business resource. The worker-lease fixture then deletes the captured Cognito identity, reads back its absence, and releases the lease; the declaration replaces the business-cleanup operation, never the identity cleanup. An undeclared attempt is treated as `partial` and retained rather than released |
| Verification rationale | The scenario is the stable critical path the smoke invocation requires, and it is the only `@smoke` scenario that exercises session destruction as well as startup. Its retry budget is the workflow default rather than `0`, so a run that only passes on a retry is a flake to investigate, not evidence that its assertion needed the retry |
| Red result means | A product failure in session startup, restore or logout — or an environment or credential condition. A red smoke run withholds diagnostic confidence but asserts no release verdict by itself; the same red inside the release-gating selection fails the run |

### `tests/worker-smoke.spec.ts`

| Field | Value |
| --- | --- |
| Declared title | `Worker account smoke @smoke @regression @full-stack` |
| Policy class | Deployed smoke, and Full deployed system E2E in the release selection |
| Tags | `@smoke @regression @full-stack` |
| Intent | The first profile read of the attempt's own synthetic identity binds that identity, and the signed-in account reaches the dashboard and the wardrobe |
| Current caller | `test:smoke` in the `smoke` operation, and the release-gating selection in `full` |
| Assertion boundary | Deployed Client UI against the Service profile endpoint and the real identity boundary |
| Actual operation | Leases a synthetic Cognito identity, signs in through the real Client, observes the first `GET /users/me`, and navigates to two routes. No upload and no provider call |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It exists to observe the profile binding that issue #129 could only read from CloudWatch |
| Command | `pnpm test:smoke` for the diagnostic, and `pnpm test:regression` for the gate |
| Default trigger | The `smoke` operation's dispatch, and the `full` operation |
| Cost | External write bounded by one leased identity; no provider spend |
| Side effects | A Cognito identity for the duration of the attempt; a retained trace on failure, by an explicit file-scoped `test.use`, because the failed attempt is the evidence |
| Evidence level | Deployed smoke for the diagnostic run; release gate as part of the complete selection |
| Disposition | Retain |
| Cleanup contract | Declares `declareNoBusinessCleanup` with `teardownResult: 'passed'`. The worker-lease fixture deletes the captured Cognito identity, reads back its absence, and releases the lease. Ownership is per attempt: the address is bound to the run scope and slot and is never re-bound |
| Verification rationale | The binding assertion is the reason the scenario exists and it cannot be established at a lower boundary: the defect it guards against appeared only against the deployed identity boundary. The profile status is attached as evidence for a red run |
| Red result means | A product failure in the identity/profile binding contract, or an environment condition. As smoke it withholds diagnostic confidence; inside the release selection it fails the gate |

### `tests/rejection-contract.spec.ts`

| Field | Value |
| --- | --- |
| Declared title | `Client version rejection contract @regression` |
| Policy class | Full deployed system E2E |
| Tags | `@regression` |
| Intent | After the #559 checkpoint-memory cutover the Service global compiled floor is 27 and the Agent chat floor is 28. The deployed Service refuses a Client below 27 (old Client 26), a headerless request and a malformed header with HTTP 400 `CLIENT_VERSION_UNSUPPORTED` carrying the floor and the parsed header value, admits a Client at 27 to the bearer middleware, and keeps `/health` reachable below the floor stating the same floor. Agent `/chat/health` is a public read at any version reporting `chat_protocol: 'durable-checkpoint-v1'`, `schema_version: 8` and the existing health field `minimum_client_version` = the Service global compiled floor 27 — NOT the Agent chat floor. The Agent chat floor 28 is advertised only by the authenticated `GET /chat/capabilities` gate (`min_client_version: 28`, `durable_checkpoint`, `checkpoint_memory`, `structured_proposals` and `task_activity` all v1 at 28) and is proved with a valid owner bearer in `tests/agent-chat.spec.ts`. The preserved bearer-only exemption `GET /chat/deletions` has no version floor and answers exactly 401 without a token at below-floor, pre-chat-floor, headerless and at-floor versions. Service `/chat/actions/**` removal is Service/Infra-owned evidence and is not probed here (the shared edge sends `/chat/*` to the Agent) |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Deployed Service and Agent HTTP contract only: no Client UI, no identity and no provider call. It proves the Service pre-auth version gate, the public Agent chat health declaration and the bearer-only deletion-receipt exemption; it does not prove an authenticated handler |
| Actual operation | Reads `E2E_SERVICE_URL`, reads the live floor from the Service's own `/health` and asserts it is 27 and equals `minimum-supported-client.json`, then issues unauthenticated Service requests below the floor (26), headerless and malformed; at the floor 27 it expects 401; `/health` below the floor still answers 200 with floor 27. The second test reads Service `/health` floor 27, probes Agent `/chat/health` headerless and at 26/28 for 200 with `durable-checkpoint-v1`, schema 8 and the existing health field `minimum_client_version` = Service floor 27, and probes `GET /chat/deletions` at 26, 27, headerless and 28 for exactly 401 (never `CLIENT_VERSION_UNSUPPORTED`) |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current, raised by #559 from the Option S floor 26 to Service 27 / Agent 28; it replaces the deleted oldest-Client leg (#256). `/chat/health` keeps its existing Service floor 27 field; the Agent chat floor 28 comes from `/chat/capabilities`. Service `/chat/actions/**` removal is Service/Infra-owned evidence and is not probed here |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | No identity, no uploaded object and no provider spend; a bounded set of read-only unauthenticated HTTP probes per attempt |
| Side effects | None: read-only probes against the deployed Service and Agent |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass |
| Disposition | Retain |
| Cleanup contract | None to perform: the bare Playwright `request` fixture creates no Cognito identity, no Service row and no cloud resource, so the scenario registers no teardown and deletes nothing |
| Verification rationale | The floor is Service middleware behaviour and can only be proven against the deployed tuple. The live floor is read in the test body, and a value other than 27 fails by name; the refusal body is read from both the Service `details` envelope and the Agent's flat shape. `playwright test --list` loads the spec with no E2E environment, so no environment variable is read at module scope. The Agent stateful-route floor refusal uses a valid owner bearer because the Agent authenticates before its handlers (an anonymous probe answers 401 and proves nothing about the version gate); it lives in the first `agent-chat.spec.ts` scenario together with the removed-service-route assertion |
| Red result means | A release-gating product failure in the Service or Agent Client-version gate: it admits a Client below 27 on the Service business path, refuses one at 27, gate-refuses the preserved bearer-only `GET /chat/deletions` receipt read, omits `chat_protocol`/`schema_version`/floor 27 from `/chat/health` (or wrongly reports the chat floor 28 there), or states a Service floor the committed 27 manifest does not match. A live floor that cannot derive a below-floor request is a fail-closed precondition refusal of the deployed configuration, not a product result |

### `tests/account-deletion.spec.ts`

| Field | Value |
| --- | --- |
| Declared title | `Self-service account deletion @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | The signed-in person removes their own account through the Settings hub: the official Sidebar's `Account settings` entry opens `/settings`, the `Account information` entry opens `/settings/account`, the destructive `Delete account` dialog keeps its confirm control disabled until `DELETE` is typed exactly, the confirmation answers `204`, the Client lands on `/login`, and the deleted session's bearer token no longer authorizes `GET /users/me`, which answers `404` |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Deployed Client UI and Service HTTP API together, with the real identity provider's signed-in session in the path: the token that issues the deletion is the token the scenario reads back afterwards |
| Actual operation | Leases the attempt's worker-pool address through the account-budget ledger and provisions its confirmed Cognito identity, signs in through the real Client, opens the hub from the official Sidebar's `Account settings` entry and the account page from its `Account information` entry, opens the delete dialog, types `DELETE`, confirms, reads the `DELETE /users/me` answer, observes `/login`, then re-issues the old session's `GET /users/me` with the committed `X-AnyWear-Client-Version` header and asserts `404`. It uploads no object and calls no provider |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It is the only deployed coverage of the self-service removal path ([#27](https://github.com/anywear-ai/AnyWear/issues/27)); the Service's own transaction, error branches and table enumeration remain covered by its integration suite |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and one destructive account operation per attempt, bounded by one leased identity: no uploaded object and no provider spend. The account the attempt removes is its own leased account |
| Side effects | The attempt leases one worker-pool address whose confirmed Cognito identity and Service `users` row exist for the duration of the attempt and are deleted with the account. It uploads no object, so the account owns no image row; the delete commits no `user_delete` object-deletion manifest and drains nothing. No browser storage state, trace, report or credential is committed |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass |
| Disposition | Retain |
| Cleanup contract | Declares `declareNoBusinessCleanup` with `teardownResult: 'passed'`, because the attempt creates no business resource and the deletion removes its own account. The worker-lease fixture then takes the captured email and subject through the reviewed captured-identity path, which returns without deleting when `AdminGetUser` answers `UserNotFoundException` — here the success case, because the Service already deleted the identity — reads the absent identity back, and releases the pool address only after that proof. An already-deleted account is disposed of by the same teardown every other deployed scenario uses, and the Service's cleanup operation counts a missing user as `missingUsers`; no second cleanup path exists |
| Verification rationale | The removal path crosses both deployable boundaries and the identity boundary, so no Client component test can establish it: the dialog's arming rule, the Client's local session end, the Service's `204`, and the now-spent token are one deployed chain. The `Account settings` name is asserted because the primary navigation already links `/settings` as `Settings` and a name-only `Settings` locator would be ambiguous. The read-back presents the committed Client floor, so the deleted session is refused for the missing profile row rather than a version gate. `retries` stays at the workflow default: the attempt spends no provider budget, and the teardown releases the address after the identity absence, so a retry starts from a fresh lease generation |
| Red result means | A release-gating product failure in the removal path: a missing Sidebar account entry or hub entry, a confirm control that arms before `DELETE` is typed exactly, a delete that does not answer `204`, a Client that stays signed in instead of landing on `/login`, or a deleted session whose `GET /users/me` still answers `200`. An identity-boundary or environment condition is the other reading |

### `tests/agent-chat.spec.ts`

This file declares twelve **candidate** deployed scenarios for the #559 checkpoint-memory
chat surface ([ADR-0059](https://github.com/anywear-ai/AnyWear-Meta/blob/main/architecture/ADR/0059-deep-agents-durable-checkpointer-memory.md),
[Deep Agents Checkpointer Memory Contract](https://github.com/anywear-ai/AnyWear-Meta/blob/main/architecture/backend/fr-design/domain-and-workflow/stylist-chat-checkpoint-memory-contract.md),
Agent HTTP contract v1, and the approved VTO outcome-projection amendment at Meta PR #424 `61dd9fc`/contract §6.1/§9.1). They replace the five retired clean-room Option S scenarios
(`durable-messages-v1`, schema 7, `service_actions`). Each is tagged `@regression
@full-stack`; the Development stage runs only the offline contract tests and never
gates or executes these deployed scenarios. They are admitted for the later authorized
exact-tuple qualification and have **not** been run against a deployed tuple.

**Approved Beta waiver (Option A, #559).** The single existing `anywear_agent`
database-owner login and secret is shared by the Agent runtime task family and the
`agent-migrate` one-shot; no second runtime database role or secret exists. The two
task families and code paths remain distinct: runtime declares `ddl:false` /
`calls_setup:false`; the migrate one-shot declares `ddl:true` / `calls_setup:true`.
Runtime is **not** DML-only at the PostgreSQL grant layer. The contract validation
item "runtime role DML-only tests" is waived as an approved Beta limitation and is
not claimed as satisfied. The Agent's sealed `checkpointer` declaration
(`checkpointer-contract.json`, carried by `agent-schema.json`) records the honest
schema_privileges strings `single_database_owner_login_runtime_code_dml_only`
(runtime) and `single_database_owner_login` (migrate); the offline
`scripts/checkpoint-memory-contract.mjs` pins that exact declaration and refuses an
alternate runtime login or a "runtime DML-only" grant wording.

**Scope of deployed E2E evidence.** The deployed candidate scenarios read the live
tuple through `/build-metadata.json`, `/chat/health`, `/chat/readyz`,
`/chat/capabilities`, Service `/health` and `/readyz` (E2E reads only
`schema_version` from `/readyz`), and exercise the HTTP
admission/history/reply/card/deletion flows. They do not read the database, the
sealed Agent artifact bytes or internal
checkpoint state. Saver setup/readiness (four tables, migration rows 0..5, exact
types/nullability), forced summarization/compaction/truncation, the official
empty-baseline checkpoint, two-connection token/deadline/sweeper/crash races,
newest-orphan ordering, the delivered Service journal 42 ending at
`0041_e2e_cleanup_protocol_removal`, its catalog and the removed action surface
(absent `service_actions` table / `service_action_id` columns) and the rich
multi-branch v7→v8 import are Agent, Service and Infra qualification, not E2E
evidence. The pure-Node validators in `scripts/checkpoint-memory-contract.mjs` and
`scripts/checkpoint-chat-dto.test.mjs` are offline contract pins for `pnpm
test:core` (only the capability and `/chat/health` parsers are wired into a
deployed candidate scenario); passing them never proves a deployed implementation.

**Current qualification tuple.** The current qualification tuple is Client compiled
**29** / Agent chat floor **28** / Service global compiled floor **27**. `GET
/chat/capabilities` must return the exact JSON with
`chat_protocol: 'durable-checkpoint-v1'`, `min_client_version: 28`,
`durable_checkpoint`, `checkpoint_memory`, `structured_proposals` and `task_activity`
all `{version: 1, min_client_version: 28}` and none of the retired
`durable_messages` or `native_thread_tree` members. `/chat/health` reports the same
protocol, Agent schema **8** and the existing health field `minimum_client_version` =
Service global compiled floor **27** (NOT the chat floor); the Agent chat floor **28** is
read only from the `/chat/capabilities` gate. Every stateful Agent `/chat/**`
request presents the resolved floor in `X-AnyWear-Client-Version`; every direct Service
request presents the committed `minimum-supported-client.json` floor **27** (it is the
Service floor, not the compiled Client version). The delivered Service under
qualification reports schema **35** / journal **42** ending at
`0041_e2e_cleanup_protocol_removal`; E2E reads only `schema_version` (**35**) from
`/readyz`, and the journal, catalog and removed action surface (absent
`service_actions` table / `service_action_id` columns) are Service/Infra-owned
evidence.

Visible history is one accepted conversation returned by `GET
/chat/threads/{conversation_id}/history?cursor=&limit=`: `conversation_id`,
`view_checkpoint_id`, `default_head_id`, `messages: MessageView[]` and `next_cursor`.
`MessageView` carries `message_id`, `parent_id`, `role`, `status`, the closed `parts`
union (text, image, task_card, action, tool_call, tool_result, image_activity),
`version`, `reply_id`, `created_at`, `terminal_at`, `error_code`; the `action` part is
`{action_id, kind, state, disclosed_cost, summary, effect_id, preview?}` with no
`approval_id`; the optional #563 `preview` is described below.
Per the approved VTO outcome-projection amendment (Meta PR #424, contract §6.1/§9.1),
`effect_id` is the required typed `UUID | null`: non-null only for a submitted
`vto.start` action part whose accepted generation reference is a valid UUID; null for
non-submitted VTO states, a legacy card and every wardrobe action. Legacy cards add the
optional `legacy: true`. The `Idempotency-Key` of a send/edit/reload is the owner-wide R-b request key, and the
response is `{conversation_id, turn_id, user_message_id, assistant_message_id,
reply_id, duplicate}`. The reply SSE stream is ephemeral (`snapshot`, `status`,
`delta`, `tool`, `task_activity`, `done`, keepalive comments; no `id`, no `[DONE]`), `done` follows the
terminal visible pointer commit, and a reload reads the accepted pointer, never stream
text. Reply controls use `GET /chat/replies/{reply_id}`, `POST /chat/replies/{reply_id}/stop`
and the four guarded Agent card transitions under
`/chat/threads/{conversation_id}/actions/{action_id}/`. The old `/chat/actions/**`
Service surface, `/chat/threads/{id}/messages` whole-tree read, AG-UI/run/approval
routes and `service_actions` are removed; E2E probes only the retired Agent route
paths at the deployed edge and does not claim the Service-side `/chat/actions/**`
removal from that probe (the edge sends `/chat/*` to the Agent; Service removal is
Service/Infra-owned evidence).

**VTO outcome result-rendition oracle (#559).** `GET /vto/generations/{generation_id}`
returns the fresh signed `urls` map plus retained `url` (the original fallback). Service
enqueues the display derivative asynchronously in the same transaction that marks the
generation Complete, so `display` may be absent on the first Complete read and appear
on a later read while `imageId` and `state_version` stay unchanged; the Client prefers
`display`, falls back to `original` (or `url` when no rendition map exists), and stops
polling at Complete. The allowed-result helper therefore checks a painted result's
signed https origin/pathname against every nonempty oracle-permitted rendition for the
same `imageId` — display, original and the retained `url` fallback — while rejecting a
different `data-image-id`, foreign origin, arbitrary same-origin pathname, `thumb`
(not a result rendition), unsigned/non-https or malformed URLs. It never compares
signed query strings. The deployed scenario also proves the result `<img>` is visible
and actually loaded (`complete && naturalWidth > 0`), keeps the existing history,
no-new-message/checkpoint, no-refund, Allow-count and reload/focus assertions, and
never requires display to exist on first observation. Pure-Node helper tests deterministically
cover original-only Complete -> later display with the same imageId/state_version and
accept both renderings, plus all rejection cases; this is not a live rerun or changed
tuple claim.

The `image_activity` part is the structured public DTO for a successful root
`show_wardrobe_images` tool result (the wardrobe-images manual-test fix; no Service,
DB or schema change): it appears after the existing `tool_call`/`tool_result` parts
and carries `images` with 1..4 descriptors exactly `{image_id, item_id, name}` —
canonical lowercase UUID ids, a non-empty `name` of at most 200 characters, no URL, signed
URL or base64 field. An ephemeral SSE `event: tool` end frame for a successful
`show_wardrobe_images` may carry the same optional `images` descriptors; other
tools, start frames and failed end frames omit them. The E2E candidate parser and
raw-history part-type allowlist accept this part and strictly validate those shapes;
`scripts/checkpoint-chat-dto.test.mjs` pins valid/invalid descriptors and the
tool-event `images` member offline. No existing Agent chat scenario has a
deterministic path that forces the live model to call the read-only
`show_wardrobe_images` tool, so no deployed E2E proof of image_activity rendering
is claimed; that rendering belongs to Client-owned component/browser tests and
this change is offline DTO/parser coverage only.

The same optional `event: tool` extension adds bounded facts only on a `task`
start frame: `subagent_type` (valid lowercase identifier ≤64 chars,
`/^[a-z][a-z0-9_-]*$/`), `title` (non-empty, ≤200 Unicode code points) and
`description` (a string of at most 200 Unicode code points, so 200 emoji is
legitimate), parsed by the Agent from root task call args.
Malformed values are omitted by the Agent; other tools/phases omit both. The history
`TaskCardPart` also admits the Agent-public optional `subagent_type`, which the E2E
parser validates by the same identifier rule and preserves when present (absent
otherwise). The E2E tool-event parser/types and pure-Node tests accept and validate
these fields (wrong types, oversize values, non-identifier `subagent_type`, or
any event field on a non-task-start frame are rejected) and verify uppercase UUID
hex is rejected where the DTO parsers require a canonical lowercase UUID. This is
offline DTO/parser coverage only: no candidate assertion or deployed proof is added
for these fields. Full accepted child-transcript restoration is pending an
Analysis/Meta amendment and is not claimed by this E2E change.

**Structured native proposals (Meta #427/#428, contract §9.2–§10).** Capabilities add
the positive gates `structured_proposals: {version:1,min_client_version:28}` and
`task_activity: {version:1,min_client_version:28}`; the E2E capability parser and
candidate tuple assertion require both exact gates. A new Client requires
`structured_proposals` and refuses an old fence-producing Agent; old Client + new
Agent stays compatible on the same DTO/stream because proposal records are
suppressed. Drain/exclude old writers before native admission, and never roll back
to an old writer after native turns. Mixed-fleet, drain and rollback rules are
offline contract pins plus Client/Agent tests, not deployed E2E evidence. The three
exact root-only tools (`anywear_propose_vto_outfit`, `anywear_propose_vto_items`,
`anywear_propose_wardrobe_add_item`) and their acknowledgements never appear in
public history, SSE or generic tool UI; the E2E DTO/stream parser rejects exactly
those reserved names in public `tool_call`/`tool_result`/`tool` records, while old
or misspelled names remain ordinary tools. Invalid or malformed proposals settle
`complete` with zero cards, no error code and no notice; `proposal_not_registered`
is not used for ordinary invalid proposals. `ActionPart` is unchanged apart from the
optional #563 preview described below and a new-prose fence is not parsed into a
card. Accepted legacy machine-formatted text may be
omitted by the Client with fixed disclosure `Legacy machine-formatted text was
omitted. Saved action cards are authoritative.` plus an incomplete notice where
applicable. E2E offline tests pin the reserved-tool rejection, invalid-proposal
settlement constants and disclosure fixture; no deployed proof is claimed. The
candidate action-card scenarios still wait for an accepted manifest `ActionPart`
after a natural try-on sentence and do not inspect suppressed proposal calls or the
invalid-proposal matrix (Agent/Client tests).

**O7 compact task activity (approved companion).** `TaskCardPart` gains optional
`tool_activity: {version:1, entries:[{activity_id,tool_name,state}],
truncated:boolean, incomplete?:boolean}`. Entries are ordered and deduped:
`activity_id` is a canonical lowercase UUID, `tool_name` is only `query_wardrobe` or
`get_weather`, and accepted `state` is terminal `done`/`failed` (running is
live-only). Caps are 16 per task, 64 per reply and an 8192 UTF-8-byte envelope;
entries contain no arguments/results. The additive ephemeral SSE `task_activity`
event carries `{reply_id,task_id,activity_id,tool_name,state:'running'|'done'|'failed',order}`
plus optional bounded root `title`, `subagent_type` (≤64 lowercase identifier) and
`description` (≤200 Unicode code points); the E2E parser validates both shapes
strictly and tests the caps, duplicates, live states and unknown fields. No
deterministic deployed path forces the read-only scout tools, so no candidate
assertion or live proof is added; an absent `tool_activity` is the valid
summary-only fallback. Full child transcript restoration remains out of scope and
pending Analysis/Meta amendment.

**A2 Stop semantics.** The cancelled snapshot may preserve the latest durably
checkpointed visible partial; a displayed but uncheckpointed tail, including an
entire in-flight first response, may be lost on Stop or reload. Stop adds no new
public status, error code or dedicated field; existing `cancelled`/`stopped` remain.
The Stop candidate asserts the terminal cancelled status/timestamp, accepted-history
visibility and stable retry, but no partial-text completeness. This is an offline
semantics pin and documentation boundary, not deployed E2E evidence.

**#529 "Change selection" cancelled.** The chooser/selection-revision feature is
deleted. The public `MessageView.parts[]` union no longer contains
`selection_choice`: the E2E parser rejects that part type for both user and assistant
messages, the `selection_choice` helper is gone and no Change selection candidate
assertion remains. The Agent capability set no longer advertises
`try_on_selection`; the exact capability member set drops it and a response that
adds it back is rejected as not exactly the capability set. Ordinary outfit/item
selection stays intact in the frozen direct Service request and structured proposal
arguments (`outfit_id` / `wearable_item_ids`), with its existing validation
preserved. Offline negative tests pin both removals; candidate-only, no deployed
proof.

**#563 garment preview on try-on cards (Meta #432, Meta main `9a26e55357470085731c1835424a58cb1d80c295`, contract
§6.2).** The approved amendment adds only optional
`preview?: { items: { item_id, name, image_id }[] }` on new nonlegacy `vto.start`
ActionParts. The closed shape permits 1–5 items with exactly
`item_id`/`name`/`image_id`, canonical lowercase UUID item and image ids, distinct
`item_id` values (an `image_id` may repeat), a nonempty trusted name of at most 120
Unicode code points, and a whole serialized preview of at most 4,096 UTF-8 bytes.
Absence is accepted; old, invalid and legacy v7 cards and every `wardrobe.add_item`
card have no preview. The E2E read parser is tolerant and all-or-nothing:
malformed, over-bound, duplicate or unsupported preview drops only the whole
preview and the action stays valid/readable. Only the allowlisted data fields are
copied — no URL, object key, base64/MIME/dimensions, owner/outfit/cost/outcome
field or selection/expansion state. Preview is proposal-time data only and
immutable across states, reloads and outcome reads; the Client resolves frozen
`image_id`s through the existing owner-scoped `POST /images/urls` with its current
bearer, never an extra Allow request or Service action call. No new manifest
version, capability, floor, Agent schema/migration, SSE, polling or Service
route/DDL is added, and no #529 chooser or `try_on_selection` is revived. Candidate
assertions on the existing try-on-card scenarios now require the accepted new
card's preview item ids to equal the saved outfit response order and stay
identical through declined/unknown/submitted/reload/outcome reads (candidate-only,
unrun). Two new candidate deployed scenarios below add actual Client DOM/UI
qualification for #563 — real outfit and explicit garment-list previews, real
owner-signed images, five/one-entry responsive layout, keyboard disclosure
life cycle, reload/new page/new BrowserContext, signed-URL storage scans and
route-controlled failure/unavailable states. They are also unrun until the worker
dispatches the authorized full E2E; they are not deployed proof, and Client tests
with mocked/synthetic images are not substituted for them. Old-writer drain/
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
owner Outfit whose member set matches the requested garments.
`parseVtoGenerateResponse` and its pure-Node tests pin exact response keys/UUIDs.
Candidate run 52231086719 failed because an earlier assertion read the
request-only `wearable_item_ids` from this response; that E2E assertion defect is
fixed here, with preview/lifecycle assertions and all route-gate protections
unchanged.

**Candidate preview-route gate lifecycle.** The held result-image and outcome-GET
route gates in `tests/support/route-gates.ts` track every handler invocation.
`dispose()` releases the gate, awaits all current handler invocations (including
the single `route.continue()` of each held request) to settle, and only then calls
`page.unroute()`; it is idempotent and its `finally` cleanup releases held routes
on assertion failure. The route-controlled failure test's synthetic outcome
route and one-shot new-version route use the same tracked installer. Playwright
1.62 `page.unroute()` auto-continues an in-flight route while its removed handler
is current, so unroute before handler settlement causes a second continue
(`Route is already handled!`), the harness failure seen in candidate run
52227558227. The deterministic fake-route regression in
`scripts/route-gate-lifecycle.test.mjs` checks one continue per route for single
and simultaneous held GETs, idle-before-unroute and idempotent dispose; it runs
in `pnpm test:core`. This is E2E harness-only coverage: product assertions are
unchanged and no Client/Service change is claimed.

**Full-selection account-budget cap.** The `full` workflow sets
`E2E_MAX_NEW_ACCOUNTS_PER_RUN: 30` and keeps
`E2E_MAX_ACTIVE_ACCOUNTS: 2` (= `E2E_WORKERS`). The 22-test `@regression`
selection has two `rejection-contract` probes that lease no account and 20 tests
that each lease one `workerAccount` row. Seventeen are `retries: 0`
(12 `agent-chat` + 3 `vto` + 2 `wardrobe`), consuming 17 leases; the three
default-retry leasers (`account-deletion`, `auth-startup`, `worker-smoke`) can
take initial + two CI retries = three attempts each, adding at most nine. Worst-case
demand is 17 + 9 = 26; the cap 30 keeps four leases of headroom. Deleted attempts
still count: failed run `52234519321` showed the old cap of 19 exhausted by its
twentieth leasing scenario. The two active slots remain sufficient because each
attempt leases one identity; no scenario concurrently leases two. The authoritative
workflow comment, `scripts/entry-census.test.mjs` arithmetic pin, and the
deterministic `scripts/account-budget.test.mjs` 30-lease accounting test (20 clean
plus 6 retry plus 4 headroom, 31st refused) must stay in step with the selection.

All twelve scenarios declare `retries: 0` (one serial file) and lease one worker-pool
identity through `useCheckpointChatAttempt()`: `DirectTeardown` binds the attempt's local
cleanup declaration before the first business side effect, every created Agent
conversation (`agent_conversation`) and created `wardrobe_item`, `outfit` and
`outfit_generation` is captured as it is created (with a best-effort capture of every
Service effect before teardown), and `finalize` is the only terminal entry point. It
issues ordinary owner DELETE/readback calls, including owner `DELETE /chat/threads/{id}`
for every captured conversation; a passed teardown records the account `deleted` and a
failed one records it `retained` with its reason, failing separately. The worker-lease
fixture deletes the captured Cognito identity and releases the pool address when the
identity absence is proven. The scenarios do not mock the Client, Service or Agent
boundaries. Local
Development validation is static only (`pnpm lint`, `pnpm typecheck`, `pnpm test:list`,
offline `pnpm test:core`, `pnpm check`); no deployed scenario was executed in
Development.

#### Checkpoint-memory tuple, capability, artifact declarations and refusals

| Field | Value |
| --- | --- |
| Declared title | `Checkpoint memory checkpoint-memory-tuple qualification @regression @full-stack` |
| Sub-scenario title | `advertises the exact checkpoint tuple and refuses old callers and retired surfaces` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | The deployed Client, Agent and Service state the exact current qualification tuple: `/build-metadata.json` `client_version: 29`; capabilities = the settled `durable-checkpoint-v1` + `durable_checkpoint`, `checkpoint_memory`, `structured_proposals` and `task_activity` all v1 JSON at `min_client_version: 28`; `/chat/health` = protocol `durable-checkpoint-v1`, schema 8, existing health `minimum_client_version` = Service global floor 27 (the chat floor 28 comes only from the capability gate); Service `/health` floor 27 and `/readyz` schema 35. Old Client 26 and pre-floor 27 are refused on stateful Agent `/chat/**` with HTTP 400 `CLIENT_VERSION_UNSUPPORTED` (`minimum_client_version: 28`, `received_client_version`), Client 28 is admitted, public health/readiness and bearer-only `GET /chat/deletions` stay exempt, and the retired Agent route paths answer 404 at the deployed edge (the delivered Service has no action surface because #559 removed it and #566 did not restore it; Service `/chat/actions/**` removal is Service/Infra-owned evidence and is not probed here). |
| Current caller | The `full` operation of the protected gate entry, through the release-gating `@regression` selection, on the later authorized tuple. `test:smoke` does not select it |
| Assertion boundary | Deployed Agent HTTP identity/capability/health/readiness and refusal contract, the Service `/health` + `/readyz` declarations, and the removed-route surface; no Client UI and no provider call |
| Actual operation | Reads `/build-metadata.json` (`client_version` 29), `GET /chat/health`, `/chat/readyz`, `/chat/capabilities`, Service `/health` and `/readyz`; probes every principal stateful Agent route with a valid owner bearer at Client 26 and 27 (typed 400) and at 28 (200); reads public health/readiness below the floor; checks `GET /chat/deletions` is 401 without bearer and 200 with bearer at Client 26; probes the retired AG-UI/run/tree/`/chat/threads/{id}/messages` Agent route paths with a floor-valid owner bearer for 404; reads `/chat/health.minimum_client_version` = 27 and `/chat/capabilities.min_client_version` = 28 as the pair (Service floor vs chat floor) |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Candidate, new for #559; replaces the Option S capability floor assertions. This scenario observes only the live tuple wire: the saver setup/readiness declaration and saver tables/rows are Agent/Infra-owned, and the delivered Service journal 42 ending at `0041_e2e_cleanup_protocol_removal`, its catalog and the absent `service_actions` table / `service_action_id` columns are Service/Infra-owned; none are read by E2E. The deterministic official-saver/DB cases stay in the Agent integration suite |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | No identity in the test body beyond the leased attempt; no uploaded object, no model turn and no provider spend |
| Side effects | A bounded set of read-only HTTP probes against the deployed Agent and Service |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass; local Development validation is static only |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: bind the attempt's local cleanup declaration before the first probe; the scenario creates no business resource, so teardown has nothing captured and closes the local declaration. The worker-lease fixture deletes the captured Cognito identity and releases the pool address |
| Verification rationale | The tuple, capability JSON and floor refusal are the deployed Agent/Service middleware behaviour and can only be read from the live wire. The parser (`tests/support/agent-chat.ts`) validates the exact capability member set and asserts the positive `structured_proposals` and `task_activity` gates at version 1 / min_client_version 28; the pure decision rules and constants (`scripts/checkpoint-memory-contract.mjs`) have offline tests in `scripts/checkpoint-memory-contract.test.mjs`. The paired floor check reads `/chat/health.minimum_client_version` as the Service global floor 27 and the Agent chat floor 28 from `/chat/capabilities` (offline `validateCheckpointTupleDeclaration` pins the accept/refuse pairing, including missing/low capabilities and wrong protocol/schema). The Service `/health` floor equals `minimum-supported-client.json` (27) and E2E reads only `schema_version` (**35**) from `/readyz`; the E2E reads no database, so the delivered Service journal 42 ending at `0041_e2e_cleanup_protocol_removal`, its catalog and the absent `service_actions` table / `service_action_id` columns are Service/Infra qualification evidence, not observed here. The four saver tables and migration rows 0..5, the exact saver declaration/readiness validator and the role waiver are offline contract pins (`scripts/checkpoint-memory-contract.mjs`); the deployed gate downloads no Agent artifact bytes and these are not claimed as implemented-state proof |
| Red result means | A release-gating product failure in the tuple, capability JSON, Agent schema/health, Service floor/schema, a stateful Agent route admitting Client 26/27, an exemption becoming version-gated, or a retired route still answering. A changed tuple or an unreadable identity is a named failure, never a skip |

#### Conversation-scoped durable memory — three turns, one reload read and one retry

| Field | Value |
| --- | --- |
| Declared title | `Checkpoint memory conversation history qualification @regression @full-stack` |
| Sub-scenario title | `keeps three turns, one reload read and one retry on one conversation` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | One conversation id carries three accepted turns on one accepted conversation (the conversation id is the public handle; `thread_id === conversation_id` in the directory, the saver thread is server-held). Each accepted user/assistant pair is parent-linked, `reply_id === assistant_message_id`, the accepted continuation is the default head, one accepted snapshot is read identically twice (reload), a `limit=1` cursor read stitches the same snapshot, and one Reload retry of the third user message adds only a new assistant sibling without appending the user input once more or mutating the old reply. The raw history DTO carries only the allowlisted envelope/message keys and allowed part types (no manifest, saver handle, reasoning, system role, signed URL or credential field); a parent message from another conversation is flat 404, never a thread selector. The third turn asks for the codeword `AMBER-OWL-417` supplied only in the first turn, and its accepted reply (and the Reload retry reply) must name it: observable model recall across the three turns and the retry. Forced summarization/compaction preserving content is NOT claimed by this deployed scenario (Agent integration proof) |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. Later authorized tuple only |
| Assertion boundary | Deployed Agent HTTP history/admission/reply reads with three real model turns and one reload retry; no Client UI |
| Actual operation | Creates a fresh conversation id (`randomUUID`), posts root send / follow-up sends with `parent_id` = the previous accepted assistant message, waits each reply terminal through `GET /chat/replies/{reply_id}`, reads `GET .../history` (including a `limit=1` paged read), verifies one fresh read equals the stored accepted messages and pointer, reloads the third user message, verifies the old sibling is byte-equal and the new sibling is accepted as the new default head and recalls the first-turn codeword, and posts a controlled `parent_id` copied from another conversation expecting flat 404 |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Candidate, new for #559; replaces the retired `durable-messages` historical-message-row assertions. Process restart and thread identity are server-held; exact two-process/work-thread proof stays in Agent integration |
| Command | `pnpm test:regression`, and `pnpm test` |
| Default trigger | The `full` operation of the gate entry |
| Cost | One leased identity, four real model turns (three sends and one reload retry), no uploaded object and no paid VTO or auto-tagging call |
| Side effects | The attempt's Agent conversation, reply attempt rows and checkpoint state; one Cognito identity; no Service effect |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass; local Development validation is static only |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: bind the attempt's local cleanup declaration before the first admission, capture no Service effect (best effort), then `finalize` in `afterEach` with the attempt's own authorization. The conversation is the attempt's own account state; the worker-lease fixture deletes the captured Cognito identity and releases the pool address. A failed teardown retains the scope and fails separately |
| Verification rationale | The accepted-history envelope is read only from the published HTTP DTO and compared with the exact previous read; `view_checkpoint_id` is a snapshot revision, not a saver handle. Reload is proved to be a read-only accepted-pointer read; the retry is a new accepted sibling from the same user message. The cross-conversation parent probe proves no client-supplied id chooses another accepted thread. The codeword recall is only the observable model-memory signal on the deployed tuple; it does not prove that summarization, compaction, truncation or a process restart preserves native content (prompted/forced summarization and two-process tests stay in Agent integration), and no E2E result claims them |
| Red result means | A release-gating product failure: a turn missing from the accepted conversation, a wrong parent, changed accepted bytes after reload, a duplicate user message on retry, a mutated old sibling, a changed default head without a new accepted continuation, a paged read disagreeing with the snapshot, or a non-allowlisted DTO field |

#### Branching — root edit, middle edit, reload, new root and multi-sibling accepted frontier

| Field | Value |
| --- | --- |
| Declared title | `Checkpoint memory branch edit and reload qualification @regression @full-stack` |
| Sub-scenario title | `branches root edit, middle edit, reload and a new root without mutating old siblings` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | A middle edit of the second accepted user message creates a new user sibling under its verified pre-user base (the first accepted assistant) with a new user/assistant id and leaves both old siblings byte-equal. A root edit of the first user message is a new accepted root (`parent_id: null`, empty accepted ancestry; the official empty-baseline checkpoint for that fork is Agent integration proof, not read here). Reload of the first accepted user message creates another assistant sibling under the same user message (a multi-sibling accepted frontier) without a duplicate user message. A new root send after the branches uses `parent_id: null`. Each accepted continuation — and only one — moves the default head; every old accepted branch stays readable; re-reading the history changes neither pointer nor default |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. Later authorized tuple only |
| Assertion boundary | Deployed Agent HTTP admission/history/reply reads with real model turns; no Client UI |
| Actual operation | Sends two accepted turns, snapshots the history, edits the second user message (middle edit), edits the first user message (root edit), reloads the first user message, sends a new root; after each admission waits the reply terminal and reads the full accepted history to compare siblings, parents, the default head and old messages; re-reads twice at the end for the read-only check |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Candidate, new for #559; replaces the Option S append-only branch assertions. Deterministic orphan-newest and stale-pointer CAS proof stays in Agent integration |
| Command | `pnpm test:regression`, and `pnpm test` |
| Default trigger | The `full` operation of the gate entry |
| Cost | One leased identity, six real model turns (two sends, two edits, one reload, one root send), no uploaded object and no provider call |
| Side effects | The attempt's Agent conversation, reply attempts and checkpoint state; one Cognito identity; no Service effect |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass; local Development validation is static only |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` as in the history scenario: bind the attempt's local cleanup declaration before the first admission, `finalize` in `afterEach`; the worker-lease fixture deletes the captured Cognito identity and releases the pool address |
| Verification rationale | Every branch assertion is on the published `MessageView` parents/ids/parts and the accepted `default_head_id`; an old sibling is compared to the exact pre-edit snapshot. The root edit and new root's `parent_id: null` plus an empty accepted-ancestor walk proves they have no accepted-history ancestor in another branch; it does not read checkpoint IDs, so it does not prove the official empty baseline (Agent integration). A reload proved to add only an assistant sibling proves the original user input is reused once. `getStateHistory`/`list` and newest checkpoint ordering are never read by the suite |
| Red result means | A release-gating product failure: an edit/reload mutating an old accepted message, a missing sibling, a wrong parent/base (including a root edit continuing from a branch), a duplicated user message, a default head moving without a new accepted continuation, or a new root interleaving with another branch |

#### R-b owner-wide request key — replay, conflict and one active reply

| Field | Value |
| --- | --- |
| Declared title | `Checkpoint memory reply request key qualification @regression @full-stack` |
| Sub-scenario title | `replays one request key, conflicts on changed or cross-conversation reuse and holds one active reply` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | The admission `Idempotency-Key` is the R-b owner-wide request key. Same owner+conversation+key+canonical fingerprint replays the original admission receipt (200, `duplicate: true`, same turn/user/assistant/reply ids) after terminal and publishes nothing new. Same conversation+key with a different fingerprint is 409 `idempotency_conflict`. Any reuse of that owner/key in another conversation is 409 regardless of fingerprint, never replays the original receipt and leaves the original untouched; the other conversation admits a fresh key and then still conflicts on the old key. A second admission while one reply is pending/running is 409 `reply_active` naming the active reply and its `pending`/`running` status; after the first reply terminalises the conversation admits a fresh key and parent. Receipts still replay after later branches/terminal outcomes within their conversation |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. Later authorized tuple only |
| Assertion boundary | Deployed Agent HTTP admission/reply/history reads with real model turns; no Client UI |
| Actual operation | Sends one root turn under a chosen key and waits terminal; replays the same key/body (200 duplicate with the same ids), posts same key with a different body (409), reuses the key in a fresh conversation with both same and different bodies (409 twice), admits the second conversation with a fresh key (201), then attempts concurrent admissions in a fresh conversation until the one-active `409 reply_active` is observed (a fast first reply is finished and the attempt retried with another fresh conversation); finally replays the original key after terminal |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Candidate, new for #559; replaces the Option S per-thread message idempotency assertions. Deterministic two-connection PostgreSQL lock/token/deadline races stay in Agent integration |
| Command | `pnpm test:regression`, and `pnpm test` |
| Default trigger | The `full` operation of the gate entry |
| Cost | One leased identity, a bounded set of real model turns (the anchor, the other conversation's fresh-key turn and up to four one-active attempts), no uploaded object and no provider call |
| Side effects | The attempt's Agent conversations, reply attempt rows and checkpoint state; one Cognito identity; no Service effect |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass; local Development validation is static only |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` as in the history scenario: bind the attempt's local cleanup declaration before the first admission, `finalize` in `afterEach`; the worker-lease fixture deletes the captured Cognito identity and releases the pool address |
| Verification rationale | Receipt equality is the exact admission receipt; the conflict bodies are the published flat error shapes. Cross-conversation reuse is checked with both fingerprints and asserted never to return the original ids. The one-active check is the published 409 `reply_active` with the owning reply id, not a timing assertion; the loop only handles a genuinely terminal first reply |
| Red result means | A release-gating product failure: a duplicate inserting a new turn, a different fingerprint accepted, any cross-conversation reuse replaying or being admitted, a second concurrent admission accepted, the conflict body missing the active reply, or a terminal reply not releasing the active guard |

#### Stop — terminal cancelled reply, publication and explicit retry

| Field | Value |
| --- | --- |
| Declared title | `Checkpoint memory Stop and retry qualification @regression @full-stack` |
| Sub-scenario title | `commits Stop as a terminal cancelled reply and retries it as an explicit new branch` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | `POST /chat/replies/{reply_id}/stop` on an in-flight reply answers 200 only after the terminal cancelled reply and its visible accepted publication commit; its MessageView is `cancelled` with a terminal timestamp and is immediately in accepted history. A second Stop is 200 with the actual terminal status and `cancelled: false`. A Stop publish/CAS failure is the retryable 503 `stop_failed_retryable` and the reply remains active. After the Stop a new request is a separate accepted continuation (new root here; a cancelled assistant is not a valid parent), a late settle never overwrites the cancelled reply, and Reload on the original accepted user message produces one new assistant sibling that completes while the cancelled reply stays readable. Stop never cancels an accepted Service effect (proved in the Allow scenario) |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. Later authorized tuple only |
| Assertion boundary | Deployed Agent HTTP reply read/Stop/history/admission with real model turns; no Client UI |
| Actual operation | Admits a slow root request and immediately Stops it (up to four fresh conversations if a reply already finished before Stop arrived); reads the 200 Stop view, immediately reads accepted history for the cancelled message, repeats Stop, sends a new root, waits it terminal and verifies the cancelled message unchanged, reloads the original user message and waits the new sibling terminal; branches on 503 `stop_failed_retryable` when it occurs |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Candidate, new for #559; replaces the Option S Stop scene. Deterministic token/deadline/sweeper/crash races stay in Agent integration |
| Command | `pnpm test:regression`, and `pnpm test` |
| Default trigger | The `full` operation of the gate entry |
| Cost | One leased identity, one stopped in-flight model turn plus up to two completed model turns per attempt, no uploaded object and no provider call |
| Side effects | The attempt's Agent conversation, reply attempts and checkpoint state; one Cognito identity; no Service effect |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass; local Development validation is static only |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` as in the history scenario: bind the attempt's local cleanup declaration before the first admission, `finalize` in `afterEach`; the worker-lease fixture deletes the captured Cognito identity and releases the pool address |
| Verification rationale | The Stop answer is the published 200 Stop view, and the cancelled acceptance is read from history immediately afterwards. The old cancelled message is compared to its exact snapshot after the new root and after the retry, so a late worker publication would be red. The second Stop's `cancelled: false` is the published already-terminal behaviour. Under the approved A2 semantics the cancelled snapshot may preserve only the latest durably checkpointed visible partial; a displayed but uncheckpointed tail, including an entire in-flight first response, may be lost on Stop or reload. The scenario therefore asserts no partial-text completeness and no new status/error/field; the terminal cancelled reply and stable accepted history remain the assertions. The A2 semantics are an offline contract pin/documentation boundary, not deployed E2E proof |
| Red result means | A release-gating product failure: Stop reporting success without a terminal cancelled accepted reply, the cancelled reply missing from history, a second Stop not returning the actual terminal status, a late settlement overwriting the cancelled reply, or Reload duplicating the user input or failing to produce a terminal sibling |

#### Conversation deletion — flat tombstone on every path and the D1 cleanup receipt

| Field | Value |
| --- | --- |
| Declared title | `Checkpoint memory conversation deletion qualification @regression @full-stack` |
| Sub-scenario title | `deletes a conversation to a flat tombstone on every path and lists its cleanup receipt` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | `DELETE /chat/threads/{conversation_id}` returns the published receipt (`thread_id, deleted: true, deleted_at, outcome: deleted, cleanup`). The tombstone is immediate: `GET .../history`, thread read, rename PATCH, send/edit/reload admissions, reply read/stream/stop and all four card transitions answer the same flat `404 {"error":"not_found"}`; unknown, malformed and deleted handles are indistinguishable; the conversation leaves the owner list. Unknown handles are flat 404 too. The owner-scoped `GET /chat/deletions` lists an unresolved receipt without content and `POST /chat/deletions/{id}/retry` answers 200 for unresolved (404 once complete); a repeated DELETE is still 200. D1 is visible-only: a receipt is a best-effort `deleteThread` verification at that moment — no physical-erasure or bounded-storage promise. Service effects surviving chat deletion is proved in the Allow scenario |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. Later authorized tuple only |
| Assertion boundary | Deployed Agent HTTP deletion/history/admission/reply/card/directory reads with one real model turn; the Service effect survival is asserted by the Allow scenario |
| Actual operation | Admits one root turn and reads its accepted history, DELETEs the conversation, immediately probes history and every read/write/decision/branch path for flat 404, probes unknown and malformed handles, checks the owner list omits it, reads `GET /chat/deletions` (and retries when unresolved), then deletes again |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Candidate, new for #559; replaces the Option S conversation-delete and open-proposal retirement scene (`service_actions` and open summaries are removed) |
| Command | `pnpm test:regression`, and `pnpm test` |
| Default trigger | The `full` operation of the gate entry |
| Cost | One leased identity, one real model turn, no uploaded object and no provider call |
| Side effects | The attempt's Agent conversation tombstone/cleanup state, one Cognito identity; no Service effect |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass; local Development validation is static only |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: bind the attempt's local cleanup declaration before the first admission, capture no Service effect, then `finalize` in `afterEach`. The tombstone/cleanup is the product path under test and is left for the Agent's cleanup sweeper; the worker-lease fixture deletes the captured Cognito identity and releases the pool address |
| Verification rationale | Flat 404 is read without any `retries`/`expectedStatus` shortcut on every route class the contract publishes. Unknown and malformed handles are compared to the deleted handle's exact body. The cleanup receipt is asserted only for the listed unresolved case and no content field is read from it. Physical erasure and bounded storage are explicitly not claimed (D1 accepted; hidden zombie growth stays hidden behind the pointer) |
| Red result means | A release-gating product failure: a deleted conversation still readable/listable on any path, a non-flat or distinguishable not-found, a still-usable admission/decision/branch, a content-bearing cleanup receipt, or a receipt that is not listed/retryable while unresolved |

#### API-level immutable cards — Deny has no effect and concurrent Deny/Allow has one winner

| Field | Value |
| --- | --- |
| Declared title | `Checkpoint memory action Deny and concurrency qualification @regression @full-stack` |
| Sub-scenario title | `denies an open try-on card without an effect and resolves concurrent Deny and Allow to one winner` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | A real try-on turn commits one accepted `action` part (`vto.start`, state `open`, `disclosed_cost`, `summary`, no `approval_id`). `POST .../actions/{action_id}/deny` records terminal `declined` (the history part changes and the accepted pointer advances), repeated Deny returns the same receipt and `allow`/`submitted` are 409 `action_conflict` with the current state `declined`. Deny creates no generation and charges no credit. On a second fresh open card, concurrent Deny and Allow produce exactly one 200 and one 409 `action_conflict` naming the winner's state; the accepted card part matches that winner and no Service effect or charge occurs without the Client's direct Service call |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. Later authorized tuple only |
| Assertion boundary | Deployed Agent HTTP guards/history/admission/reply plus the deployed Service reads for credits and generations and the unchanged wardrobe upload + outfit save setup with real provider tagging and real model turns |
| Actual operation | Uploads one garment through the real Client wardrobe flow and waits auto-tagging `ready`, saves one Outfit through `POST /outfits`, sends a try-on sentence through Agent HTTP, waits the accepted assistant reply and its open action part, denies, re-reads history, replays Deny, probes incompatible transitions, reads credits/generations; repeats setup-free with a second conversation and races Deny and Allow with `Promise.all`, then quiesces an `allow_intent` winner through `unknown`; reads history and credits/generations |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Candidate, new for #559; replaces the Option S Deny and Service-action cancel scenes. The #529 Change selection chooser was later cancelled and deleted (no `selection_choice` or chooser remains). The Service `service_actions` row, gate sequence, approval id and expiry no longer exist |
| Command | `pnpm test:regression`, and `pnpm test` |
| Default trigger | The `full` operation of the gate entry |
| Cost | One leased identity, one uploaded garment and one paid auto-tagging task, one saved Outfit, two real model turns; a real VTO is never dispatched in this scenario |
| Side effects | One wardrobe item and object, one saved Outfit, the attempt's Agent conversations/reply attempts/checkpoint state, one Cognito identity; no generation or credit debit |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass; local Development validation is static only |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: bind the attempt's local cleanup declaration before the first paid step, capture every created Agent conversation and the uploaded `wardrobe_item` and the saved `outfit` as created, wait for captured generations to settle (none dispatched), capture any Service effect best-effort in `finally`, then `finalize` with the attempt's own authorization — ordinary owner deletes in schema order, absence read-backs, and the local cleanup declaration closed with the recorded result. The worker-lease fixture records the account `deleted` after a passed teardown, records it `retained` with its reason after a failed or partial teardown, and fails the teardown gate; it deletes the captured identity and releases the pool address on the proven-absence path |
| Verification rationale | The card state is read back from the accepted `MessageView` part and compared to the Agent receipt's `view_checkpoint_id`. Terminal declined's repeated receipt and 409s are the published shapes. The concurrent race is resolved by the Agent's guarded transition, so the scenario asserts the invariant whichever side wins rather than assuming timing. Credits and generation totals come from Service owner reads before and after, so a Deny or a losing Allow that dispatched an effect would be red. Historical-branch card inertness stays in the Agent integration proof |
| Red result means | A release-gating product failure: a deny that charges or dispatches, a terminal declined card that reopens or is re-decidable, a repeated Deny not replaying, both concurrent transitions winning, the losing conflict not naming the winner, or the accepted history part disagreeing with the transition receipt |

#### Allow — frozen direct Service request, unknown then submitted, ordinary seven-day idempotency only

| Field | Value |
| --- | --- |
| Declared title | `Checkpoint memory action Allow and Service effect qualification @regression @full-stack` |
| Sub-scenario title | `allows through the frozen direct Service request, records unknown and submitted, and never resends on reload` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | `POST .../actions/{action_id}/allow` durably records `allow_intent` before returning the frozen `service_request` (`method: POST`, `path: /vto/generations`, ordinary `idempotency-key`, exact validated selector body) and `disclosed_cost`, with no Service call from the Agent. Allow on `allow_intent` is an idempotent read of the same request. A lost response stays unresolved: `unknown` (with `reason`) persists across a history reload and Allow again on unknown returns the same frozen request without state change or dispatch; reloads never auto-send. In this API-level scenario the E2E executes the frozen request directly against the existing Service endpoint using the attempt's captured owner bearer (not the Client's in-memory token) and the ordinary Service `Idempotency-Key`: 202 with `{generation_id, outfit_id}`. The rendered Client Allow click with its own current bearer is a separate candidate scenario (Client Allow qualification). `submitted {effect_id}` records the verified owner-bound acceptance; `submitted` is terminal (Allow/Deny then 409 `action_conflict`). The real worker completes exactly one generation and one credit debit; within the ordinary seven-day Service idempotency window re-posting the identical key+body replays the same generation (no second charge). There is no post-Allow cancel/status route: the retired `/chat/actions/**` caller paths answer 404 at the deployed edge (not a Service-direct route-removal proof), `DELETE /vto/generations/{id}` refuses a Pending/Processing generation (409, terminal-only), and after `submitted` is recorded on the still-default Allow branch the scenario sends a fresh root reply, explicitly asserts the accepted generation is Pending/Processing before/through the active Stop (Stop `cancelled: true`), and observes the generation `Complete` (reply Stop does not cancel the accepted effect). Deleting the conversation leaves the completed Service generation and charge readable. After the seven-day window or receipt cleanup an old Allow replay may be treated as new and charge again — the explicitly accepted limit, stated in the contract/UI and pinned by the offline contract tests |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. Later authorized tuple only |
| Assertion boundary | Deployed Agent HTTP card transitions/history/admission/reply plus the deployed Service's existing `POST /vto/generations` and `/vto/generations/{id}`, `/vto/generations`, `/users/me` with a valid owner bearer and the real SQS VTO worker; the unchanged wardrobe upload + outfit save setup uses the real Client flow |
| Actual operation | Uploads one garment and saves one Outfit, sends a try-on sentence, waits the open action card, calls `allow` (and `allow` again) and reads the frozen request, calls `unknown` and reloads, calls the frozen Service endpoint directly with the owner bearer, asserts the generation is explicitly Pending/Processing, checks the in-progress DELETE 409 and the retired `/chat/actions/**` caller paths' edge-404, calls `submitted {effect_id: generation_id}` while the card is still on the default branch, probes terminal conflicts, then sends a fresh root turn and Stops that reply while it is active (retrying a fresh root until Stop observes `cancelled: true`), reads the generation again, polls it to `Complete`, reads credit/generation deltas, replays the frozen Service request for the same generation, then deletes the conversation and re-reads the generation/credits |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Candidate, new for #559; replaces the Option S Allow/receipt and cancel-after-Allow scenes. The deterministic automatic-failure/refund at-most-once race and the seven-day expiry/recycling boundary stay in Service integration tests (the deployed scenario cannot wait seven days or force a provider failure) |
| Command | `pnpm test:regression`, and `pnpm test` |
| Default trigger | The `full` operation of the gate entry |
| Cost | One leased identity, one uploaded garment and one paid auto-tagging task, one saved Outfit, one real model turn, one paid VTO generation; `retries: 0` |
| Side effects | One wardrobe item and object, one saved Outfit, one VTO generation and result object, provider spend, one daily credit debit, the attempt's Agent checkpoint state, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass; local Development validation is static only |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: bind the attempt's local cleanup declaration before the first paid step, capture every created Agent conversation, the uploaded `wardrobe_item`, the saved `outfit` and the created `outfit_generation` as they are created, wait for captured generations to leave `Pending`/`Processing` inside `AGENT_CARD_WAIT_MS`, capture every Service effect best-effort in `finally`, then `finalize` in `afterEach` with the attempt's own authorization — ordinary owner deletes in schema order, absence read-backs, and the local cleanup declaration closed with the recorded result. The worker-lease fixture records the account `deleted` after a passed teardown, records it `retained` with its reason after a failed or partial teardown, and fails the teardown gate; it deletes the captured identity and releases the pool address on the proven-absence path |
| Verification rationale | The frozen request is read from the Agent's own allow receipt and executed unmodified against Service, so a changed body/key would fail. The Service's own 202 receipt, generation status, session credits and generation list prove exactly one effect and one charge inside the ordinary window; the identical replay proves ordinary Service idempotency (no special chat-action namespace: the key is checked not to start `chat-action:v1:`). Unknown persists across reload and Allow-on-unknown returns the identical frozen request with no dispatch, so there is no automatic resend. DELETE's 409 and the retired `/chat/actions/**` caller-path edge-404s show the terminal-only, no-cancel surface at the edge (Service-side route removal is not claimed from these edge responses; the shared edge routes `/chat/*` to the Agent). The generation is asserted explicitly Pending/Processing right after acceptance and at the active Stop attempt, and the active-reply Stop (`cancelled: true`) plus its later Complete proves reply Stop does not cancel the effect. `submitted` is recorded before any new root changes the default head, so the Allow card is still actionable on the default branch; a new root only after `submitted` cannot invalidate that transition. This scenario uses the attempt's captured owner bearer for the direct Service call (a real HTTP call, but not the Client UI's own in-memory bearer path; see the Client Allow candidate scenario). The seven-day expiry/recycling limit and automatic failure/refund at-most-once guards are Service-owned and covered by their integration tests plus the offline contract test |
| Red result means | A release-gating product failure: Allow dispatching a Service call, no frozen request/disclosed cost, reload auto-resending, unknown reopening, any post-Allow cancel/status route, a Pending DELETE accepted, Stop cancelling the effect, a duplicate Service call creating a second generation/charge, submitted not terminal, the worker not reaching Complete, or chat deletion removing the Service effect/charge |

#### Client runtime — real composer, accepted reload restore and phone viewport

| Field | Value |
| --- | --- |
| Declared title | `Checkpoint memory Client runtime qualification @regression @full-stack` |
| Sub-scenario title | `renders an accepted reply in the Stylist layer, restores it after reload and fits the phone viewport` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | The deployed Client's summoned Stylist layer (official `ExternalStoreRuntime` over the accepted history DTO) sends one fresh root message through the real composer with an `Idempotency-Key` and an explicit `parent_id: null`; the accepted reply reaches terminal and its visible text is painted. The terminal reply SSE stream starts from a committed snapshot and ends with a single terminal `done` (no id, no `[DONE]`, no replay). A document reload re-summons the layer, repaints the same accepted user/assistant text from history without any second admission, and leaves `view_checkpoint_id`/messages identical. At a 390×844 phone viewport the reopened layer still shows the accepted messages unchanged |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. Later authorized tuple only |
| Assertion boundary | Deployed Client UI (summoned Stylist layer over a signed-in Workbench route, official Thread composer with its `Message input`/`Send message` controls, rendered message text) with the deployed Agent's admission/reply/history/stream reads; the Service only appears through the same Client and direct reads. No Client, Service or Agent implementation module is imported |
| Actual operation | Signs in, summons the layer via the floating `Ask Stylist` launcher, types the prompt in the composer and sends it, reads the browser's own admission request (key, `parent_id: null`, parts) and receipt, waits the reply terminal by Agent HTTP read, reads the terminal SSE stream, reloads the Workbench document and re-summons, waits the composer and the accepted user/assistant text, counts any admission POST during the reload (must be zero), resizes to 390×844, reloads/re-summons and re-reads the visible accepted text |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Candidate, new for #559; replaces the Option S summoned-layer scenes. Packaged desktop and phone WebView builds are Client-owned; this scenario exercises the deployed web runtime both load and its narrow viewport. Tool/task/image/structured part renderers are qualified by Client component tests against the same DTO and by the adapter scenario's allowlisted part shapes |
| Command | `pnpm test:regression`, and `pnpm test` |
| Default trigger | The `full` operation of the gate entry |
| Cost | One leased identity and one real model turn; no uploaded object and no provider call |
| Side effects | The attempt's Agent conversation/reply attempt/checkpoint state and one Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass; local Development validation is static only |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: bind the attempt's local cleanup declaration before the first admission, capture no Service effect, then `finalize` in `afterEach`; the worker-lease fixture deletes the captured Cognito identity and releases the pool address |
| Verification rationale | The admission body is the browser's own `POST /chat/threads/{id}/messages` (idempotency key, `parent_id: null`, parts). The reload's admission counter is zero and the history read after reload equals the accepted snapshot before it, so a second send or an in-flight stream replay would be red. The reply text is the accepted MessageView's text part, and the composer controls are the official accessible roles/labels used by the deployed Client. The phone-size viewport reuses the same accepted conversation; the scenario makes no claim about packaged WebView certificates or OS chrome |
| Red result means | A release-gating product failure in the Client runtime: no composer admission, a client-chosen parent/checkpoint, accepted text not painted, the SSE stream not snapshot-first/terminal-done, a reload sending another admission or losing accepted messages, or the narrow viewport hiding the accepted conversation |

#### Client Allow — the rendered card sends the frozen direct Service request with the Client's current bearer

| Field | Value |
| --- | --- |
| Declared title | `Checkpoint memory Client Allow qualification @regression @full-stack` |
| Sub-scenario title | `clicks the rendered Allow card, sends the frozen direct Service request with the current bearer and never resends on reload` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | The rendered action card on the real Client (data-slot `stylist-action-card`, `data-action-id`, `data-action-state`) shows the accepted open card with the explicit `7-day window ... may be treated as a new request and charged again` ordinary-idempotency warning and the "Stopping the chat reply does not cancel this request" note. Pressing `Allow` makes the browser's own `POST /chat/threads/{conversation_id}/actions/{action_id}/allow` answer 200 with `state: allow_intent` and the frozen `service_request`; the Client itself then sends exactly that frozen body and ordinary Service `Idempotency-Key` directly to the existing Service `POST /vto/generations` with its current in-memory owner `Authorization` bearer (equal to the bearer on that same browser's Agent `/allow` request, captured from the browser request rather than the login-time token so a refreshed token is fine). Service answers 202 with `{generation_id, outfit_id}`; the Agent records `submitted` with public action `effect_id` equal to that generation id, and the card's `data-action-state` becomes `submitted`; exactly one generation exists and exactly one credit is spent until the worker completes it `Complete`. The submitted card then reads the existing owner-scoped `GET /vto/generations/{generation_id}` (the §6.1 read-time projection) and, on `Complete`, renders the fresh signed result image inside the SAME existing card (data-slot `stylist-vto-outcome` with `data-phase=complete`, `stylist-vto-result-image`); the asserted result `<img>` is actually loaded (`complete && naturalWidth > 0`), and its signed https origin/pathname must be a contract-permitted display/original/url rendition of that same `imageId` from the later Service read (the original fallback remains valid after the asynchronous display derivative arrives). The Agent action stays submitted with the same effect_id, no new assistant message or checkpoint publication is created, and no refund badge appears. A reload (and a focus event) re-reads the current Service outcome from that same existing GET, shows the result again, and sends no second direct Service Allow POST and no second charge |
| Current caller | The `full` operation of the protected gate entry, through the release-gating `@regression` selection. Later authorized tuple only |
| Assertion boundary | Deployed Client summoned Stylist layer over a signed-in Workbench route (official Thread composer and rendered action card), the deployed Agent HTTP allow/submitted/history reads, and the deployed Service's existing `POST /vto/generations`, generation list and `/users/me` with the real SQS VTO worker and the unchanged wardrobe upload + outfit save setup |
| Actual operation | Uploads one garment through the real Client wardrobe flow and waits auto-tagging `ready`, saves one Outfit through `POST /outfits`, summons the layer, sends a try-on sentence through the composer, reads the browser admission receipt, waits the reply terminal and its accepted `action` part, reloads/re-summons, asserts `data-action-state=open` and the two card notices, waits for the browser's Agent `/allow` 200 and its Service `/vto/generations` 202, compares the browser Service request's URL path, body, `idempotency-key` and `authorization` with the frozen request and captured owner bearer, polls accepted history and the card to `submitted`, asserts the accepted action part's `effect_id` equals the generation id, waits the Service generation `Complete` and the card's `stylist-vto-outcome[data-phase=complete]` result image inside the same action card, proves the result `<img>` is loaded (`complete && naturalWidth > 0`) and its signed https origin/pathname is any oracle-permitted display/original/url rendition for that same `imageId` (original fallback accepted; never signature strings across independent GETs) while `data-image-id` equals the Service read and final generation imageId, reads credit/generation deltas and asserts the accepted history messages and pointer equal the submitted snapshot (no new message/checkpoint, action still submitted, no refund text), then reloads/re-summons and asserts `submitted`, the complete result again and loaded, a new page outcome GET read, the counted page Service Allow POSTs still 1 and the credits/generations unchanged, then dispatches a focus event and asserts another outcome GET with no Allow POST |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Candidate, new in the review round for #559 and extended for the approved VTO outcome-projection amendment (Meta PR #424, contract §6.1/§9.1); this is the deployed scenario that drives the real Client Allow click, its in-memory bearer direct Service path and the happy-path read-time outcome projection into the same submitted card. The failure/unavailable copy, ~10s polling cadence, hidden-document stop, state_version ordering, historical-branch projection, split accepted-retry (Agent `/submitted` only; never Allow again), genuinely unresolved same-key retry and wardrobe accepted-only `Check Wardrobe` with no polling are covered by Client-owned component/browser tests; the E2E offline contract tests (`scripts/checkpoint-memory-contract.test.mjs`, `scripts/checkpoint-chat-dto.test.mjs`) pin the DTO `effect_id` rule and poll-gate vocabulary, and the latter adds pure-Node delayed-derivative tests for `matchVtoResultRendition`/`vtoOutcomeResultRenditionCandidates` (original-only Complete first read, later display with unchanged imageId/state_version, both renditions accepted; foreign/different-image/unsigned/unsupported/arbitrary paths rejected) and are not implementation evidence. These states are not claimed as deployed E2E evidence |
| Command | `pnpm test:regression`, and `pnpm test` |
| Default trigger | The `full` operation of the gate entry |
| Cost | One leased identity, one uploaded garment and one paid auto-tagging task, one saved Outfit, one real model turn, one paid VTO generation; `retries: 0` |
| Side effects | One wardrobe item and object, one saved Outfit, one VTO generation and result object, provider spend, one daily credit debit, the attempt's Agent checkpoint state, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass; local Development validation is static only |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: bind the attempt's local cleanup declaration before the first paid step, capture every created Agent conversation, the uploaded `wardrobe_item`, the saved `outfit` and the created `outfit_generation` as they are created, wait for captured generations to leave `Pending`/`Processing` inside `AGENT_CARD_WAIT_MS`, capture every Service effect best-effort in `finally`, then `finalize` in `afterEach` with the attempt's own authorization — ordinary owner deletes in schema order, absence read-backs, and the local cleanup declaration closed with the recorded result. The worker-lease fixture records the account `deleted` after a passed teardown, records it `retained` with its reason after a failed or partial teardown, and fails the teardown gate; it deletes the captured identity and releases the pool address on the proven-absence path |
| Verification rationale | The Agent allow response is the browser's own request and its `service_request` is the only request the Client is allowed to send to Service. The browser Service request is compared on path, exact body and the ordinary `idempotency-key`; its `authorization` header is compared with the bearer on the browser's own immediately preceding Agent `/allow` request (captured from the browser request, not the login-time token), so the current in-memory bearer path (not a saved server token or the Agent proxy) is asserted even across a token refresh. The Service's 202 receipt, the generation record, credit/generation deltas and the accepted `submitted` card state prove one effect; the page's counted Service POST stays 1 across reload, and the credits/generation total are re-read then. The open card's 7-day-window and no-cancel copy is asserted from the Client's own DOM. The accepted card is reloaded from committed history, so this is not a stream-only observation. For the §6.1 projection the test proves the card's `data-phase=complete` result `<img>` is loaded (`complete && naturalWidth > 0`), checks its signed https origin/pathname against any oracle-permitted display/original/url rendition for the same `imageId` using the existing owner-scoped Service generation read (fresh signed URL in memory only), and checks `data-image-id` equals both the oracle read's and final generation's imageId. Service enqueues the display derivative asynchronously in the same Complete transaction, so the first read may only have original/url and a later read may add display at the same state_version; the original fallback the Client painted remains valid and both renditions are accepted, while a foreign origin, arbitrary pathname, unsupported thumb or unsigned URL is rejected and signed query strings are never compared. It asserts the Agent action stays `submitted` with the same `effect_id`, the accepted history messages and `view_checkpoint_id` equal the submitted snapshot (no new assistant message/checkpoint or model run), asserts no refund badge/claim, and asserts the page's own outcome GET count grows after reload and after a focus event while the direct Service Allow POST count stays 1. The happy path is deployed evidence; failure/unavailable copy, polling cadence, hidden stop, state_version ordering, historical branch, split retry and wardrobe no-polling are covered by Client-owned tests (the E2E offline pins also the DTO `effect_id` rule, poll-gate vocabulary and deterministic delayed-derivative helper regression), not claimed as deployed |
| Red result means | A release-gating product failure: the rendered card missing its states or notices, Allow not calling the Agent or not reaching `submitted`, the browser Service request not matching the frozen path/body/ordinary key, the browser not using its current owner bearer, a missing or duplicate generation/charge, the worker not reaching `Complete`, a reload/focus not re-reading the outcome or resending Allow, the completed result image missing from the same submitted card, the Agent action leaving `submitted` or losing its `effect_id`, a new message/checkpoint appearing from the outcome projection, or a refund badge/claim |

#### Garment preview success — real outfit and garment-list UI, result-gated collapse, responsive/a11y, reload and new device

| Field | Value |
| --- | --- |
| Declared title | `Checkpoint memory garment preview qualification @regression @full-stack` |
| Sub-scenario title | `shows real outfit and garment-list previews and collapses them only after the loaded result` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | Two real structured try-on proposals — a saved Outfit with five real uploaded garments and an explicit five-garment list in a different requested order — create new nonlegacy `vto.start` cards on the deployed tuple. The rendered `Proposed garments` region must show the accepted frozen order, captions and ordinal accessible names, real uploaded raster images loaded (`naturalWidth > 0`) from owner-signed URLs, no read-only selection/zoom/remove controls, no raw ids/URLs/object keys in visible text or accessibility attributes except the permitted transient `src` (non-visible `data-*` hooks carry the accepted ids), and no signed URL in localStorage/sessionStorage/IndexedDB/CacheStorage. Before Allow originals are expanded; during the real generation's `Pending`/`Processing` and `Complete`-before-bytes-load they remain expanded; only after the real Complete result `<img>` actually loads do they default-collapse behind one native `Show proposed garments (N)` disclosure with `aria-expanded`, a stable `aria-controls` target that remains in the DOM while hidden, hidden tiles out of the accessibility tree, visible focus/keyboard Enter expansion, one polite live status, and no hidden preview URL signing after collapse. A same-result refresh preserves manual expansion without re-signing; a newer real response `state_version` resets to default collapsed; reload/new page/new logged-in BrowserContext re-read outcomes with originals visible before collapsed-after-load. |
| Current caller | The `full` operation of the protected gate entry through the release-gating `@regression` selection. Later authorized tuple only; this change was not dispatched/run |
| Assertion boundary | Deployed Client Stylist layer with real uploaded PNGs and real owner-signed `POST /images/urls` responses; deployed Agent model structured-proposal/card path; deployed Service and real SQS VTO worker for both Allow generations. No Client harness, synthetic SVG or mocked preview image. Playwright route interception is limited to bumping `state_version` on one real fetched outcome response to exercise deterministic new-result reset (real imageId/signed URL/generation remain). The five-entry outfit/order, five-item requested-order, one-entry phone layout, widths, long name, focus/keyboard, storage scan, reload/new page/new context are exercised here. |
| Actual operation | Uploads five real garments through the real Client wardrobe flow and waits auto-tagging `ready`, renames them to distinct names (one long name), saves one five-member Outfit and reads `GET /outfits` order; sends the outfit sentence through the real composer and waits the accepted `vto.start`; reloads and checks preview DOM/sources/one `/images/urls` batch, widths 1024×768/390×844/320×568 (5/3/2 columns), no overflow/4:5 frames, storage scan; clicks real Allow, observes real Pending/Processing with originals shown, holds the real result-image GET until bytes are released, confirms Complete-but-not-loaded remains expanded, then loaded->default collapsed disclosure with hidden DOM target/a11y; focuses/keyboard-expands, same-result focus refresh preserves manual expand and zero preview re-sign; bumps real response version to reset collapsed; then sends an explicit five-garment list in requested order through the model and repeats preview/width/Allow/load/collapse checks; reloads with both outcome GETs held (originals visible while loading), releases and sees both collapse after real load; opens a new same-context page and a fresh logged-in BrowserContext, each resolves both then collapses only after real loaded result; scans persistent storage and visible/accessibility text throughout; reads credits/generations and final immutable preview |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Candidate, added in #563 Acceptance rework. Unrun in Development and not dispatched by this PR; requires the later authorized full E2E on the accepted Client/Agent/Service tuple. Existing #559 candidate scenarios, DTO/parser offline pins and Client-owned tests are preserved; Client mocked/synthetic-image tests are supplemental, not deployed qualification |
| Command | `pnpm test:regression`, and `pnpm test` |
| Default trigger | The `full` operation of the gate entry |
| Cost | One leased identity, five uploaded garments with five paid auto-tagging tasks, one saved five-member Outfit, two real model turns, two paid VTO generations, two result images/derivatives; `retries: 0` |
| Side effects | Five wardrobe items/objects, one Outfit, two VTO generations and results, provider spend, two daily credit debits, the attempt's Agent checkpoint state, and one Cognito identity |
| Evidence level | Release gate only when the complete selection and pre/post identity checks pass; local Development validation is static only and this PR is unrun on a deployed tuple |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: bind the attempt's local cleanup declaration before the first paid step, capture all five `wardrobe_item`s, the `outfit`, and both `outfit_generation`s as created; wait for both captured generations to leave `Pending`/`Processing` inside `AGENT_CARD_WAIT_MS`, best-effort capture all Service effects, then finalize in `afterEach` with the attempt's own authorization. The worker-lease fixture deletes the captured Cognito identity and releases the pool address |
| Verification rationale | The browser's own accepted history supplies the nonlegacy `vto.start` with optional preview; assertions consume the accepted DTO preview as the frozen oracle but are made against actual rendered DOM (`data-slot` roles, tile order, aria-label/alt, captions, 4:5 geometry, computed `objectFit`, `complete && naturalWidth > 0`) on real uploaded images. A fresh owner-scoped `POST /images/urls` checks each painted `src` pathname is a returned rendition of the frozen image_id (never signed query equality); no synthetic bytes. The `Proposed garments` region and every `img` are plain noninteractive elements; no chooser/selection/zoom controls. Persistent storage is actually enumerated (localStorage/sessionStorage, IndexedDB object stores, CacheStorage requests/body text) for signed URLs, signature values and object-path tokens. `page.on('request')` counts browser `/images/urls` batches: one batch per expanded mount, none on focus while valid, none after default collapse, none from manual Show/same-result refresh. Real result bytes are held with `page.route` (only the real signed object request) to prove collapse is load-gated; reload/outcome GET hold proves originals show before Complete settles. The one route-mutated response only increases real `state_version` for new-result reset; real Client/Agent/Service and real generation do the rest. Local `pnpm test:core` / `check` validate source only, never this deployed claim |
| Red result means | A release-gating product failure on the accepted #563 tuple: missing/wrong-order preview strip, wrong captions or ordinal accessible names, missing/unloaded image, unsigned/non-owner image path, raw id/URL/object-key leak in visible text/accessibility attributes, signed URL in persistent storage, wrong columns/overlap/overflow at the three widths, chooser controls, disclosure before actual load, missing hidden aria-controls target, collapsed tiles still in a11y tree, lost keyboard focus, manual expansion reset by same-result refresh or not reset by a new version, reload/new page/new context not showing originals before result or not collapsing after load, hidden preview `/images/urls` signing after collapse, or extra/missing charge/generation |

#### Garment preview failure coverage — route-controlled Failed/404/503/Complete-without-URL and broken result image

| Field | Value |
| --- | --- |
| Declared title | `Checkpoint memory garment preview qualification @regression @full-stack` |
| Sub-scenario title | `keeps garment previews expanded for route-controlled outcome failures, unavailable states and a broken result image` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | A real one-garment uploaded outfit proposal exercises the one-entry responsive strip and then the real Allow path. The browser's outcome GETs are deterministically route-controlled to return `Failed`, 404 `not_found`, 503 temporary-unavailable, Complete with no result URL, and a newer Complete whose result URL fails to load; the real Service generation still runs/completes in the background and is read directly. For every state the originals remain visible (or are restored after a previously loaded Complete collapsed), the existing safe Client copy is shown (`could not be completed`, `no longer available`, temporarily unavailable, complete-but-image-unavailable), no refund claim appears, no collapse disclosure is present, and hidden preview signing does not reoccur. |
| Current caller | The `full` operation of the protected gate entry through the release-gating `@regression` selection. Later authorized tuple only; not dispatched/run by this change |
| Assertion boundary | Deployed Client/Agent/Service with real uploaded garment, real previews from owner-signed `POST /images/urls`, real Allow and real worker generation. Playwright `page.route` directly synthesizes only the browser's `GET /vto/generations/{generation_id}` responses (Failed/404/503/Complete variations) and aborts the deliberately broken `signed.invalid` result URL with 404; this is deterministic state injection against the deployed Client/Agent, not a claim that Service naturally produced those failures. Real Complete success before the broken-image check uses the real outcome and real image bytes. No Client harness/synthetic SVG is used. |
| Actual operation | Uploads one real garment, renames it, saves one Outfit, sends the real outfit sentence via the composer and waits the accepted `vto.start`; runs the one-entry preview at 1024/390/320 widths (4:5, no overflow, accessible name/alt/order, storage scan) and a real Allow; installs the outcome route before Allow, sees route-controlled Failed with preview expanded and safe copy; changes mode and reloads for 404, 503, Complete-without-URL; waits the real worker generation Complete directly and uses its raw Complete body; restores the real outcome, sees the real result load and default-collapse; reinstates a higher-version Complete with a broken result URL and a focus re-read, sees the originals restored, safe Complete-image-unavailable copy, no disclosure/refund, and no new preview `/images/urls` request |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Candidate, added in #563 Acceptance rework. Unrun in Development and not dispatched by this PR. Requires the later authorized full E2E. The route-controlled states are a test oracle only and do not claim deployed Service failure behaviour |
| Command | `pnpm test:regression`, and `pnpm test` |
| Default trigger | The `full` operation of the gate entry |
| Cost | One leased identity, one uploaded garment and one paid auto-tagging task, one saved Outfit, one real model turn, one paid VTO generation (the real worker still completes); `retries: 0` |
| Side effects | One wardrobe item/object, one Outfit, one VTO generation/result, provider spend, one daily credit debit, the attempt's Agent checkpoint state, and one Cognito identity |
| Evidence level | Release gate only when the complete selection and pre/post identity checks pass; local Development validation is static only and this PR is unrun on a deployed tuple |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: bind the attempt's local cleanup declaration before the first paid step, capture the uploaded `wardrobe_item`, the saved `outfit` and the real `outfit_generation`, wait for the generation to leave `Pending`/`Processing` inside `AGENT_CARD_WAIT_MS` even though the Client routedly displays failures, best-effort capture all Service effects, then finalize in `afterEach` with the attempt's own authorization. The worker-lease fixture deletes the captured identity and releases the pool address |
| Verification rationale | The real one-entry preview is painted from the owner-signed upload and real raster bytes before the route is installed. The Agent card stays `submitted`/immutable; the assertion is on the Client's read-time outcome projection only. Playwright route fulfills carry CORS and the exact existing `VtoStatusResponse`-compatible fields; 404/503 use the configured Client mapping; `Failed` and Complete-without-URL retain expanded previews with no disclosure, and the broken newer Complete after a real loaded/collapsed result forces `onError`, removes the result image, restores expanded originals and shows only the fixed safe complete-unavailable copy. Refund text is absent in each state. The real `GET` generation is read through `APIRequestContext` (not page route), must reach `Complete`, one generation and one credit exist, and preview requests stay at the last count with no re-sign on the cached restoration. This is deterministic route-controlled-client coverage plus a real Allow/worker outcome; not a live Service failure reproduction |
| Red result means | A release-gating #563 product failure: previews disappear or become actionable while Failed/404/503/Complete-without-URL/broken image is shown, wrong/unsafe copy or a refund claim appears, a disclosure appears without a loaded result, the broken result leaves originals hidden, preview images re-sign when originals are restored from cache, Agent state changes, or the real generation/credit totals are wrong; a route fixture that omits required CORS/fields is an E2E harness failure, not a product failure |

## Retired scenarios

A retired scenario keeps its record here because the policy treats retirement as a caller and
lifecycle decision with a recorded rationale, not as a test-count change. Its source stays in
Git history and its original acceptance evidence stays in the immutable run artifacts.

| Scenario | Retired | Reason | Replacement coverage |
| --- | --- | --- | --- |
| `tests/auth.spec.ts` — Optional public registration, `@regression @full-stack` | [#213](https://github.com/git-malu/AnyWear/issues/213), 2026-10-23 | Beta registration is gated by the exact tester allowlist in the Cognito `PreSignUp` trigger; public self-registration is no longer a product surface, so there is no "registration open" state for the scenario to observe. It never ran: it required `E2E_PUBLIC_REGISTRATION_OPEN=true`, which no workflow set, and that variable is removed with it. | The deployed suite proves a leased allowlisted pool identity signs in and binds its profile through the real identity boundary (`tests/auth-startup.spec.ts`, `tests/worker-smoke.spec.ts`), and `scripts/beta-admission-eligibility.mjs` refuses before any account exists unless every pool address this run can lease is on the exact allowlist. A refusal for an unlisted address is proven by the Service's `PreSignUp` tests against the deployed policy, not by a deployed E2E scenario, because this repository cannot hold an unlisted account in Beta. |
| `tests/agent-chat.spec.ts` — the sixteen #528/#529/#549 AG-UI, run-journal, approval-interrupt/resume and `thread_nodes` tree scenes (approval, killed agent task, refused tool call, Deny wording, no-match, contaminated history, bidirectional images, delegated task-card reply, Stop, native Edit, native Reload, parked-approval Reload, cross-context sessions, named older Outfit, in-card selection revision, clarification/refusal) | [#554](https://github.com/anywear-ai/AnyWear/issues/554), clean-room Option S cutover | ADR-0057 and the Clean-Room Option S contract remove the old chat representations and their public wire: `chat.runs`/`chat.events`/`chat.approvals`/`chat.thread_nodes` and the checkpointer are dropped in Agent schema 7, AG-UI and event replay are removed from the Client, and graph resume, interrupt-approval, per-run labels and in-place selection revision are not part of the target. Keeping any of those scenes would assert a removed surface. | Five Option S scenarios in the same file replace them: durable messages with Edit/Reload/Retry/Stop and the default head; Allow + real worker receipt + duplicate Allow; Deny + Change selection as a new `selection_choice` user message + new action ids; conversation delete retiring the open proposal with cleanup receipts and list-label precedence; and cancel-after-Allow refund at most once. The preserved auth, tenant, deletion, credits/VTO/SQS/refund and floor-refusal checks remain in `tests/rejection-contract.spec.ts`, `tests/account-deletion.spec.ts` and `tests/vto.spec.ts`. Deterministic Agent/Service PostgreSQL race and Client real-runtime cases stay in their own repositories. **Later cancellation:** the #529 Change selection chooser was cancelled and deleted; no `selection_choice` part or `try_on_selection` capability remains. |
| `tests/agent-chat.spec.ts` — the five #554 Option S scenarios (durable messages with Edit/Reload/Retry/Stop; Service-owned Allow + real worker; Deny and Change selection; conversation delete with open proposal; cancel after Allow) | [#559](https://github.com/anywear-ai/AnyWear/issues/559), 2026-12-26 | ADR-0059 and the checkpoint-memory contract supersede the clean-room Option S direction: `chat.messages`, `service_actions`, `/chat/actions/**`, the Service action gate/approval id/expiry, the `durable-messages-v1` capability and the old `/chat/threads/{id}/messages` read are removed or replaced. Keeping any Option S scene would assert a removed cross-repository surface. | Ten candidate #559 checkpoint-memory scenarios plus two candidate #563 garment-preview scenarios in the same file cover the exact current qualification tuple (see the Current qualification tuple section above) and refusals, conversation-scoped memory across turns/reload/retry (with an observable codeword recall), Edit/Reload branches and the accepted frontier, R-b owner-wide request keys and one active reply, Stop and explicit retry, deletion/tombstone with D1 limits, immutable Deny/concurrent card transitions, Allow through the frozen direct Service request with ordinary seven-day idempotency only (API-executed and real Client Allow click), the Client runtime reload/phone viewport, and real outfit/garment-list preview DOM/lifecycle/a11y plus route-controlled failure states. Deterministic Agent PostgreSQL/summarization/import and Service recovery/refund cases stay in their owning repositories; the E2E candidates do not claim those or the approved Option A DB-role waiver's DML-only separation. **Later cancellation:** the #529 Change selection chooser was cancelled and deleted; no `selection_choice` part or `try_on_selection` capability remains. |

## Admission rule

The [testing policy
admission rule](https://github.com/anywear-ai/AnyWear-Meta/blob/main/operations/test/test-governance.md)
governs whether a new deployed scenario is admitted, and this document does not restate it:
the policy is its single normative statement, so that a reader has one wording to rely on
rather than two that can drift apart.

What this repository adds is the local procedure a candidate follows once the policy admits
it, because a scenario's verdict follows from the invocation that selects it:

1. Declare the invocation tag on the `test.describe` title, and give the scenario a
   section in this document that applies the policy's inventory-row fields.
   `tests/scenario-declarations.test.mjs` fails the offline check if a spec and this
   document disagree.
2. Tag a release-gating scenario `@regression` and every cross-repository scenario
   `@full-stack`. A deployed scenario is in the release gate only through the
   `@regression` tag the gate's positive `--grep` selection matches.
3. Record the cleanup contract. A scenario that creates no business resource declares that
   in its own attempt record; an absent declaration is not a declaration.
4. Satisfy the offline `pnpm check` gate before the scenario enters any deployed
   invocation.

## Related documents

- [README](../README.md) — commands, execution policy and the CI model
- [AGENTS.md](../AGENTS.md) — repository ownership and stage rules
