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
| Intent | After the revised no-Service-DDL cutover the single reviewed floor is 27. The deployed Service enforces it before any business handler: a Client below the floor (26), a headerless request and a malformed header are refused with HTTP 400 `CLIENT_VERSION_UNSUPPORTED` carrying the floor and the parsed header value, a Client at the floor reaches the bearer middleware, and `/health` stays reachable below the floor. The Service reports schema boundary 34 (`minimum_schema_version` and `/readyz.schema_version`, never the recovered 35) and its published OpenAPI document has no `/chat/actions/**` path. Old Agent v7 binaries send Client 26 to their internal Service calls: the same global floor refuses `POST /vto/generations` and `POST /wardrobe/upload` before auth. The removed Service `/chat/actions/**` paths answer the ordinary 404 route-not-found envelope to a floor-valid Client and the global floor refusal to Client 26. The sole preserved exemption is the #517 owner-scoped bearer-only Agent `GET /chat/deletions` cleanup receipt read, which has no version floor and returns exactly 401 without a token at any version, and the Agent `/chat/health` stays a public read reporting `chat_protocol: 'durable-messages-v2'`, `schema_version: 8` and minimum_client_version 27. The Agent's own stateful `/chat/**` floor gate is proved with a valid owner bearer in the first `tests/agent-chat.spec.ts` scenario (the Agent authenticates before its chat handlers, so an anonymous probe answers 401 and proves nothing about the version gate) |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Deployed Service and Agent HTTP contract only: no Client UI, no identity and no provider call. It proves the Service's pre-auth version gate, schema-34 readiness/OpenAPI boundary, removed action routes, old-Agent-v7 Client-26 refusal and the Agent's public health read and bearer-only deletion-receipt exemption; it does not prove an authenticated handler |
| Actual operation | Reads `E2E_SERVICE_URL`, reads the live floor from the Service's own `/health` and asserts it is 27 and equals `minimum-supported-client.json`, asserts `minimum_schema_version` 34 and `/readyz` `schema_version` 34, then issues unauthenticated probes to `GET /users/me` below/at the floor, headerless and malformed and to `POST /vto/generations` and `POST /wardrobe/upload` at Client 26 and at the floor. It reads the Service OpenAPI document at the floor and asserts no path starts with `/chat/actions` while `/vto/generations`, `/wardrobe/upload`, `/wardrobe/adds/{add_id}`, `/wardrobe/adds/{add_id}/cancel` and `/vto/generations/{generation_id}/cancel` are present. The second test sends Client 26 and Client 27 requests to every removed Service `/chat/actions/**` path (400 typed refusal at 26; 404 `ROUTE_NOT_FOUND` at 27), a below-floor/headerless/at-floor probe to the Agent bearer-only `GET /chat/deletions` (expects 401, never the typed version refusal) and a below-floor `GET /chat/health` (expects 200, durable-messages-v2, schema_version 8 and the same floor) |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It replaces the deleted oldest-Client leg (#256): the floor is proven through the rejection contract instead of by building and running an old Client; #554 raises the floor from 26 to 27, records the Service schema-34/journal-41 no-DDL boundary observable over HTTP, and turns the old Service action-route gate into a removed-route 404 assertion while keeping the Agent deletion-receipt exemption |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | No identity, no uploaded object and no provider spend; a bounded set of read-only unauthenticated HTTP probes per attempt |
| Side effects | None: read-only probes against the deployed Service and Agent |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass |
| Disposition | Retain |
| Cleanup contract | None to perform: the bare Playwright `request` fixture creates no Cognito identity, no Service row and no cloud resource, so the scenario registers no teardown and deletes nothing |
| Verification rationale | The contract is the Service and Agent middleware behaviour and can only be proven against the deployed floor. The live floor is read in the test body, and a floor below 1 refuses clearly rather than skipping, because `floor - 1` cannot be derived otherwise; a live floor other than 27 fails by name because the revised cutover has exactly one target floor. The refusal body is read from both the Service `details` envelope and the Agent's flat shape so both published forms are honoured. `playwright test --list` loads the spec with no E2E environment, so no environment variable is read at module scope. The Service schema proof is the HTTP-visible boundary (health, readiness, OpenAPI); row-level schema 34/journal 41 and the absence of `service_actions`/both link columns are Service real-PostgreSQL CI evidence, because E2E holds no database credential |
| Red result means | A release-gating product failure in the Service or Agent Client-version gate: it admits a Client below 27 on the Service business path, refuses one at the floor, gate-refuses the preserved bearer-only `GET /chat/deletions` receipt read, still serves a `/chat/actions/**` route to a floor-valid Client (or a missing route does not answer the ordinary 404 envelope), omits `chat_protocol`/`schema_version` from `/chat/health`, reports a schema other than 34 over HTTP, publishes an action path in OpenAPI, or states a Service floor the committed 27 manifest does not match. (The Agent stateful-route floor refusal is red in the first `agent-chat` scenario.) A live floor below 1 is a fail-closed precondition refusal of the deployed configuration, not a product result |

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

This file declares six deployed scenarios for the revised no-Service-DDL chat surface
([ADR-0058](https://github.com/anywear-ai/AnyWear-Meta/blob/main/architecture/ADR/0058-clean-room-s-agent-owned-cards-without-service-ddl.md),
[Agent-Owned Action Cards Contract](https://github.com/anywear-ai/AnyWear-Meta/blob/main/architecture/backend/fr-design/domain-and-workflow/stylist-chat-agent-owned-cards-contract.md)).
Every scenario enters the Stylist through the fixed floating `Ask Stylist` launcher on a
signed-in Workbench route: the app-shell layer opens over the unchanged Workbench without
changing the URL or history. The layer is the official assistant-ui external-store runtime
over ordinary Agent REST and SSE — there is no AG-UI transport, run id, event journal,
checkpoint, thread tree, graph approval or event replay. `GET /chat/capabilities` must
return the exact protocol-v2 JSON: `chat_protocol: 'durable-messages-v2'`,
`min_client_version: 27`, `durable_messages: {version: 2, min_client_version: 27}`,
`conversations: {version: 2, enabled: true}`, `try_on_selection: {version: 2,
min_client_version: 27}`, the existing `image_input`/`image_output` objects, and none of the
retired `native_thread_tree`, `edit`, `retry` or `revision_cursor` members. A version-1
capability response is refused as not v2 by the E2E parser; the new Client's honest
unavailable state against an old Agent v7 (v1 capabilities) is Client unit coverage, because
E2E cannot run an old Agent binary. Every direct Agent request presents the
durable-message floor resolved from the capability at the live Client's compiled version
(27 after this cutover); direct Service requests present the reviewed
`minimum-supported-client.json` floor, also 27. `GET /chat/health` reports
`chat_protocol: 'durable-messages-v2'` and `schema_version: 8`; the Agent `chat` schema is
8 with exactly two tables (`conversations`, `messages`, no `reply_attempts`), and the
Service is the pre-#554 schema 34/journal 41 baseline with no `service_actions`, no
`service_action_id` column and no `/chat/actions/**` route. The Service schema-34 boundary
is asserted over HTTP in `tests/rejection-contract.spec.ts`; exact table/column and journal
counts are Service real-PostgreSQL CI evidence.

Visible history is `chat.messages`: every `MessageView` carries a stable `message_id`, a
`parent_id` (all branches, including siblings, are returned by the snapshot-paged
`GET /chat/threads/{threadId}/messages` read), a six-value assistant `status`, visible
`parts` (text, image reference, `selection_choice`, `task_card`, version-1 `action`,
`action_state`) and a `version`. There is no `reply_id`: the assistant message ID is the
reply identity, `ReplyView` is exactly `{conversation_id,message}`, `AdmissionReceipt` is
`{conversation_id,user_message_id,assistant_message_id,duplicate}` and
`ThreadSummary.latest_reply` is `{assistant_message_id,status,terminal}` derived from the
newest assistant message by `order_seq`. Edit inserts a new user sibling under the edited
message's parent; Reload/Retry inserts a new assistant sibling under the same user; neither
updates the old row and the old branch remains readable. `default_head_id` is the server
default head a document reload restores; branch selection is Client-local state. Admissions
use an explicit `parent_id`, `parts` and an `Idempotency-Key`: the same key and body returns
the original `AdmissionReceipt` with `duplicate: true` (looked up by owner/request_key
before the single-active-reply guard, so a duplicate during an active reply is not
`409 reply_active`), the same key with a different body is `409 idempotency_conflict`, and a
competing different send while a reply is pending/running is `409 reply_active`. The reply
stream is `event: snapshot|update|done` whose `data:` is the bare `MessageView` (no
`ReplyView` wrapper); it has no event `id` and no replay, and a stream opened on a terminal
reply is one `done` snapshot.

The model is read-only. A successful reply may commit one immutable version-1 `action` part
`{type:'action',version:1,action_id,kind,request,selection,credit_cost,created_at}` on the
final assistant message: `vto.start` with exactly one of `{outfit_id}` or ordered 1–5
`{wearable_item_ids}`, `credit_cost: 1`; or `wardrobe.add_item` with exactly
`{source_image_id}`, `credit_cost: 0`. The `selection` is the trusted Agent domain's frozen
display snapshot (`mode:'outfit'`; `mode:'items'` with items/count; or the wardrobe source
metadata) consistent with the request. There is no `approval_id`, no `expires_at`, no
countdown, no signed token and no Service action status. A delivered v7 `action` part without
`version` is inert historical content: the helpers never treat it as a v1 card, it has no
Allow/Deny and it is never sent to any endpoint (offline helper tests cover the parser; a
fresh deployed account has no v7 rows, so rendering a migrated legacy part is not a deployed
E2E scenario). The only persistent decision state is a separate chat-local `action_state`
part `{type:'action_state',version:1,action_id,state:'declined'|'submitted',effect_id}` on
the same assistant message, written through the Agent-only
`POST /chat/threads/{threadId}/messages/{assistantMessageId}/action-state` route (owner
bearer + floor, 200 `MessageView`, same state idempotent, conflicting transition
`409 action_state_conflict`). `declined` has `effect_id: null` and never calls Service;
`submitted` carries the Service `generation_id` or `add_id`. Visible is a v1 part in live
history; current is the open (no `action_state`) v1 part with the greatest conversation
`order_seq`; older open cards stay visible and usable. Allow calls the existing Service
endpoint directly with the immutable `request` body and the deterministic key
`chat-action:v1:` + lowercase SHA-256 hex of
`conversation_id + "\n" + assistant_message_id + "\n" + action_id + "\n" + kind` (79 ASCII
characters, recomputed after reload); after a 202 it persists `submitted` with the returned
effect ID and a lost local state retry recovers the same effect with the same key. The
Client serializes per-card Allow/Deny: both controls are disabled while that card's Allow
Service call or action-state write is in flight. Any Service validation error (for example
a selection invalidated after the card was shown) leaves no charge/effect and the card open;
there is no expiry or age-based disabling. Service controls are the existing
`POST /vto/generations`, `POST /wardrobe/upload {source_image_id}` plus new code-only
`GET /wardrobe/adds/{add_id}`, `POST /wardrobe/adds/{add_id}/cancel` and
`POST /vto/generations/{generation_id}/cancel`; none is proposal/card state.

All six scenarios carry `@regression @full-stack`, declare `retries: 0`, run in one serial
file, and lease one worker-pool identity through `useAgentChatAttempt()`: `DirectTeardown`
is registered before the first business side effect, the owner subject is bound after
sign-in, every created `wardrobe_item`, `outfit` and `outfit_generation` is captured as
created (with a best-effort capture of every Service effect before teardown), and
`finalize` is the only terminal entry point. A failed teardown retains the scope and fails
separately; the worker-lease fixture deletes the captured Cognito identity and releases the
pool address. The scenarios upload garments through the real Client flow (a paid
auto-tagging task each) and seed a saved Outfit through the unchanged Fitting Room save
path; a real model turn then proposes a VTO card. The scenarios do not mock the Client,
Service or Agent boundaries except one deferred (not mocked) browser route that holds the
newest card's `POST /vto/generations` until the in-flight disabled controls are asserted,
and one 503 injection on the removed `/chat/actions/**` paths to prove conversation delete
has no Service retire dependency. Because E2E holds no database credential it records as
**Service real-PostgreSQL CI coverage, not an E2E claim**: the after-7-day
`idempotency_records` recycle duplicate Allow, generation-deleted/task-retained
`409 idempotency_conflict`, both-rows-cleaned re-execution, the outfit-deleted response
fallback, exact `async_tasks`/`task_outbox`/`upload_reservations` row states, schema
34/journal 41 row and journal counts, and a migrated legacy v7 card's render. Within the
seven-day live window E2E asserts the stored 202 replay survives DELETE outfit/generation
(the generic idempotency replay runs before the generation/task lookup).

#### Durable messages v8 — send, Edit, Reload/Retry, Stop and the server default head

| Field | Value |
| --- | --- |
| Declared title | `Durable messages v8 branch, admission, stop and retry over REST and SSE @regression @full-stack` |
| Policy class | Full deployed system E2E; release-gating |
| Tags | `@regression @full-stack` |
| Intent | A fresh conversation is created implicitly by the first admitted `POST /chat/threads/{threadId}/messages`; the user row and pending assistant placeholder are parent-linked and the reply reaches a terminal `MessageView` through bare-MessageView `snapshot/update/done` SSE. The exact protocol-v2 capability object is read at the live Client floor 27 and the Agent health reports protocol v2/schema 8/floor 27. A competing admission's old Client 26 is refused with flat `CLIENT_VERSION_UNSUPPORTED` min 27 before every stateful `/chat/**` route; retired AG-UI/action paths answer flat 404 to a floor-valid owner bearer. The same `Idempotency-Key`/body replays the original receipt with `duplicate:true` immediately after admission (before the active guard) and after terminal, inserting nothing and leaving `default_head_id`; the same key with a different body is `409 idempotency_conflict`. Edit creates a new user sibling with a new assistant message; Reload creates a new assistant sibling under the same user; old rows are never mutated and the server `default_head_id` is the newest branch head that a Workbench reload restores. Stop answers a terminal or in-flight reply, a cancelled reply carries `error_code:'stopped'`, a second Stop is idempotent 200, and Retry (Reload on the assistant target) creates a new assistant message while the old terminal reply stays readable and no duplicate `reply_id` exists anywhere |
| Current caller | `pnpm test:regression` in the `full` operation (and `pnpm test`, the same selection) |
| Assertion boundary | Summoned Stylist layer over the Workbench (official assistant-ui external-store composer and restored thread), deployed Agent REST message/reply/SSE/capability/health routes, and the direct Agent floor probes with a valid owner bearer |
| Actual operation | Lease one identity, sign in, read and validate the exact v2 capability object and Agent health, assert the Service-committed 27 floor via `minimum-supported-client.json`, probe every stateful Agent `/chat/**` route (threads, message page, send/edit/reload/action-state, reply read/stream/stop, capabilities) with Client 26 and a valid bearer for the typed 400, probe the retired `/chat`, `/chat/approvals`, `/chat/runs/**`, `/chat/threads/{id}/tree` and Service-action paths for flat 404 at the floor. Then summon the layer, send a prompt through the composer, read the 201 receipt and immediate same-key duplicate (200 duplicate true, original IDs, still 2 rows), wait for the terminal reply, read the one-`done` terminal SSE schedule and the message tree, replay the same key after terminal, send the same key with a changed body (409), Edit (new user sibling), wait, Reload (new assistant sibling), wait, reload the Workbench and assert the server default branch text; then send a long-prompt turn, open its live SSE stream, POST Stop, assert the stream ends with `done` and full MessageViews with nondecreasing version, read the terminal view (possibly cancelled/stopped), repeat Stop idempotently, Reload/Retry the assistant target and read the new sibling with unchanged old status and default head |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. Replaces the Option S v7 durable-message scenario with the v8 no-`reply_id` shapes and duplicate-before-guard admission |
| Command | `pnpm test:regression` |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity; three or four real model turns (first prompt, edit, reload, stop candidate, retry) and no paid VTO generation in this scenario |
| Side effects | The attempt's Agent conversations/messages/reply controls (two chat tables in v8), one Cognito identity, bounded reply work; no Service effect or action row |
| Evidence level | Release gate as part of the complete selection |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: register before the first business side effect, bind the owner subject, capture nothing unless a Service effect appears (best effort), then `finalize` in `afterEach`; failed teardown retains the scope and fails separately; the worker lease deletes the identity and releases the pool address |
| Verification rationale | Every message assertion uses the Agent's published `MessageView`/`ReplyView`/`AdmissionReceipt` fields and the browser's own admission request, not an internal database read. The immediate duplicate after a 201 is the only HTTP way to prove duplicate lookup precedes the active guard; a duplicate is always 200 by contract, and 409 would mean the guard was consulted first. The terminal SSE single-`done` plus live `snapshot`→`update`→`done` version ordering proves the full-snapshot contract with no event id/replay. `retries: 0` because the attempt spends real model budget |
| Red result means | A release-gating product failure in durable messages or branching: a missing/incorrect capability or protocol; a stateful route admitting Client 26 or a retired route answering anything but flat 404; a duplicate inserting a second row, returning a new ID, reporting `reply_active`/`idempotency_conflict`, or moving the default head; a reply or SSE frame carrying a duplicate `reply_id`; an Edit/Reload mutating an old row or losing a branch; Stop not fencing the reply or a repeated Stop not idempotent; Retry reusing an old assistant message id; the Workbench reload not restoring the server default branch. Agent-health, identity, provider or model-routing conditions are refused by name, never skipped |

#### Agent-owned VTO Allow — direct existing endpoint, local submitted, worker, stable-key replay

| Field | Value |
| --- | --- |
| Declared title | `Agent-owned VTO action Allow executes one try-on effect through the existing Service endpoint @regression @full-stack` |
| Policy class | Full deployed system E2E; release-gating |
| Tags | `@regression @full-stack` |
| Intent | With one saved Outfit, a real try-on turn commits one immutable version-1 `action` part on the new assistant message with the exact eight fields (no `approval_id`/expiry), a frozen request/selection consistent with the owner's Outfit, `credit_cost: 1` and a valid `action_id`. The rendered card's Allow sends the existing `POST /vto/generations` directly with body exactly the frozen `request` and `Idempotency-Key` equal to `chat-action:v1:` + SHA-256 of conversation/message/action/kind (79 chars), receives 202 `{generation_id,outfit_id}`, then POSTs the Agent `action-state` `{action_id, state:'submitted', effect_id:generation_id}` (200 MessageView) and the message's `action_state` part shows `submitted`. The real SQS worker completes the generation: `Complete`, non-null imageId, generation total +1, credits −1. A duplicate Allow with the same key/body answers the stored 202 for the same effect and creates no second charge, generation or task. A second card is allowed **directly at Service** and its local state is deliberately never written: it stays open, credits/generations show exactly one charge/effect for it, a Workbench reload still shows Allow and no `action_state`, pressing Allow sends the same stable key/body, gets the same 202 effect, and only then persists `submitted` — recovering a lost local state with no second charge or generation. Deleting the conversation is Agent-only: no `/chat/actions/**` request is made, the API answers 200 with a cleanup receipt, the thread is flat 404, and both completed Service generations and their two charges remain. Within the 7-day idempotency window a duplicate Allow after DELETE outfit and after DELETE generation still returns the stored 202 for the same effect with no new charge. (The after-recycle generation-deleted/task-retained 409 and outfit-deleted fallback are Service real-PG CI, see the file preamble.) |
| Current caller | `pnpm test:regression` in the `full` operation (and `pnpm test`) |
| Assertion boundary | Summoned Stylist layer (Agent action card with accessible `Allow`), deployed Agent message/action-state/delete routes, the existing Service `POST /vto/generations` and owner reads (`GET /vto/generations/{id}`, generation list, `/users/me` credits), the real VTO provider and SQS worker |
| Actual operation | Lease one identity, upload one garment and save one Outfit, summon the layer, send a try-on sentence naming the Outfit, poll the thread tree for a v1 action part on the admission's assistant message and assert its exact keys/request/selection/cost/action id; assert the card's Allow is visible; press Allow and capture the browser's own Service `POST /vto/generations` request (body/key) and subsequent Agent action-state request (state/effect) and response; assert 202 and the derived 79-char key; poll the real generation to Complete and assert imageId, one new generation and one credit debit; duplicate the Allow directly with the same key/body and assert the same 202 effect with unchanged credits/count; send a second try-on turn, directly Allow its card at Service with its own key, do not write local state, assert the card stays open, reload, assert Allow is still shown, press Allow and capture the identical key/body and the same 202 effect, then the local submitted part; wait for the second generation Complete; delete the conversation through the Agent API and assert the 200 receipt, flat 404, both generations still `Complete`, credits −2 and the list count +2; DELETE the outfit and then the generation by their existing Service routes and, after each, reissue the same stable-key Allow and assert the stored 202 same effect with no new charge/new generation |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. Replaces the Service-owned action Allow scenario (#554 revised no-Service-DDL, ADR-0058) |
| Command | `pnpm test:regression` |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity, one uploaded garment with a paid auto-tagging task, one saved Outfit, two real model turns, two paid VTO generations through the real provider/SQS worker |
| Side effects | One wardrobe item and object, one saved Outfit, two VTO generations and result objects, provider spend, two daily-credit debits, Agent conversation/messages with v1 action parts and chat-local `action_state`; no Service action table or action row exists |
| Evidence level | Release gate as part of the complete selection |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: register before the first paid step, bind the owner subject, capture the uploaded `wardrobe_item`, `outfit` and both `outfit_generation`s as created, wait for captured generations to leave Pending/Processing, then `finalize` in `afterEach` with schema-order deletes, read-backs and one acknowledgement. An already-deleted outfit/generation is expected as `already_absent` |
| Verification rationale | The browser's own requests prove the Client sends the existing endpoint directly with the immutable `request` and recomputed stable key (not an Agent call, not a random key), and that it persists `submitted` only after the 202 with the returned effect ID. The real worker's Complete generation with image and the exactly-one credit/generation deltas prove one effect. The direct second Allow without a local write is the only cross-boundary lost-local-state simulation: the card stays open, reload still offers Allow, and the retried Allow's identical key returns the same effect with no second charge. The DELETE outfit/generation replay asserts the 7-day generic idempotency replay precedence (`findIdempotencyReplay` before the generation/task lookup), not the post-recycle 409/fallback — those are Service real-PG coverage. `retries: 0` because the attempt spends real provider/model budget |
| Red result means | A release-gating product failure: no v1 action part or wrong part fields/request/selection/cost; an `approval_id`/expiry leaking into the part; Allow not going directly to the existing Service endpoint with the frozen request and derived key; no local `submitted` effect ID or a different effect ID; no/short/multiple credit debit or generation; the real worker not completing with an image; a duplicate Allow charging or creating again; a lost local state blocking the card or charging again; a chat delete calling a removed Service action route, removing an effect or refusing with a Service dependency; a within-7-day replay after DELETE outfit/generation not returning the stored same 202/no new charge. Agent-health, identity, provider or model-routing conditions are refused by name, never skipped |

#### Agent-owned card Deny, newest open/older usable, per-card serialization and invalid selection

| Field | Value |
| --- | --- |
| Declared title | `Agent-owned card Deny local state and newest open action with older cards usable @regression @full-stack` |
| Policy class | Full deployed system E2E; release-gating |
| Tags | `@regression @full-stack` |
| Intent | A committed card can be denied from its rendered card: pressing Deny sends only the Agent `POST .../action-state` body `{action_id,state:'declined',effect_id:null}`, answers 200 MessageView, writes the chat-local `action_state` part, and sends no Service execution or removed action request; credits and generations are unchanged. A Workbench reload shows the same declined part and the card exposes no Allow/Deny. Repeating `declined` is idempotent 200; a conflicting `submitted` with some effect ID is `409 action_state_conflict` and the stored state stays declined. Two further try-on turns commit two open v1 cards: both are visible, the newest open part by conversation `order_seq` is current, and the older open card is still usable — pressing its Allow drives the existing VTO endpoint with its own stable key and persists its own `submitted` effect. On the newest open card, while its Service Allow request is held in flight, both Allow and Deny are disabled (per-card serialization); releasing it lets the real 202 and the local submitted write complete. Finally a fourth card's frozen selection is invalidated after commit (delete the selected Outfit, or archive the selected garment(s)); Allow with its stable key returns the Service's normal validation error (no 2xx), no charge/effect is added, and the card remains open with `Allow` visible after reload — no expiry/countdown/declined overwrite |
| Current caller | `pnpm test:regression` in the `full` operation (and `pnpm test`) |
| Assertion boundary | Summoned Stylist layer (each Agent card root `data-slot="stylist-service-action"` with `data-action-id`, accessible exact `Allow`/`Deny`), deployed Agent message/action-state routes, existing Service `POST /vto/generations`, outfit delete, wardrobe archive, generation list and `/users/me` credits, with the real VTO worker for the two allowed cards |
| Actual operation | Lease one identity, upload a garment, save a matching Outfit, summon the layer, send three try-on turns; wait for v1 action parts scoped to each admission's assistant message (never a stale part). Press Deny on card 1 while recording browser requests and assert the action-state request body, 200 MessageView, declined part, no `/vto/generations`/`/wardrobe/upload`/`/chat/actions` request, unchanged credits/generation count; reload and assert no card controls and the declined part; repeat declined (200) and conflict submitted (409 action_state_conflict). Send the two new turns to get two open cards; read the tree and assert `openActionEntries` order is [older,newest], the newest is `currentOpenAction`, both card roots show Allow, then press the older card's Allow and capture its Service request/key/202 and local submitted part and wait for its worker generation. Put a deferred browser route on the next `POST /vto/generations`, press Allow on the newest card, wait for the request to be held, assert that card's Allow and Deny are disabled, release the real request, assert its key/body/202, local submitted part and worker completion, and that no open cards remain. Send a fourth turn, commit its card, invalidate its frozen request's selected Outfit/garments through the existing Service routes, Allow directly with the card's stable key, assert a 4xx Service validation error, unchanged generation total/credits, no `action_state` on its message, and Allow still visible after reload |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. Replaces the Option S Deny/Change-selection/Service-gate scenario with chat-local Deny, older-open usability and per-card serialization (#554 revised no-Service-DDL) |
| Command | `pnpm test:regression` |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity, one uploaded garment with paid auto-tagging, one saved Outfit, four real model turns, two paid VTO generations through the real worker, one refused invalid Allow with no charge |
| Side effects | One wardrobe item and object, one saved Outfit, two VTO generations and result objects, provider spend, two credit debits, Agent messages with v1 action parts and chat-local `action_state`; the fourth card stays open with no Service effect |
| Evidence level | Release gate as part of the complete selection |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` as in the Allow scenario: register before the first paid step, bind the owner subject, capture the `wardrobe_item`, `outfit` and both `outfit_generation`s as created, wait for terminal generation states, capture every Service effect best-effort in `finally`, `finalize` in `afterEach` with read-backs; a failed teardown retains the scope and fails separately |
| Verification rationale | Deny's browser request list and its parsed action-state request/response are the proof no Service call or removed route is involved; the reloaded tree part is the durable proof. `action_state_conflict` is asserted on the Agent's own route with the stored state unchanged. The two-open-card tree read proves the order-based current/older derivation without any server current flag; allowing the older card through the real UI proves it is usable, not merely visible. The deferred route does not mock a response: it only holds the real request while the Client's in-flight controls are asserted, then continues. Invalidating the frozen selection after commit and getting the Service's validation error proves there is no card expiry/server gate and that no charge/effect occurs while the card stays open. `retries: 0` because the attempt spends real provider/model budget |
| Red result means | A release-gating product failure: Deny calling Service or writing anything other than declined/null; reload losing declined or re-offering Allow/Deny; a conflicting state accepted instead of 409; two open cards ordered wrongly, the newest not current, or the older open card unusable; Allow/Deny not disabled while that card's Allow is in flight (or any other card's controls wrongly disabled); the released real Allow not persisting its effect; a frozen selection invalidation charging/creating an effect, closing the card or removing Allow by age; or the Service returning a non-validation 2xx for an invalid selection. Agent-health, identity, provider or model-routing conditions are refused by name, never skipped |

#### Wardrobe source add — execution-only task/outbox, add view, no credit, cancel

| Field | Value |
| --- | --- |
| Declared title | `Wardrobe source add executes through the existing task and outbox with no credit @regression @full-stack` |
| Policy class | Full deployed system E2E; release-gating |
| Tags | `@regression @full-stack` |
| Intent | The existing `POST /wardrobe/upload` accepts the additive `{source_image_id}` alternative with a `chat-action:v1:<64 hex>` stable key: it returns 202 `WardrobeAddView {add_id,state,item_id,error_code}` for an execution-only existing `async_tasks` `wardrobe_add` row (existing task/outbox, no Service DDL, no action id). While the task exists the same key and same source replay the same `add_id`/current view with no second task; the same key with a different owned source is `409 idempotency_conflict`. The real worker revalidates the source, copies it to a fresh upload reservation and creates the verified item plus its ordinary auto-tagging task in the same transaction as task complete; the add view reaches `succeeded` with the created `item_id`, `GET /wardrobe/items/{item_id}` is 200, and daily credits never move (wardrobe add charges no credits and has no refund). `GET /wardrobe/adds/{add_id}` is the owner-scoped view; owner cancel after success is `409 effect_terminal` with `state:'succeeded'`, leaves the item and view unchanged. Two concurrent cancels of a fresh pending add either both answer 200 `cancelled_by_owner`/`item_id:null` (a repeated cancel stays idempotent 200; a 3-second-later read is still cancelled with no item; no credit/refund) or both answer 409 `effect_terminal` and the worker success stands with its item. An invalid `source_image_id` is refused by the normal validation error (4xx) with no add view and no credit movement |
| Current caller | `pnpm test:regression` in the `full` operation (and `pnpm test`) |
| Assertion boundary | Deployed Service HTTP (existing `POST /wardrobe/upload`, new `GET /wardrobe/adds/{add_id}` and `POST /wardrobe/adds/{add_id}/cancel`, `GET /wardrobe/items/{id}`, `/users/me` credits), real upload/item worker and existing outbox/SQS path, with two garments uploaded through the real Client flow to get two owned source images. The Agent `wardrobe.add_item` card/model turn is not driven here: the Service receives the exact body/stable-key shape an Agent-card Allow sends (a syntactically valid derived key), because the model's choice to propose a wardrobe add from a conversation image is not deterministic |
| Actual operation | Lease one identity, upload two tagged garments through the real Client flow, read each item's image id (`images[0].imageId`). POST `/wardrobe/upload {source_image_id: imageA}` with a derived 79-char `chat-action:v1:` key; assert 202 and parse the add view; replay the same body/key and assert the same `add_id`; POST a different owned source with the same key and assert 409 `idempotency_conflict`. Poll `GET /wardrobe/adds/{add_id}` to a terminal state and assert `succeeded` with non-null `item_id`; GET the created item 200; assert credits unchanged. Cancel the succeeded add and assert 409 `effect_terminal`, the view still succeeded and the item still 200. POST a fresh source add with a new key and fire two cancels concurrently; branch: if one answers 200 assert the cancelled view (`state:'cancelled'`, `item_id:null`, `error_code:'cancelled_by_owner'`), the other 200 idempotent, repeat cancel 200, a later read still cancelled/no item and unchanged credits; otherwise assert both 409 `effect_terminal`, wait for `succeeded`, capture the item and assert unchanged credits. Finally POST a random `source_image_id` with a new valid key and assert a 4xx validation error and unchanged credits |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. New for #554 revised no-Service-DDL: covers the `wardrobe_add` execution-only task and the code-only `GET`/cancel routes without any Service action row |
| Command | `pnpm test:regression` |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity, two uploaded garments with paid auto-tagging tasks, one succeeded wardrobe_add item creation plus its ordinary auto-tagging task, one pending add (cancelled or successful); no credit charge |
| Side effects | Two source wardrobe items/objects, one created wardrobe_add item with its auto-tagging task/outbox, an extra cancelled or succeeded add, Agent none (no chat rows are created in this scenario), one Cognito identity |
| Evidence level | Release gate as part of the complete selection |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: register before the first paid step, bind the owner subject, capture both source `wardrobe_item`s and the created item(s) as their `item_id`s become known, capture every Service effect best-effort in `finally`, `finalize` in `afterEach` with read-backs; a failed teardown retains the scope and fails separately |
| Verification rationale | The HTTP view/state and the real created item prove the async task/worker path without a mocked proxy: same-key replay returns the same `add_id`, a different source is the published conflict, the succeeded view carries the real item, the item is readable, and credits never move. Concurrent cancels prove the task-token fence invariant without assuming which side wins: either the cancelled view with no item and idempotent repeat, or terminal-success 409 with the item standing. The invalid source proving a 4xx with no credit is the normal Service validation path. Because E2E holds no database credential, the exact `async_tasks` `task_type='wardrobe_add'` row, `task_outbox`, `upload_reservations` `target_id=add_id`/`confirmation_key` and their same-transaction completion are Service real-PostgreSQL CI coverage, not an E2E claim. `retries: 0` because the attempt spends paid tagging work |
| Red result means | A release-gating product failure: the source branch not returning 202 `WardrobeAddView`; same key/source creating a second add or a different add_id; a different source not conflicting while the task exists; the worker never reaching `succeeded`/never creating the readable item; any credit debit/refund for a wardrobe add; a succeeded add still cancellable or its item undone by 409; a pending cancel answering outside {200,409}, not idempotent, or a cancelled add later creating an item; an invalid source answered 2xx. Environment/worker/provider conditions are refused by name, never skipped |

#### VTO pending-effect cancel — one refund, token fence, success wins

| Field | Value |
| --- | --- |
| Declared title | `VTO pending-effect cancel refunds at most once and late worker is fenced @regression @full-stack` |
| Policy class | Full deployed system E2E; release-gating |
| Tags | `@regression @full-stack` |
| Intent | An owner `POST /vto/generations/{generation_id}/cancel` on a Pending/Processing generation races the real SQS worker through the existing task/generation/token/credit rows (no Service DDL, no card state). Two concurrent cancels either both answer 200 `{generation_id,status:'Failed',error_code:'cancelled_by_owner',credit_refunded:<boolean>}` with exactly one refund of the one charged credit and the generation `Failed`/`imageId:null` staying so after a later read (a repeated cancel 200 idempotent, no second refund/charge) — or both answer 409 `effect_terminal` because the worker success committed first, in which case the generation stays `Complete` with its image and the charge stands. A second generation is allowed and awaited to `Complete`; cancel then answers 409 `effect_terminal` with `status:'Complete'`, the image/charge stand and no refund occurs. No cancel deletes or creates an effect: both accepted generations remain (a cancelled one is Failed, not deleted), so the final generation total is baseline + 2 |
| Current caller | `pnpm test:regression` in the `full` operation (and `pnpm test`) |
| Assertion boundary | Deployed Service HTTP: existing `POST /vto/generations` with a chat-action key, new `POST /vto/generations/{generation_id}/cancel`, existing `GET /vto/generations/{generation_id}` and generation list, `/users/me` credits, the real VTO provider and SQS worker. A syntactically valid derived stable key is used so the accept path is exactly the Allow path |
| Actual operation | Lease one identity, upload one garment, save one Outfit. POST `/vto/generations {outfit_id}` with a derived 79-char key; assert 202 and one credit charged. Immediately fire two concurrent owner cancels: assert each is 200 or 409 (never 5xx) and branch. 200: both answers are the Failed/`cancelled_by_owner` shape with boolean `credit_refunded`, poll `GET /vto/generations/{id}` to Failed with error `Cancelled by owner` and `imageId:null`, assert credits back to baseline, repeat cancel 200 idempotent, wait 3 s and re-read still Failed/no image, credits still baseline. 409: both bodies `effect_terminal`, poll to `Complete` with a string imageId and credits baseline − 1. Then allow a second generation with a new key, wait to `Complete`, capture its image, assert credits equal (cancel-win: baseline − 1; worker-win: baseline − 2), cancel it and assert 409 `effect_terminal` with `status:'Complete'`, the generation still `Complete`/image, no refund, unchanged credits; assert the generation total is baseline + 2 |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. Replaces the Service-owned action cancel scenario with the code-only pending-effect cancel over existing records (#554 revised no-Service-DDL) |
| Command | `pnpm test:regression` |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity, one uploaded garment with paid auto-tagging, one saved Outfit, two paid VTO generations through the real worker; one credit refunded on the cancel-win branch |
| Side effects | One wardrobe item/object, one saved Outfit, two VTO generations and result objects, provider spend, one credit retained or refunded, one Cognito identity; no Service action row and no Agent chat row |
| Evidence level | Release gate as part of the complete selection |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: register before the first paid step, bind the owner subject, capture the `wardrobe_item`, `outfit` and both `outfit_generation`s as created, wait for terminal generation states, capture every Service effect best-effort in `finally`, `finalize` in `afterEach` with read-backs; a failed teardown retains the scope and fails separately |
| Verification rationale | The two concurrent cancels resolve the race by the Service's own row lock, so the scenario asserts an invariant that holds whichever side wins instead of assuming timing: a cancel win produces Failed/no image, one refund (credits restored) and idempotent repeats; a worker win produces Complete/image and a retained charge with later cancel 409. Success-before-cancel on the second generation deterministically proves the terminal conflict and that no undo/refund occurs. `retries: 0` because the attempt spends paid provider/model budget |
| Red result means | A release-gating product failure: cancel of a pending/processing charged generation not terminalising it Failed/`cancelled_by_owner` with exactly one refund; refunding twice or not refunding on the cancel win; the generation later flipping to Complete/image after the cancel win (late worker not fenced); the worker-won branch losing the image/charge or a cancel answering outside {200,409}; cancelling a completed generation not 409 `effect_terminal` or undoing/refunding it. Environment/worker/provider conditions are refused by name, never skipped |

#### Conversation delete, latest_reply list label, cleanup receipts and footer

| Field | Value |
| --- | --- |
| Declared title | `Conversation delete is Agent-only and the list label comes from latest_reply @regression @full-stack` |
| Policy class | Full deployed system E2E; release-gating |
| Tags | `@regression @full-stack` |
| Intent | With a completed reply that committed an open v1 Agent action card, `ThreadSummary.latest_reply` is exactly `{assistant_message_id,status:'complete',terminal:true}` from the newest assistant message and the conversation list shows its title from that latest reply only — no `Waiting for your approval` from a Service `open-summaries` read (removed) and no `POST /chat/actions/**` browser request. Deleting the conversation through the official row menu and confirmation Dialog succeeds with every removed Service `/chat/actions/**` path answered 503 by the browser: the Agent owns the delete and makes no Service retire call or 503 dependency. The 200 receipt is `{thread_id, deleted:true, deleted_at, outcome:'deleted', cleanup}`: the conversation leaves the owner list, `GET /chat/threads/{id}`, its messages and `/chat/replies/{assistant_message_id}` all answer the flat 404 `{"error":"not_found"}`, and no generation/credit moved. `GET /chat/deletions` returns only the owner's unresolved receipt with exactly `{thread_id, deleted_at, cleanup}` (no title/content/restore): pending is `pending_cleanup`/`failed`, `retryable` is true only for `failed`, `next_retry_at` is truthful; retry answers 200 for unresolved and 404 once complete. The retained non-restorable `Cleanup issues` footer reads that list: unresolved receipts show `Deleted chat` with the matching `Cleanup pending`/`Cleanup scheduled`/`Cleanup failed` label, `Retry cleanup` only for a failed retryable receipt, no Restore, and completion removes the receipt from the unresolved list without restoring any chat |
| Current caller | `pnpm test:regression` in the `full` operation (and `pnpm test`) |
| Assertion boundary | Summoned Stylist layer over the Workbench (conversation list `Chats`, its row label, the official row menu/confirmation Dialog and the `Cleanup issues` footer), deployed Agent threads/messages/replies/deletions routes and one fault injection: the removed `/chat/actions/**` Service paths are answered 503 by Playwright `page.route` for the whole delete, proving no retired Service call is a dependency. Real Client/Agent boundaries otherwise |
| Actual operation | Lease one identity, upload one garment, save one Outfit, summon the layer, send a try-on sentence, poll the admission's assistant message for its v1 action part, read `GET /chat/threads/{id}` and assert `latest_reply` has no `reply_id` and is complete/terminal with the assistant message id. Record browser requests while reloading the Workbench to a fresh `GET /chat/threads` and assert no `/chat/actions` path, the conversation is listed and no `Waiting for your approval` text. Install a `**/chat/actions/**` → 503 route, open the row menu `Chat actions for <title>` → `Delete` → the confirmation Dialog's `Delete chat`, read the browser's 200 DELETE receipt, assert no `/chat/actions` request during delete and the published receipt/cleanup fields, the owner list no longer names the thread, GET thread/messages/reply are flat 404, generation total/credits unchanged. List `/chat/deletions` for the unresolved receipt (or 404 retry if complete), assert its exact keys and pending/failed truthfulness, retry 200 for unresolved, then open the `Cleanup issues` footer, read its own `GET /chat/deletions` response, assert the shown receipt row label/Retry rule and no Restore, wait for the receipt to leave the unresolved list, assert retry 404 and the messages read still flat 404 and the footer stays mounted. Remove the 503 injection in `finally` |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. Replaces the Option S conversation-delete/retire/list-label scenario with Agent-only delete and latest_reply-only labels (#554 revised no-Service-DDL) |
| Command | `pnpm test:regression` |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity, one uploaded garment with paid auto-tagging, one saved Outfit, one real model turn; no paid VTO generation |
| Side effects | One wardrobe item/object, one saved Outfit, Agent conversation/messages with a v1 action card and its logical tombstone plus bounded cleanup; no Service action row, no Service effect, one Cognito identity |
| Evidence level | Release gate as part of the complete selection |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: register before the first paid step, bind the owner subject, capture the `wardrobe_item` and `outfit` as created, capture every Service effect best-effort in `finally`, `finalize` in `afterEach` with read-backs; a failed teardown retains the scope and fails separately. The Agent cleanup of the tombstoned conversation is exercised by the scenario's wait for the receipt to leave the unresolved list |
| Verification rationale | `latest_reply` is read from the Agent's own `ThreadSummary` and the list label is observed on the real list; the removed `open-summaries` route is never called because the Client no longer has it, and no Waiting label is rendered for a complete reply. The 503 injection on every removed Service action path is the proof that the 200 DELETE did not depend on a Service retire. The DELETE is the browser's own call and is parsed against the exact published shape; `Object.keys(receipt)` proves the cleanup receipt carries no title/content. Flat 404 is read without any retries/expectedStatus shortcut. The cleanup footer is asserted only against the exact response the Client itself read (branching on whether the still-unresolved receipt is listed), never from a fabricated DOM state; completion is proven by the receipt leaving the unresolved list and the retry becoming 404. `retries: 0` because the attempt spends real model budget |
| Red result means | A release-gating product failure: the list label derived from a removed Service action/`open-summaries` read or showing Waiting for an open chat-local card; delete calling a removed Service action route or failing with a Service retire/503; a receipt with fields outside `{thread_id, deleted_at, cleanup}`; the deleted chat still readable/listable/restorable; retry allowed for a complete receipt or `retryable` true outside `failed`; the footer showing Retry cleanup for a non-failed receipt or a wrong cleanup label; or a receipt not leaving the list after cleanup. Agent-health, identity, provider or model-routing conditions are refused by name, never skipped |

## Retired scenarios

A retired scenario keeps its record here because the policy treats retirement as a caller and
lifecycle decision with a recorded rationale, not as a test-count change. Its source stays in
Git history and its original acceptance evidence stays in the immutable run artifacts.

| Scenario | Retired | Reason | Replacement coverage |
| --- | --- | --- | --- |
| `tests/auth.spec.ts` — Optional public registration, `@regression @full-stack` | [#213](https://github.com/git-malu/AnyWear/issues/213), 2026-10-23 | Beta registration is gated by the exact tester allowlist in the Cognito `PreSignUp` trigger; public self-registration is no longer a product surface, so there is no "registration open" state for the scenario to observe. It never ran: it required `E2E_PUBLIC_REGISTRATION_OPEN=true`, which no workflow set, and that variable is removed with it. | The deployed suite proves a leased allowlisted pool identity signs in and binds its profile through the real identity boundary (`tests/auth-startup.spec.ts`, `tests/worker-smoke.spec.ts`), and `scripts/beta-admission-eligibility.mjs` refuses before any account exists unless every pool address this run can lease is on the exact allowlist. A refusal for an unlisted address is proven by the Service's `PreSignUp` tests against the deployed policy, not by a deployed E2E scenario, because this repository cannot hold an unlisted account in Beta. |
| `tests/agent-chat.spec.ts` — the sixteen #528/#529/#549 AG-UI, run-journal, approval-interrupt/resume and `thread_nodes` tree scenes (approval, killed agent task, refused tool call, Deny wording, no-match, contaminated history, bidirectional images, delegated task-card reply, Stop, native Edit, native Reload, parked-approval Reload, cross-context sessions, named older Outfit, in-card selection revision, clarification/refusal) | [#554](https://github.com/anywear-ai/AnyWear/issues/554), clean-room Option S cutover | ADR-0057 and the Clean-Room Option S contract remove the old chat representations and their public wire: `chat.runs`/`chat.events`/`chat.approvals`/`chat.thread_nodes` and the checkpointer are dropped in Agent schema 7, AG-UI and event replay are removed from the Client, and graph resume, interrupt-approval, per-run labels and in-place selection revision are not part of the target. Keeping any of those scenes would assert a removed surface. | Five Option S scenarios replaced them for a time, then six revised no-Service-DDL v8 scenarios in the same file replace those: durable messages with Edit/Reload/Retry/Stop and the default head; Agent-owned card Allow directly to the existing VTO endpoint with the stable key, local submitted, lost-state retry and duplicate replay; chat-local Deny with newest-open/older-usable cards, per-card serialization and invalid selection; wardrobe source add/task/view/cancel with no credit; VTO pending cancel with one refund and success-before-cancel; and Agent-only conversation delete with cleanup receipts and latest_reply-only list labels. The preserved auth, tenant, deletion, credits/VTO/SQS/refund and floor-refusal checks remain in `tests/rejection-contract.spec.ts`, `tests/account-deletion.spec.ts` and `tests/vto.spec.ts`. Deterministic Agent/Service PostgreSQL race and Client real-runtime cases stay in their own repositories. |
| `tests/agent-chat.spec.ts` — the five Option S Service-owned-action scenes (activated Allow + worker receipt, Deny + Change selection with `service_actions` gate, conversation delete retiring the open proposal, cancel-after-Allow via `POST /chat/actions/{id}/cancel`, and the `open-summaries`-driven Waiting label) | [#554](https://github.com/anywear-ai/AnyWear/issues/554), revised no-Service-DDL cutover (ADR-0058) | ADR-0058 supersedes the Service-owned action persistence and lifecycle: `service_actions`, both `service_action_id` links, Service `/chat/actions/**` routes, `approval_id`/expiry/gate/`open-summaries` and the three-table `chat.reply_attempts` design are removed. The revised target has Agent-owned immutable version-1 action parts plus chat-local `action_state`, a direct existing VTO/wardrobe Allow with a deterministic stable key and code-only pending-effect cancel/get views over existing records. Keeping the Service-action scenes would assert a removed surface. | The six v8 scenarios listed above replace them. The global floor rises to 27 and old Agent v7's Client-26 Service calls are refused by the same gate; the Service `/chat/actions/**` paths are removed-route 404s at the floor; the Service remains schema 34/journal 41. |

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
