# Scenario inventory

This inventory is the per-scenario classification the [testing principles and execution
policy](https://github.com/anywear-ai/AnyWear-Meta/blob/main/architecture/operations/test/test_governance.md)
requires in place of tags alone. It records, for every tracked deployed scenario, the
governance class that policy defines, the claim it asserts, the invocation that selects
it, the cleanup contract that disposes of what it creates, and the verdict a red result
carries.

The policy owns the classes, the tag vocabulary, the scenario admission rule and the
evidence levels. This document owns which class each scenario here is, and what its
result means. Where the two could disagree, the policy governs and this document is
wrong.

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
| Cleanup contract | `DirectTeardown` against the attempt's own `run_scope`/`test_scope`: register before the first business side effect, bind the owner subject, capture the created `wardrobe_item`, `base_photo`, `outfit` and `outfit_generation` as they are created, then call `finalize` with the attempt's own authorization — the only terminal entry point. `finalize` deletes the captured refs in schema order, reads every one of them back (one routed `GET` per reference with a read route, and at most one authenticated `GET /vto/base-photos` covering the captured base photos), and only then writes the single acknowledgement, so the record is computed from the per-reference dispositions `removed | already_absent | absent_unattributed | present | unverified` and only `present`/`unverified` withhold `passed`. Absence decides; a delete `404` is recorded as `already_absent`, never as a deletion. The same `finalize` closes the declaration with a `passed` acknowledgement when nothing was captured, and with a `failed`, quarantined one when the attempt holds no bearer token. Independently of the product assertion, a teardown that is not `passed` retains the scope and fails a separate gate. The worker-lease fixture then deletes the Cognito identity and releases the lease |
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
| Cleanup contract | The same `DirectTeardown` contract the file's other scenarios declare, against this attempt's own `run_scope`/`test_scope`: register before the first business side effect, bind the owner subject, capture the created `wardrobe_item`, `base_photo`, `outfit` and both `outfit_generation` rows as they are created, then call `finalize` with the attempt's own authorization — the only terminal entry point, which deletes in schema order, reads every reference back and only then writes the single acknowledgement. A teardown that is not `passed` retains the scope and fails a separate gate, and the worker-lease fixture then deletes the Cognito identity and releases the lease |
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
| Cleanup contract | The same `DirectTeardown` contract the file's other scenarios declare, against this attempt's own `run_scope`/`test_scope`: register before the first business side effect, bind the owner subject, capture the created `wardrobe_item` and `outfit` as they are created, then call `finalize` with the attempt's own authorization — the only terminal entry point, which deletes in schema order (the outfit before the item that its members reference), reads both references back and only then writes the single acknowledgement. A teardown that is not `passed` retains the scope and fails a separate gate, and the worker-lease fixture then deletes the Cognito identity and releases the lease |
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
| Cleanup contract | `DirectTeardown` against the attempt's own `run_scope`/`test_scope`: register before the first business side effect, bind the owner subject, capture every created `wardrobe_item` as it is confirmed, then call `finalize` with the attempt's own authorization — the only terminal entry point. `finalize` deletes the captured items in schema order, reads each one back with a routed `GET` before writing the single acknowledgement, and computes the record from the per-reference dispositions `removed | already_absent | absent_unattributed | present | unverified`, of which only `present`/`unverified` withhold `passed`; a delete `404` is `already_absent`, never a deletion. The scenarios issue no read-back of their own: the proof precedes the record inside the one call, which also closes the empty-capture and no-token cases. A teardown that is not `passed` retains the scope and fails a separate gate. The worker-lease fixture then deletes the Cognito identity and releases the lease |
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
| Intent | After the clean-room Option S cutover the single reviewed floor is 26. The deployed Service enforces it on the ordinary request path: a Client below the floor (25), a headerless request and a malformed header are refused with HTTP 400 `CLIENT_VERSION_UNSUPPORTED` carrying the floor and the parsed header value, a Client at the floor reaches the bearer middleware, and `/health` stays reachable below the floor. The second scenario proves the same floor on the Service `/chat/actions/**` routes (register, read, activate, decision, cancel, retire-conversation, open-summaries) at the global middleware; the sole preserved exemption is the #517 owner-scoped bearer-only Agent `GET /chat/deletions` cleanup receipt read, which has no version floor and returns exactly 401 without a token at any version, and the Agent `/chat/health` stays a public read reporting `chat_protocol: 'durable-messages-v1'`, `schema_version: 7` and minimum_client_version 26. The Agent's own stateful `/chat/**` floor gate is proved with a valid owner bearer in the first `tests/agent-chat.spec.ts` scenario (the Agent authenticates before its chat handlers, so an anonymous probe answers 401 and proves nothing about the version gate) |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Deployed Service and Agent HTTP contract only: no Client UI, no identity and no provider call. It proves the Service's pre-auth version gate, the Agent's public health read and its bearer-only deletion-receipt exemption; it does not prove an authenticated handler |
| Actual operation | Reads `E2E_SERVICE_URL`, reads the live floor from the Service's own `/health` and asserts it is 26 and equals `minimum-supported-client.json`, then issues unauthenticated probes to `GET /users/me` below/at/above the floor, headerless and malformed. The second test issues below-floor (25) probes to every Service `/chat/actions/**` route (the Service gate runs before auth and answers the typed 400), a below-floor/headerless/at-floor probe to the Agent bearer-only `GET /chat/deletions` (expects 401, never the typed version refusal) and a below-floor `GET /chat/health` (expects 200, durable-messages-v1 and the same floor) |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It replaces the deleted oldest-Client leg (#256): the floor is proven through the rejection contract instead of by building and running an old Client; #554 raises the floor from 21 to 26 and adds the Agent chat and Service action route gates with their preserved deletion-receipt exemption |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | No identity, no uploaded object and no provider spend; a bounded set of read-only unauthenticated HTTP probes per attempt |
| Side effects | None: read-only probes against the deployed Service and Agent |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass |
| Disposition | Retain |
| Cleanup contract | None to perform: the bare Playwright `request` fixture creates no Cognito identity, no Service row and no cloud resource, so the scenario registers no teardown and deletes nothing |
| Verification rationale | The contract is the Service and Agent middleware behaviour and can only be proven against the deployed floor. The live floor is read in the test body, and a floor below 1 refuses clearly rather than skipping, because `floor - 1` cannot be derived otherwise; a live floor other than 26 fails by name because the Option S cutover has exactly one target floor. The refusal body is read from both the Service `details` envelope and the Agent's flat shape so the legacy Service contract and the contract's Agent shape are both honoured. `playwright test --list` loads the spec with no E2E environment, so no environment variable is read at module scope |
| Red result means | A release-gating product failure in the Service or Agent Client-version gate: it admits a Client below 26 on the Service business path, refuses one at the floor, gate-refuses the preserved bearer-only `GET /chat/deletions` receipt read, misses a Service `/chat/actions/**` route, omits `chat_protocol` from `/chat/health`, or states a Service floor the committed 26 manifest does not match. (The Agent stateful-route floor refusal is red in the first `agent-chat` scenario.) A live floor below 1 is a fail-closed precondition refusal of the deployed configuration, not a product result |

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

This file declares five deployed scenarios for the clean-room Option S chat surface
([ADR-0057](https://github.com/anywear-ai/AnyWear-Meta/blob/main/architecture/ADR/0057-clean-room-s-durable-chat-messages-and-service-actions.md),
[Stylist Chat Clean-Room Option S contract](https://github.com/anywear-ai/AnyWear-Meta/blob/main/architecture/backend/fr-design/domain-and-workflow/stylist-chat-clean-room-s-contract.md)).
Every scenario enters the Stylist through the fixed floating `Ask Stylist` launcher on a
signed-in Workbench route: the app-shell layer opens over the unchanged Workbench without
changing the URL or history. The layer is the official assistant-ui external-store runtime
over ordinary Agent REST and SSE — there is no AG-UI transport, run id, event journal,
checkpoint, thread tree, graph approval or event replay. `GET /chat/capabilities` must
return the exact Option S JSON: `chat_protocol: 'durable-messages-v1'`,
`min_client_version: 26`, `durable_messages: {version: 1, min_client_version: 26}`,
`conversations: {version: 1, enabled: true}`, `try_on_selection`, the existing
`image_input`/`image_output` objects, and none of the retired `native_thread_tree`,
`edit`, `retry` or `revision_cursor` members. Every direct Agent request presents the
durable-message floor resolved from the capability at the live Client's compiled version
(26 after this cutover); direct Service requests present the reviewed
`minimum-supported-client.json` floor, also 26. `GET /chat/health` reports
`chat_protocol: 'durable-messages-v1'` and `schema_version: 7`; the Agent `chat` schema is
7 with three tables (`conversations`, `messages`, `reply_attempts`) and the Service adds
migration 0041 (`service_actions`, effect links and the `wardrobe_add` task type).

Visible history is `chat.messages`: every `MessageView` carries a stable `message_id`, a
`parent_id` (all branches, including siblings, are returned by the snapshot-paged
`GET /chat/threads/{threadId}/messages` read), a six-value assistant `status`, visible
`parts` (text, image reference, `selection_choice`, `task_card`, `action`) and a `version`.
Edit inserts a new user sibling under the edited message's parent; Reload/Retry inserts a
new assistant sibling under the same user; neither updates the old row and the old branch
remains readable. `default_head_id` is the server default head a document reload restores;
branch selection is Client-local state. Admissions use an explicit `parent_id`, `parts`
and an `Idempotency-Key`: the same key and body returns the original `AdmissionReceipt`
with `duplicate: true` after any terminal status, the same key with a different body is
`409 idempotency_conflict`, and a competing send while a reply is pending/running is
`409 reply_active`. The reply stream is `event: snapshot|update|done` carrying a full
`ReplyView`; it has no event `id` and no replay, and a stream opened on a terminal reply is
one `done` snapshot.

The model is read-only. A successful reply may commit one `action` reference part
(`action_id`, `approval_id`, `kind`) to a Service-owned `service_actions` row. Service
first creates it `registered`; only the Agent's post-commit activation makes it
`proposed`, and the Client may repair a lost activation by reading the containing message
on an owner-authenticated history read. `GET /chat/actions/{id}` is the card's authority:
selection, cost, expiry, outcome, receipt and refund come from Service, never from the
message part. `Allow`/`Deny` and `Change selection` are accessible controls on the
rendered card; Allow and Deny call `POST /chat/actions/{id}/decision` directly and never
resume the Agent. A changed selection is a new visible user message with a
`selection_choice` part, parented under the card's assistant message: Service retires the
conversation's proposed gate with reason `selection_change`, the old card becomes
`cancelled`/`superseded_by_selection_change` and cannot execute, and the new reply
registers a new immutable action with a new `action_id`/`approval_id` and a higher
`gate_seq`. Owner actions are compared on the integer `gate_seq`; `registered` rows are
never actionable and never appear in `POST /chat/actions/open-summaries`.

All five scenarios carry `@regression @full-stack`, declare `retries: 0`, run in one
serial file, and lease one worker-pool identity through `useAgentChatAttempt()`:
`DirectTeardown` is registered before the first business side effect, the owner subject is
bound after sign-in, every created `wardrobe_item`, `outfit` and `outfit_generation` is
captured as created (with a best-effort capture of every Service effect before teardown),
and `finalize` is the only terminal entry point. A failed teardown retains the scope and
fails separately; the worker-lease fixture deletes the captured Cognito identity and
releases the pool address. The scenarios upload only a wardrobe garment through the real
Client flow (a paid auto-tagging task) and seed one saved Outfit through the unchanged
Fitting Room save path; a real model turn then proposes the try-on action. The scenarios
do not mock the Client, Service or Agent boundaries.

#### Durable messages — send, Edit, Reload/Retry, Stop and the server default head

| Field | Value |
| --- | --- |
| Declared title | `Durable messages branch, stop and retry over REST and SSE @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | After the Option S cutover a fresh conversation is created implicitly by the first admitted `POST /chat/threads/{threadId}/messages`; the user row and pending assistant placeholder are parent-linked and the reply reaches a terminal `MessageView` through the `snapshot/update/done` SSE stream with no event id or replay. A duplicate `Idempotency-Key`/body returns the same receipt after terminal and inserts nothing; the same key with a different body is `409 idempotency_conflict`. Edit creates a new user sibling under the edited user's parent with a new reply id, keeping the old user and reply rows unchanged; Reload creates a new assistant sibling under the same user with a new reply id. The server `default_head_id` is the newest branch head and a preserved Workbench reload restores the edited prompt on that default path. Stop answers a terminal or in-flight reply, a cancelled reply carries `error_code: 'stopped'`, a second Stop is an idempotent 200, and Retry (Reload on the assistant target) creates a new assistant message and reply id while the old terminal reply stays readable. The Scenario also proves the exact Option S capability object, the durable-message floor 26 at the live Client version, `chat_protocol: 'durable-messages-v1'` on `/chat/health`, and that the retired `POST /chat`, `/chat/approvals`, `/chat/runs/{id}/events`, `/chat/runs/{id}/cancel`, the selection-revision route and `/chat/threads/{id}/tree` all answer the flat `404 {"error":"not_found"}` to a floor-valid owner bearer. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer over the Workbench (official assistant-ui external-store Thread composer with its `Message input`/`Send message` controls), the deployed Agent's public REST message, reply, capability and health shapes, and the independent `/chat/health` identity. No Client, Service or Agent implementation module is imported |
| Actual operation | Lease one identity, sign in, summon the layer, read and validate the exact capability object and the Agent health protocol, probe the six retired Agent routes with a floor-valid bearer for flat 404, then send one prompt through the real composer. Read the `AdmissionReceipt` from the browser's own `POST` (idempotency key, explicit `parent_id: null`, text `parts`), poll `GET /chat/replies/{replyId}` to terminal, read its already-terminal SSE stream as one `done` event, page `GET /chat/threads/{id}/messages` for the two linked rows and `default_head_id`, replay the duplicate admission with the same key and body, probe the same key with a different body, call Edit (new user sibling), Reload (new assistant sibling) and read the whole tree again after each, reload the Workbench document and re-summon to restore the server default head, send a Stop candidate via the composer and open its reply SSE stream while it is live, observe its first nonterminal `snapshot`, `POST .../stop` and observe the version-bump `update` and terminal `done` (or the single `done` if it was already terminal), read the terminal state and the idempotent second Stop, then Reload the assistant target as Retry and assert the new sibling and reply id |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. Replaces the retired Option A native-tree/AG-UI Edit/Reload/Stop scenes for #554 |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity, one real model turn per admitted send/edit/reload/retry, no paid VTO or auto-tagging provider call (text-only advice), no uploaded object |
| Side effects | The attempt's Agent chat rows (conversation, user and assistant messages, reply attempts), one Cognito identity, and the bounded reply work; no Service action is created |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only (`pnpm lint`, `pnpm typecheck`, `pnpm test:list`, offline `test:core`, `git diff --check`); the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: register before the first business side effect, bind the owner subject, capture nothing unless a Service effect appears (best effort), then `finalize` in `afterEach` with the attempt's own authorization — schema-order deletes where applicable, read-backs, one acknowledgement. The conversation itself is not separately deleted by teardown (the Agent chat rows are the attempt's own account state and the preserved deletion route is owned by the delete scenario); the worker-lease fixture deletes the captured Cognito identity and releases the pool address. A failed teardown retains the scope and fails separately |
| Verification rationale | Every message assertion uses the Agent's published `MessageView`/`ReplyView`/`AdmissionReceipt` fields and the browser's own admission request, not an internal database read. The duplicate `200` receipt and unchanged two-row tree prove idempotency after terminal; the conflict `409` proves the key is not reusable for a different body. Parent links are checked in the whole-tree page read; the old rows' versions stay unchanged across Edit/Reload (append-only). The Workbench reload's own `GET .../messages` response and rendered `Edited durable prompt` prove the server default head path and that the Client restores the newest branch path, not the edited-out one. The SSE bodies are parsed strictly: no `id`/`retry`, no `[DONE]`, and every `snapshot`/`update`/`done` event is a full `ReplyView` of the same reply message with a non-decreasing `version`. The already-terminal reply is the single `done` snapshot; the live Stop candidate stream is observed while open, requiring a nonterminal `snapshot` (or the single `done` if it had already terminalised), a newer terminal snapshot delivered as `update` after Stop's version bump, and a terminal `done` that ends the read. Stop accepts both a cancelled and an already-terminal outcome (Stop is best-effort and idempotent); every retry is a new sibling and reply id |
| Red result means | A release-gating product failure in durable messages or branching: a missing/incorrect capability or protocol, a retired route answering anything but flat 404, a duplicate admission inserting a second row or a conflicting body being accepted, an Edit/Reload mutating an old row or losing a branch, the default head not naming the newest assistant placeholder, the document reload not restoring the server default path, Stop not reaching a terminal reply / a cancelled reply without `stopped` / a second Stop not 200, or Retry reusing the old assistant/reply id. An Agent-health, identity or model-provider condition is refused or reported by name, never skipped |

#### Service action Allow — one VTO effect, the real worker, duplicate Allow inert

| Field | Value |
| --- | --- |
| Declared title | `Service-owned action Allow executes one try-on effect through the worker @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | With one saved Outfit, a real try-on turn produces a committed assistant `action` reference to a Service-owned `vto.start` action whose `GET /chat/actions/{id}` view is `proposed` with the owner-derived selection, `credit_cost: 1`, a positive `gate_seq`, an expiry, and an `open-summaries` list entry. Pressing the rendered card's `Allow` sends one direct `POST /chat/actions/{id}/decision` (no Agent call), charges exactly one daily credit and starts exactly one VTO generation. The real SQS worker completes it: the action becomes `succeeded`, its receipt carries `generation_id`, `outfit_id` and `image_id`, the generation is terminal `Complete`, the owner's generation list has exactly one new row and the daily credit balance is one lower. A duplicate Allow (same action/approval) answers `200` with the same `ActionView` and receipt and creates no second charge, generation or task. Deleting the conversation afterwards leaves the completed Service action, receipt, generation, image and charge readable and intact; only open actions are retired. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer over the Workbench (rendered Service action card with its accessible `Allow` control), the deployed Agent's durable-message action reference and admission, the deployed Service's own `GET /chat/actions/{id}`, `POST /chat/actions/open-summaries`, `POST /chat/actions/{id}/decision` and `/vto/generations`/`/users/me` reads with the real VTO provider and SQS worker in the path |
| Actual operation | Lease one identity, upload one garment through the real Client wardrobe flow and wait for auto-tagging `ready`, save one Outfit of exactly that member through the Fitting Room save path, summon the layer, send a try-on sentence naming the saved Outfit, read the `admission` receipt (201), poll the thread message tree for the assistant `action` part, read the Service action until `proposed` (reloading once if it is still `registered`, which is the Client's owner-request-driven activation repair), assert the open-summary entry, press the rendered `Allow`, read the Service decision response, wait for the real worker's `succeeded` action and generation receipt, compare the generation list and daily credits before/after, replay the Allow directly and re-read the same receipts, then delete the conversation and re-read the action, generation list and credits |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. Replaces the retired AG-UI interrupt/resume approval scene for #554 |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity, one uploaded garment and one paid auto-tagging task, one real model turn and one paid VTO generation per attempt. Not separately metered |
| Side effects | One wardrobe item and its uploaded object, one saved Outfit, one VTO generation and its result object, provider spend, one daily credit debit, the Agent chat rows and reply attempts, the Service `service_actions` row and its receipt, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only; the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: register before the first paid step, bind the owner subject, capture the uploaded `wardrobe_item` and the saved `outfit` as created, wait for the captured `outfit_generation` to leave `Pending`/`Processing` inside `AGENT_CARD_WAIT_MS`, capture any other Service generation/Outfit best-effort in `finally`, then `finalize` with the attempt's own authorization in `afterEach` — schema-order deletes, read-backs and one acknowledgement. A failed teardown retains the scope and fails separately; the worker-lease fixture deletes the captured identity and releases the pool address |
| Verification rationale | The action view, selection, cost and receipt come from Service's own owner-scoped API, not from the message reference (`action` carries IDs only). The browser's own decision request proves the card's Allow is a direct Service call; the Service action state machine is read independently before and after. The generation count delta (`+1`), the credit delta (`-1`) and the receipt's `generation_id`/`image_id` are the exactly-once proof; the duplicate Allow re-reads the same terminal row and the unchanged lists, which is the permanent-identity/seven-day-recycling protection observed at the boundary. Deleting the chat after success proves only `registered`/`proposed` actions retire and effects/receipts are preserved. `retries: 0` because the attempt spends paid tagging, a real model call and a generation |
| Red result means | A release-gating product failure: no proposed action and committed reference after the turn, a wrong selection/cost/`gate_seq`, Allow not going directly to Service, no credit debit or zero/multiple generations/charges after Allow, the action or generation never succeeding, a success without the receipt/generation image, a duplicate Allow creating a second effect or being refused, or deleting the chat removing the completed action/receipt/generation. Agent-health, identity, provider or model-routing conditions are refused by name, never skipped |

#### Deny and Change selection — new `selection_choice` user message, new action IDs, old gate closed

| Field | Value |
| --- | --- |
| Declared title | `Service-owned action Deny and Change selection replace the current gate @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | A proposed try-on action can be denied from its rendered Service card: `Deny` is a direct `POST /chat/actions/{id}/decision` answering `200`, the action becomes terminal `declined` with `decided_at`/`terminal_at`, and no VTO generation or credit movement exists. A further try-on turn registers a new proposed action with a new `action_id`, a new `approval_id` and a higher `gate_seq`, still without an effect. Pressing the preserved #529 `Change selection` chooser and choosing a garment in its `Garments` tab sends a **new user message** with one visible `selection_choice` part (`kind: 'vto.start'`, `payload: {wearable_item_ids: [garmentId]}`), parented under the card's assistant message, with a new admission/reply id. Service retires the conversation's previous proposed action before that admission: the old card becomes `cancelled` with `error_code: 'superseded_by_selection_change'`; a stale Allow of the old card answers `409 action_closed`; the new reply's action is a new immutable row with a new action/approval id, a higher `gate_seq` and a Service-derived `items` selection. Only the new gate exposes Allow; allowing it succeeds through the real VTO worker and creates exactly one new generation/charge. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer over the Workbench (rendered Service action card with `Deny` and `Change selection`, the #529 `StartVtoSelectionDialog` with its `Garments` chooser, `Update selection`), the deployed Agent's message/admission/reply reads and the deployed Service's `service_actions` routes and VTO/profile reads with the real worker in the path |
| Actual operation | Lease one identity, upload one garment through the real Client flow and wait for `ready`, save one Outfit of that member through the Fitting Room, summon the layer, send a try-on sentence naming the Outfit, read the proposed action and its committed `action` part, press `Deny` on the card, read the declined action and zero effects, send a second try-on turn and read the new proposed action, press `Change selection`, pick the garment in the `Garments` tab and submit `Update selection`, read the browser's new `POST /chat/threads/{id}/messages` admission and its `selection_choice` part, read the whole message tree to confirm the new user row and its parent, re-read the old action as cancelled, send a stale Allow, read the new proposed action/selection, press `Allow` on the only current card, and wait for the real worker's success receipt/generation and one credit debit |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. Replaces the retired #529 in-card selection-revision scene for #554 (the user-selected reduction: a changed selection is a new proposal, not an in-place revision) |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity, one uploaded garment and one paid auto-tagging task, one saved Outfit, three real model turns (Deny, second try-on, changed-selection reply) and one paid VTO generation per attempt. Not separately metered |
| Side effects | One wardrobe item and object, one saved Outfit, one VTO generation and result object, provider spend, one daily credit debit, the Agent conversations/messages/reply attempts, the Service `service_actions` rows (declined, cancelled, succeeded), and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only; the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` as in the Allow scenario: register before the first paid step, bind the owner subject, capture the `wardrobe_item` and `outfit` as created, wait for the captured `outfit_generation` to leave `Pending`/`Processing`, capture every Service effect best-effort in `finally`, then `finalize` in `afterEach` with schema-order deletes, read-backs and one acknowledgement. A failed teardown retains the scope and fails separately; the worker-lease fixture deletes the captured identity and releases the pool address |
| Verification rationale | Deny observes both the rendered control's direct Service decision response and the terminal `ActionView` with zero generation/credit deltas. For Change selection the browser's own admission request is the proof that the chooser sends a normal new user message with a `selection_choice` part (no revision route, no Service mutation of the payload/selection) and its explicit parent is the card's assistant message; the message tree read confirms the stored part. The old action's `cancelled`/`superseded_by_selection_change` and the stale Allow's `409 action_closed` prove the old card cannot execute; the new action's different `action_id`/`approval_id`, higher `gate_seq` and `selection.mode: 'items'` prove an immutable new gate. `expect(Allow).toHaveCount(1)` proves only the new card is actionable. `retries: 0` because the attempt spends real provider/model budget |
| Red result means | A release-gating product failure: Deny charging/dispatching, a second turn reusing the old action id or gate, Change selection sending a revision instead of a new `selection_choice` user message (or not parenting it under the card's message), the old action staying proposed/decidable, a stale Allow being accepted, the new action reusing an old id/approval or lower `gate_seq`/wrong selection, more than one Allow card being actionable, or the new Allow producing zero/multiple generations or charges. Agent-health, identity, provider or model-routing conditions are refused by name, never skipped |

#### Conversation delete — retire the open proposal, block a stale Allow, truthful cleanup receipts

| Field | Value |
| --- | --- |
| Declared title | `Conversation delete retires the open proposal and preserves effects cleanup and receipts @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | With a completed reply whose Service action is `proposed`, the conversation row shows the **Waiting for your approval** list label even though `ThreadSummary.latest_reply.status` is `complete` (a `proposed` action outranks the reply label; `open-summaries` returns the owner's unexpired proposed action). When the Client's `POST /chat/actions/open-summaries` read fails, the list never shows a false Waiting label — it falls back to the Agent reply label and recovers on the next successful list refresh. Deleting the conversation through the official row menu and confirmation Dialog answers `200` with the published `{thread_id, deleted: true, deleted_at, outcome: 'deleted', cleanup}` receipt: the conversation leaves the owner list, `GET /chat/threads/{id}`, its messages and the reply read all answer the flat `404 {"error":"not_found"}`, the open action is `cancelled` with `error_code: 'conversation_deleted'` and a stale Allow answers `409 action_closed`, with no generation or credit change. `GET /chat/deletions` returns only the owner's unresolved receipt with exactly `{thread_id, deleted_at, cleanup}` (no title/content/restore), pending is `pending_cleanup`/`failed`, `retryable` is true only for `failed`, `next_retry_at` is truthful; retry answers 200 for unresolved and 404 once complete. The retained non-restorable `Cleanup issues` footer reads that list: it shows unresolved receipts as `Deleted chat` with the matching `Cleanup pending`/`Cleanup scheduled`/`Cleanup failed` label, shows `Retry cleanup` only for a failed retryable receipt, offers no Restore, and completion removes the receipt from the unresolved list without restoring any chat. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer over the Workbench (conversation list `Chats`, its row label, the official row menu/confirmation Dialog and the `Cleanup issues` footer), the deployed Agent's threads/messages/replies/deletions routes and the deployed Service's `open-summaries`/action reads. The open-summaries fallback is a fault injection on that one Service read via Playwright `page.route` (503 JSON); every other request is the real Client/Service boundary |
| Actual operation | Lease one identity, upload one garment, save one Outfit, summon the layer, send a try-on sentence, read the proposed action and committed `action` part, read the conversation's `ThreadSummary` (latest reply complete) and reload the Workbench to read the fresh list and `open-summaries`; assert the `Waiting for your approval` label; then, with only `POST /chat/actions/open-summaries` answered `503`, reload and assert the conversation stays listed but Waiting is absent, remove the injection and assert the label returns on reload; press the row's `Chat actions for <title>` → `Delete` → the confirmation Dialog's `Delete chat`, read the browser's DELETE response and its cleanup receipt, then read the thread/messages/reply as flat 404, read the retired action and replay a stale Allow, list `GET /chat/deletions`, call the retry route, open the `Cleanup issues` footer and read its own `GET /chat/deletions` response and rendered receipt/label/Retry rules, assert no Restore control, then wait for the receipt to leave the unresolved list and re-read the retry 404 and the 404 conversation |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. Replaces the retired conversation-session/list/delete and #517 cleanup-footer Option A scenes for #554 |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity, one uploaded garment and one paid auto-tagging task, one saved Outfit, one real model turn; no VTO generation or credit movement |
| Side effects | One wardrobe item and object, one saved Outfit, the Agent conversation/messages/reply attempt and its logical tombstone plus bounded cleanup, one Service `service_actions` row transitioned to `cancelled`, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only; the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: register before the first paid step, bind the owner subject, capture the `wardrobe_item` and `outfit` as created, capture every Service effect best-effort in `finally`, then `finalize` in `afterEach` with the attempt's own authorization — schema-order deletes, read-backs, one acknowledgement. The conversation tombstone/cleanup is the product path under test and is left for the Agent's bounded sweeper; the attempt's account keeps only its own tombstoned chat row. A failed teardown retains the scope and fails separately; the worker-lease fixture deletes the captured identity and releases the pool address |
| Verification rationale | The list-label precedence is observed on the real list after a fresh owner list read and the Service's own `open-summaries` response; the failure case proves the Client does not claim Waiting without a successful open-action read. The DELETE response is the browser's own call and is parsed against the exact contract shape; `Object.keys(receipt)` proves the receipt read carries no title/content. Flat 404 on thread/messages/reply is read without any `retries`/`expectedStatus` shortcut. The stale Allow is a direct Service call after the retired view was read as `cancelled`/`conversation_deleted`. The cleanup footer is asserted only against the exact response the Client itself read (branching on whether the still-unresolved receipt is listed), never from a fabricated DOM state; cleanup completion is proven by the receipt leaving the unresolved list and the retry becoming 404, not by restored content. `retries: 0` because the attempt spends paid tagging and a real model turn |
| Red result means | A release-gating product failure: a complete reply with an open proposed action not showing Waiting (or showing Waiting when open-summaries failed), delete not retiring the proposed action or allowing the stale Allow, the deleted chat still readable/listable or restorable, the delete/cleanup receipt carrying content or fields outside `{thread_id, deleted_at, cleanup}`, retry allowed for a complete receipt or `retryable` true outside `failed`, the footer showing Retry cleanup for a non-failed receipt or a wrong cleanup label, or a receipt not leaving the list after its cleanup completes. Agent-health, identity, provider or environment conditions are refused or reported by name, never skipped |

#### Cancel after Allow — the Service refunds at most once or the worker success stands

| Field | Value |
| --- | --- |
| Declared title | `Service-owned action cancel after Allow refunds at most once @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | After an activated `vto.start` action is allowed (one daily credit charged in the confirm transaction and one generation/task/outbox created), an owner `POST /chat/actions/{id}/cancel` races the real SQS VTO worker. The action row lock makes one of exactly two outcomes true. If cancel wins, the response is `200` with the action `cancelled`, its refund becomes non-null with `amount: 1` and `refunded_at`, the owner's daily credits return to the pre-Allow balance, and the one created generation reaches terminal `Failed`. If the worker already committed a terminal outcome, cancel answers `409 action_terminal`: a success stands with `receipt.generation_id`, no refund, a `Complete` generation and the balance one credit lower, while a terminal worker failure refunds the charged credit once and leaves a `Failed` generation. Either way exactly one generation exists, the terminal action cannot be cancelled again (`409 action_terminal`), and no second charge/refund/effect is produced. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The deployed Agent's durable-message action reference and the deployed Service's `service_actions` decision/cancel/read routes, VTO generation list, real SQS VTO worker and credit ledger through `GET /users/me`. The card's Allow UI is covered by the Allow scenario; this scenario drives the same Service decision directly to race cancel deterministically at the Service boundary |
| Actual operation | Lease one identity, upload one garment through the real Client flow and wait for `ready`, save one Outfit, summon the layer, send a try-on sentence, wait for the proposed action and its committed reference, `POST /chat/actions/{id}/decision` with `allow`, assert the charged credit, immediately `POST /chat/actions/{id}/cancel`, then branch on the result: `200` → read `cancelled` and poll for the refund, assert credits restored and the one generation `Failed`; `409 action_terminal` → read the terminal success with receipt and no refund, assert the one generation `Complete` and the charge retained. In both branches read the generation list total (`baseline + 1`), repeat cancel and assert `409 action_terminal`, and read the final `ActionView` |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. New for #554: proves the contract's at-most-once refund and cancel/worker fence through the real worker and ledger. The deterministic cancel/worker interleavings and redelivery cases remain Service real-PostgreSQL integration coverage |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity, one uploaded garment with one paid auto-tagging task, one saved Outfit, one real model turn and one VTO generation per attempt. Not separately metered |
| Side effects | One wardrobe item/object, one saved Outfit, one VTO generation (provider work may continue after cancel; its result is never attached), provider spend, one `service_actions` row with its receipt/refund state, possibly one refunded credit, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only; the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: register before the first paid step, bind the owner subject, capture the `wardrobe_item` and `outfit` as created, capture the one `outfit_generation` from the Service list before any assertion about terminal state (and all Service effects best-effort in `finally`), wait for captured generations to leave `Pending`/`Processing` inside `AGENT_CARD_WAIT_MS`, then `finalize` in `afterEach` — schema-order deletes, read-backs, one acknowledgement. A failed teardown retains the scope and fails separately; the worker-lease fixture deletes the captured identity and releases the pool address |
| Verification rationale | The race is resolved by Service's own lock, so the scenario proves the invariant that holds whichever side wins instead of assuming timing: a cancel win must produce exactly `amount: 1` refund, restored credits and a `Failed` generation; a worker win must produce a success receipt with no refund, a `Complete` generation and the retained charge. `listGenerations.total === baseline + 1` in both branches plus the second cancel's `409 action_terminal` and the final `ActionView` prove at most one effect/charge/refund. The real SQS worker is the only task runner; no mock or direct task mutation is involved. `retries: 0` because the attempt spends paid provider/model budget |
| Red result means | A release-gating product failure: cancel of a charged VTO action not terminalising/refunding exactly once (or refunding with the wrong amount), credits not matching the terminal outcome, the generation not matching the action's terminal state, more than one generation, a cancelled action being cancelled again, or a worker success being overwritten/reopened by cancel. Agent-health, identity, provider or environment conditions are refused or reported by name, never skipped |


## Retired scenarios

A retired scenario keeps its record here because the policy treats retirement as a caller and
lifecycle decision with a recorded rationale, not as a test-count change. Its source stays in
Git history and its original acceptance evidence stays in the immutable run artifacts.

| Scenario | Retired | Reason | Replacement coverage |
| --- | --- | --- | --- |
| `tests/auth.spec.ts` — Optional public registration, `@regression @full-stack` | [#213](https://github.com/git-malu/AnyWear/issues/213), 2026-10-23 | Beta registration is gated by the exact tester allowlist in the Cognito `PreSignUp` trigger; public self-registration is no longer a product surface, so there is no "registration open" state for the scenario to observe. It never ran: it required `E2E_PUBLIC_REGISTRATION_OPEN=true`, which no workflow set, and that variable is removed with it. | The deployed suite proves a leased allowlisted pool identity signs in and binds its profile through the real identity boundary (`tests/auth-startup.spec.ts`, `tests/worker-smoke.spec.ts`), and `scripts/beta-admission-eligibility.mjs` refuses before any account exists unless every pool address this run can lease is on the exact allowlist. A refusal for an unlisted address is proven by the Service's `PreSignUp` tests against the deployed policy, not by a deployed E2E scenario, because this repository cannot hold an unlisted account in Beta. |
| `tests/agent-chat.spec.ts` — the sixteen #528/#529/#549 AG-UI, run-journal, approval-interrupt/resume and `thread_nodes` tree scenes (approval, killed agent task, refused tool call, Deny wording, no-match, contaminated history, bidirectional images, delegated task-card reply, Stop, native Edit, native Reload, parked-approval Reload, cross-context sessions, named older Outfit, in-card selection revision, clarification/refusal) | [#554](https://github.com/anywear-ai/AnyWear/issues/554), clean-room Option S cutover | ADR-0057 and the Clean-Room Option S contract remove the old chat representations and their public wire: `chat.runs`/`chat.events`/`chat.approvals`/`chat.thread_nodes` and the checkpointer are dropped in Agent schema 7, AG-UI and event replay are removed from the Client, and graph resume, interrupt-approval, per-run labels and in-place selection revision are not part of the target. Keeping any of those scenes would assert a removed surface. | Five Option S scenarios in the same file replace them: durable messages with Edit/Reload/Retry/Stop and the default head; Allow + real worker receipt + duplicate Allow; Deny + Change selection as a new `selection_choice` user message + new action ids; conversation delete retiring the open proposal with cleanup receipts and list-label precedence; and cancel-after-Allow refund at most once. The preserved auth, tenant, deletion, credits/VTO/SQS/refund and floor-refusal checks remain in `tests/rejection-contract.spec.ts`, `tests/account-deletion.spec.ts` and `tests/vto.spec.ts`. Deterministic Agent/Service PostgreSQL race and Client real-runtime cases stay in their own repositories. |

## Admission rule

The [testing policy
admission rule](https://github.com/anywear-ai/AnyWear-Meta/blob/main/architecture/operations/test/test_governance.md)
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
