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
| `test:core` | The explicitly listed offline `scripts/*.test.mjs` contract files and `tests/scenario-declarations.test.mjs` | The automatic Check entry (PR/main) and the gate preflight source preparation | Source contract result; no deployed claim |
| `test:tool-regressions` | The explicitly listed offline retained-tool files | The automatic Check entry's `tool-regressions` job on every PR/main | Tool source result; no deployed claim |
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
| Actual operation | Leases a synthetic Cognito identity, creates a wardrobe item through the real Client upload flow, opens the default fitting room (`GET /fitting-rooms` creates it, so the scenario creates no room), uploads one base photo through the room's own selector, stages the garment from the `Wardrobe` area with `Add <name> to try on`, ticks it in `To try on` with `Select <name>`, removes it with `Remove <name> from try on` and adds it back, then submits one VTO generation with that garment, polls it to terminal `Complete`, retrieves the generated image, and asserts the Client's rendered result |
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
| Actual operation | Leases a synthetic Cognito identity, creates one wardrobe item through the real Client upload flow and waits for terminal `ready`, opens the default fitting room, uploads one base photo through the room's own selector, stages the garment from `Wardrobe` and ticks it in `To try on`, then submits the render path twice for that same ticked set and polls both generations to terminal `Complete` |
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
| Actual operation | Leases a synthetic Cognito identity, creates one wardrobe item through the real Client upload flow and waits for terminal `ready`, opens the default fitting room, stages the garment from `Wardrobe` and ticks it in `To try on`, switches `Try it on now (1 credit)` off, saves twice, then opens the Wardrobe tab, reads the card and its placeholder, opens Edit Outfit through the card's `Edit <name>` opener, asserts the dialog's enabled `Generate look` action, and reads the card's and dialog's own requests |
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
| Intent | The deployed Service enforces its release Client floor on the ordinary request path: a Client below the floor, a headerless request and a malformed header are refused with HTTP 400 `CLIENT_VERSION_UNSUPPORTED` carrying the floor and the parsed header value, a Client at the floor is admitted, and `/health` stays reachable below the floor |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Deployed Service HTTP contract only: no Client UI, no identity and no provider call |
| Actual operation | Reads `E2E_SERVICE_URL`, reads the live floor from the Service's own `/health`, then issues four unauthenticated probes to a non-exempt business route (`GET /users/me`, which answers 401 once admitted) and a second, below-floor `/health` read |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It replaces the deleted oldest-Client leg (#256): the floor is proven through the rejection contract instead of by building and running an old Client |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | No identity, no uploaded object and no provider spend; six HTTP reads per attempt |
| Side effects | None: read-only probes against the deployed Service |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass |
| Disposition | Retain |
| Cleanup contract | None to perform: the bare Playwright `request` fixture creates no Cognito identity, no Service row and no cloud resource, so the scenario registers no teardown and deletes nothing |
| Verification rationale | The contract is the Service's own middleware behaviour and can only be proven against the deployed floor. The live floor is read in the test body, and a floor below 1 refuses clearly rather than skipping, because `floor - 1` cannot be derived otherwise. `playwright test --list` loads the spec with no E2E environment, so no environment variable is read at module scope |
| Red result means | A release-gating product failure in the Service's Client-version gate: it admits a Client below the floor, refuses one at the floor, misses the exemption, or states a floor the committed manifest does not match. A live floor below 1 is a fail-closed precondition refusal of the deployed configuration, not a product result |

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

This file declares thirteen deployed scenarios. All of them enter the Stylist through the #517
summoned layer: a fixed floating `Ask Stylist` button on a signed-in Workbench route opens a
named `Stylist` region over the unchanged Workbench, without changing the URL, browser history
or document. The target has no dedicated chat route and no top-row chat link. Reload starts with
the layer closed; the scenes reload on the same Workbench URL, re-summon the layer and rely on
the per-subject store restoring the selected conversation. The layer composes the official
assistant-ui Thread under the #528 single-branch transcript: one chronological transcript, no
BranchPicker / branch count / Previous / Next, no arbitrary-reply Refresh or Reload and no
view-original, undo or rollback reveal or Export. Earlier-user Edit remains available and opens
the official destructive confirmation Dialog; only the newest committed assistant reply offers
Retry. Every canonical admitted text-only prompt is rendered once from Option B and interleaves
with its reply in order after reload. The scenes assert absent branch and arbitrary-refresh
controls, unavailable Edit/Retry while a run, parked approval or unresolved approval blocks them,
and the single-branch repository/wire outcomes; the Client's runtime-repository off-path sibling
inspections remain in its component tests, not here. The approval scene and the three #527
wording-evidence scenes drive the layer's official
`Message input`/`Send message` composer and `ToolFallback` gate and read only the Agent's public
AG-UI wire (`POST /chat`, `GET /chat/runs/{id}/events`, `GET /chat/approvals`, and the
conversation reads) plus the Service's own system of record. No Client or Service implementation
module is imported. The direct contaminated-history admission carries `expectedRevision: "0"`
and its `forwardedProps.turnId`; the DOM capture selects the resulting conversation from the
owner-scoped Chats list rather than seeding the pre-#517 legacy localStorage pointer.

The AG-UI evidence is unchanged: one protocol run opens with `RUN_STARTED` and closes with
`RUN_FINISHED` or `RUN_ERROR`, every persisted event carries `metadata.anywear.seq`, a parked
run closes with an interrupting `RUN_FINISHED` whose `interrupts[]` are Path A `tool_call`
gates (public approval id, bound `toolCallId`, exact tool prompt, ISO `expiresAt`, shared S1
`responseSchema`), and the continuation is a new protocol run on the same `threadId` carrying
`RunAgentInput.resume[]`. There is no `id:` frame, no `[DONE]` and no
`POST /chat/approvals/{id}`. The four real-model wording scenes (Allow success with parked
reload, Deny, approved error, contaminated history) attach complete pending-phase assistant
prose, parked snapshot/gate facts and the final committed root reply as JSON
`#527 wording evidence: …` diagnostics. Real-model wording verification remains an explicit
OPEN Acceptance item; Development makes no truthfulness judgement and only applies the listed
forbidden-pending-copy guard.

Every scenario except the manual kill-and-recover drill carries `@regression @full-stack` and is
selected by the gate's release-gating suite step. They run in one file under
`test.describe.configure({ mode: 'serial' })` because the agent service runs `desiredCount: 1`
and the recovery drill stops the whole agent task briefly. The three original AG-UI journal
scenes, the three #527 scenes, the delegated-reply scene, the session scene and the three #528
single-branch scenes use the same attempt-scoped `DirectTeardown` for the business refs they
capture. The Edit, Retry-success and Retry-rollback scenes create only Agent chat rows and lease
one identity, so their passing teardown closes an empty capture declaration through the same
terminal entry point; the image-chat and session scenes also retire their own leased account
through the ordinary self-service deletion because their chat attachments have no single-resource
DELETE route. The worker-lease fixture deletes the captured Cognito identity and releases the
pool address after teardown in every scenario. The image-chat and session scenarios set
`deleteOwnedAccountAfterTeardown`; all deployed scenarios set `retries: 0` because each attempt
spends real provider/model budget.

#### Approval — the official gate, the parked reload and the approved effect

| Field | Value |
| --- | --- |
| Declared title | `Stylist chat approval executes one effect over one AG-UI run @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | On a fresh attempt with one saved outfit, a wardrobe question followed by a try-on sentence in the summoned Stylist layer renders the official `ToolFallback` gate for `start_vto` with the exact #527 prompt `The virtual try-on starts only when you choose Allow. Nothing is generated or charged without your approval.`, parks the run on a Path A `tool_call` interrupt, resolves the pending approval row by the wire interrupt id through `GET /chat/approvals`, and keeps the journal open with `: anywear-keepalive` inside the 60 s idle windows. A reconnect at the applied `after_seq` replays nothing and a reconnect before it replays exactly the suffix. A Workbench reload followed by re-summoning the layer rebuilds from `after_seq=0` plus `GET /chat/approvals`: the parked reply is the assistant message owning the rebuilt official gate in the single session transcript (no #508 pending-slot marker, BranchPicker or arbitrary Refresh/Reload controls), the earlier committed wardrobe reply remains visible in order, and the pending prose is re-captured for Acceptance. Pressing `Allow` sends one covered resolved `{approved:true}` resume on the same thread, advances `attempt` once, leaves no open gate, and the Service's own reads show one generation, one credit debit and one generation on the attempt's outfit. No `POST /chat/approvals/{id}` is sent and the deleted route answers `404`. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer over the Workbench (official assistant-ui Thread composer, official `ToolFallback` gate and settled `Used tool` result, rendered transcript), the deployed Agent's public AG-UI wire/journal/approvals reads, and the deployed Service's own VTO/outfit/profile reads with its real VTO provider call in the path |
| Actual operation | Lease a synthetic Cognito identity, upload one garment through the real Client wardrobe flow and wait for terminal `ready`, save one outfit of exactly that member with `Try it on now (1 credit)` off, summon the floating `Ask Stylist` layer on the Workbench route (asserting the URL, history length and document are unchanged and the top-row link is absent). Send one wardrobe question and read its terminal journal and balanced `SUBAGENT_STARTED`/`SUBAGENT_FINISHED` pair, then send one try-on sentence and read the raw `POST /chat` stream, official gate, approval row and rendered parked prose. Read the journal from zero, hold an SSE tail for keepalives, probe warm reattach, reload the same Workbench URL, re-summon the layer and assert the Client's own `after_seq=0`, approvals and history reads plus the rebuilt gate and ordered assistant transcript. Press `Allow`, reopen the collapsed official tool group and `ToolFallback` through their triggers, assert `Used tool`, the generation handle, terminal `succeeded`, no error banner, no deleted-approval POST, one generation/credit/outfit row, and the final committed reply. |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It is the only deployed coverage of an approval that executes an effect on the AG-UI surface with the target summoned layer; Client/Agent unit and integration suites prove finer boundaries |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and paid provider cost: one leased identity, one uploaded garment, one auto-tagging task and one VTO generation per attempt. The keepalive observation holds one journal tail open for up to 90 s and spends nothing. Not separately metered |
| Side effects | Application rows, one uploaded S3 object, one generated result object, provider spend, the Agent's chat rows in its database, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass |
| Disposition | Retain |
| Cleanup contract | `DirectTeardown` against the attempt's own `run_scope`/`test_scope`: register before the first business side effect, bind the owner subject, capture the created `wardrobe_item` and `outfit`, capture every generation the Service list shows as soon as the run reaches terminal and before the wire/one-row assertions, then call `finalize` with the attempt's own authorization — the only terminal entry point. `finalize` deletes in schema order, reads every captured reference back and writes the single acknowledgement from the per-reference dispositions (`removed`, `already_absent`, `absent_unattributed`, `present`, `unverified`); only `present`/`unverified` withhold `passed`. A generation that is `Pending`/`Processing` is waited for inside the scene budget before deletion. The worker-lease fixture deletes the captured identity and releases the lease. |
| Verification rationale | The product assertion stands alone; teardown never rewrites it. The acting identity is bound by the public `RUN_FINISHED` interrupt id, the pending-only approvals row it resolves to, and the outbound `resume[].interruptId`; official labels/`data-slot` hooks carry no product id. The target layer's transcript renders the parked reply as the assistant message that owns the gate, so the scene checks its ordered assistant transcript, prior committed reply visibility, root-scoped prose and the absence of BranchPicker, arbitrary Refresh/Reload, view-original/rollback and Export controls; earlier-user Edit is now a delivered control and is not expected absent. The resumed continuation is one covered resolved `{approved:true}` batch on the same thread and durable run at `attempt + 1`. The single effect is read from the Service generation list, credit balance and outfit `generationCount`, not from model prose. The #527 wording evidence attachment captures live and rebuilt pending prose, parked gate facts and the final reply; real-model wording review is OPEN for Acceptance and only the listed forbidden pending-state copy is guarded. |
| Red result means | A release-gating product failure on the AG-UI approval surface: a stream that is not one well-formed protocol run, a park without the Path A gate or exact #527 copy, an unresolved pending approval row, a missing keepalive inside the idle window, a reconnect that replays an applied position, a reload/re-summon rebuild missing the `after_seq=0` or approvals reads or rendering the rebuilt gate in the wrong transcript, a resume that does not cover the batch on the same thread or bumps `attempt` incorrectly, a live `POST /chat/approvals/{id}`, a subagent imbalance, a second generation/credit, or a settled reply that does not reach `Used tool` with the approved result. An agent-health, identity or environment condition is the other reading, refused by name rather than skipped. |

#### Agent task killed mid-run — task termination plus the recovery scan

| Field | Value |
| --- | --- |
| Declared title | `Agent task killed mid-run recovers with no second effect @full-stack` |
| Policy class | Deployed manual diagnostic drill (not release-gating) |
| Tags | `@full-stack` |
| Intent | The agent's only running ECS task is stopped immediately after the approved continuation is accepted, while the run holds a live lease. Exactly one invocation at `attempt + 1` appears from the recovery sweep and the run settles within 180 s of the task reaching `STOPPED` (any terminal status is a recorded result, not a failure); the attempt still shows exactly one generation and one credit, the stopped task reads back `STOPPED` with the drill's reason and a replacement task is `RUNNING`. The recovered drive holds no user token, so a Service-needing run parks on the existing `anywear:authorization_required` interrupt and the drill wakes it with a covered `resume[]` on the same `threadId`. ECS `StopTask` is graceful (SIGTERM plus the agent's exit), so this proves process death and recovery, not literal SIGKILL. |
| Current caller | Manual only: `pnpm test:full-stack` (or `playwright test --grep @full-stack`). It is not in `@regression`, `test:smoke`, or the protected gate's `full` suite |
| Assertion boundary | The summoned Stylist layer's official gate and replies, the deployed Agent's public journal for invocation identities and the recovered park, ECS task reads for the kill, and the deployed Service's system of record for the effect |
| Actual operation | Lease an identity, upload one garment, save one outfit, summon the layer, send a try-on sentence, observe the parked run and its single ECS task, press `Allow` on the official gate, read the continuation identity and immediately issue the drill `StopTask` with its fixed reason (no re-listing in the kill window). Scan the journal tolerantly for the recovered invocation at `attempt + 1`, read the recovered park/interrupts, wake a grant park with a covered resume, read the Service generation/credit/outfit effect, read the stopped task's `stoppedReason`, and require a replacement task `RUNNING`. |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current only as a manual non-gating drill; retained for recovery diagnosis, not acceptance. Its deliberate agent-task stop makes it unsuitable for the release-gating selection |
| Command | `pnpm test:full-stack`; `pnpm test:regression` and the gate's suite step do not select it |
| Default trigger | Manual only; no gate run dispatches it |
| Cost | External write and paid provider cost: one leased identity, one uploaded garment, one auto-tagging task and one VTO generation per attempt, plus one ECS task stop that takes the single agent task out of service briefly |
| Side effects | Application rows, one uploaded object, one generated result, provider spend, the Agent's chat rows including a recovered invocation, one terminated ECS task and its replacement, and a Cognito identity |
| Evidence level | Manual diagnostic; never release-gating or acceptance evidence |
| Disposition | Retain as a manual, non-gating drill |
| Cleanup contract | The same attempt-scoped `DirectTeardown`: register before the first business side effect, bind the owner subject, capture the created `wardrobe_item`, `outfit` and every generation row observed on each red path before the one-row assertion (after `STOPPED`, before missed-window/replacement/wake assertions and after a recovered grant park), then `finalize` through its one terminal entry point (schema-order delete, read-back, single acknowledgement; `present`/`unverified` withhold `passed`). The pre-observed ECS task is deployment-owned and is healed by ECS; the drill captures no ECS resource. The worker-lease fixture deletes the captured identity and releases the lease. |
| Verification rationale | Manual and non-gating: a red result informs an operator but withholds no release. The task is discovered and described while the run is parked, then `StopTask` targets that task immediately after the continuation is accepted. The recovered claim is read from the protocol journal (one invocation at `attempt + 1`, tolerant scan because a killed driver leaves an open invocation without inventing a terminator); a run that settles before the stop fails by name as a missed kill window rather than waiting out the bound. The effect is proved from one generation, one credit and the outfit count, not from the Agent's receipts or wire frame count. `retries: 0` because the drill is destructive and spends a generation |
| Red result means | A product failure in the manual recovery drill: no invocation after the continuation, a status that stays `running` past the bound, a second generation or credit, a stopped task without the drill reason, or no replacement task. A run that settles before the stop is the named missed-window failure. Ambiguous task targets, a missing `ecs:StopTask` grant and agent-health conditions are refused by name |

#### Refused tool call — the Service's refusal recorded with no effect

| Field | Value |
| --- | --- |
| Declared title | `Stylist chat records a refused tool call with no effect @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | With an approved `start_vto` whose only outfit member the attempt archived between the gate and the decision, the deployed Service refuses the call. The journal carries exactly one `TOOL_CALL_RESULT` whose bounded content is the Service's own refusal (`{"error":"the Service answered 4xx"}`), the run ends `succeeded_with_tool_errors` with two protocol runs publishing `waiting_approval` then `succeeded_with_tool_errors` and no `RUN_ERROR`, every chat response is 2xx, no deleted approval route is posted (it answers `404`), the official `ToolFallback` shows the refusal text instead of a failed reply, and the attempt gains no generation, credit or outfit row. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer's official `ToolFallback` and error banner, the deployed Agent's journal for the tool result and invocation statuses, and the deployed Service's reads for the archived target and effect budget |
| Actual operation | Lease an identity, upload one garment, save one outfit of exactly that member, summon the layer, send a try-on sentence, resolve the pending approval through `GET /chat/approvals`, archive the attempt's member through the Service and read it back, press `Allow` on the official gate, then read the continuation stream/request, the single refused tool result, terminal status, official `Used tool`/result, and Service generation, credit and outfit reads. |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current as a short-term degradation proof of the Service 4xx branch (receipt `failed`, `succeeded_with_tool_errors`, no 5xx, no effect). A literal Service 503 is not producible from a client, so retry/breaker branches remain unproven here and a green gate is not evidence for them |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | Bounded to the tagging call: one leased identity, one uploaded garment and one auto-tagging task per attempt. No generation or credit spend |
| Side effects | Application rows, one uploaded S3 object, provider spend for auto-tagging, the Agent's chat rows, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: register before the first business side effect, bind the owner subject, capture `wardrobe_item` and `outfit` as created, capture any generation row before asserting none, then `finalize` in `afterEach` (archive/delete in schema order, read back, single acknowledgement). A failed teardown retains the scope and fails separately; the worker-lease fixture deletes the identity and releases the lease |
| Verification rationale | The scene proves the refusal arrived, not why: the arranged archive/read-back and the outfit's member set and zero generation count are the precondition evidence. The refusal is observed within 15 s of the decision and no retry window is asserted because a 4xx is not retried. The official `ToolFallback` is bound to the wire's one refused tool call without a DOM id hook, and `role="alert"` is zero so a failed reply cannot stand in for a recorded tool failure. The zero-effect clause rests on Service reads. `retries: 0` because of the paid auto-tagging call |
| Red result means | A release-gating product failure in the degraded-tool path: a run not ending `succeeded_with_tool_errors`, a tool result missing from the journal or official `ToolFallback`, a `RUN_ERROR`/non-2xx chat response, a live deleted-approval POST, a generation or credit movement, or a refusal seen only after the retry window. Agent-health/identity/environment conditions are the other reading, refused by name |

#### Denied try-on — no dispatch, no charge, wording captured for Acceptance

| Field | Value |
| --- | --- |
| Declared title | `Stylist chat Deny starts no try-on and captures the reply for Acceptance wording review @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | On a fresh attempt with one saved outfit, a real try-on turn in the summoned layer parks on the official `start_vto` gate carrying the exact #527 prompt; the parked reply's assistant prose is captured for Acceptance wording review. Pressing `Deny` sends one covered resolved `{approved:false}` resume on the parked thread; the continuation settles `succeeded_with_tool_errors`, records one `start_vto` result `{denied:true}` and no `RUN_ERROR`, creates no generation, spends no credit, leaves the outfit's generation count and look unchanged, and the browser sends no VTO generation POST. The one committed reply is captured from the DOM, continuation wire and canonical history; the Development guard checks only that it contains none of the listed forbidden pending-state phrases; real-model wording verification is OPEN for Acceptance. The gate settles with no open Allow/Deny controls, no pending approval row, and the summoned transcript exposes no BranchPicker or arbitrary Refresh/Reload action. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer's official `ToolFallback` gate and settled `Used tool` result, the assistant reply in the linear session transcript, the Agent's public AG-UI wire (`POST /chat`, run journal, `GET /chat/approvals`), and the Service's public VTO/outfit/profile reads |
| Actual operation | Lease an identity, upload one garment and wait for `ready`, save one outfit of exactly that member with `Try it on now (1 credit)` off, summon the layer on the Workbench route, send a try-on sentence, read the parked stream, rendered gate and rendered prose, resolve the pending approval row, press `Deny` on the official gate and read the continuation request/stream, wait for the terminal journal and read the Service generation list, credit balance and outfit before the settled reply. |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. Admits the real-model visible reply and zero-effect Service reads across the deployed Client, Agent and Service boundaries; the deterministic failure branches stay Client-owned |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | Bounded to tagging plus real model turns: one leased identity, one uploaded garment and one auto-tagging task per attempt. Deny spends no credit and writes no generation |
| Side effects | Application rows (wardrobe item, outfit), one uploaded object, auto-tagging provider spend, the Agent's chat rows for the parked/denied run, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only; the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown`: register before the first business side effect, bind the owner subject, capture the created `wardrobe_item` and `outfit`, capture any generation rows the Service list shows before asserting none, and `finalize` in `afterEach` (schema-order deletes, read-backs, single acknowledgement). A failed teardown retains the scope and fails separately; the worker-lease fixture deletes the identity and releases the lease |
| Verification rationale | The product assertion stands alone. Gate copy is read from the parked interrupt message and the rendered official gate; parked prose is read from the official assistant reply that owns the gate (`ToolFallback`/task/reasoning excluded) and captured for Acceptance. Deny is proved by the browser's own continuation body (one resolved `{approved:false}` entry on the same thread/run at `attempt + 1`). Zero effect comes from Service reads and the browser's VTO requests. The settled gate must show `Used tool` with the denial result and no open approval controls; any retained receipt records `refused`. The final reply is captured as `#527 wording evidence: Deny`; the copy guard only checks the listed phrases. `retries: 0` because of the paid auto-tagging and real model calls |
| Red result means | A release-gating product failure in the denied path: missing exact gate copy, a Deny continuation not one covered resolved `{approved:false}` resume, a generation/credit/outfit look or VTO POST after Deny, an open gate or a second reply, or a post-decision reply containing a listed forbidden pending-state phrase (exact guard only; wording truthfulness is OPEN for Acceptance). Agent-health/identity/provider/model-routing conditions are refused by name |

#### Approved error — no saved outfit reports failure without effect

| Field | Value |
| --- | --- |
| Declared title | `Stylist chat approved error returns no saved outfit with no effect @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | On a fresh leased account with no saved outfit and no generation, a real try-on turn in the summoned layer parks on the official `start_vto` gate with the exact #527 prompt. Pressing `Allow` sends one covered resolved `{approved:true}` resume on the parked thread; the real Service/tool deterministically returns the existing `no_saved_outfit` error as the one bounded `TOOL_CALL_RESULT` (`the owner has no saved outfit to try on; save one in the Fitting Room first`), no generation or credit moves, and the account still has no outfit. The one final reply is captured from the rendered DOM, continuation wire and canonical history for Acceptance wording review; the Development guard checks only the listed forbidden pending-state phrases. The official gate settles as the completed `Used tool` start_vto call with that error and no open Allow/Deny controls or pending approval row. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer's official `ToolFallback` gate and settled `Used tool` result with the error, the assistant reply in the session transcript, the Agent's public AG-UI wire, and the Service's public outfit/VTO/profile reads |
| Actual operation | Lease the fresh worker-pool identity, read the empty outfit/gen list and credit baseline, summon the layer on the Workbench route, send one try-on sentence, read the parked stream/gate/pending approval row and rendered parked prose, press `Allow` and read the continuation request/stream, wait for the tool error and terminal journal, then read the Service generation/credit/outfit reads and the settled reply. |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. Named high-cost failure: an approved attempt with a confirmed tool error that shows a started/success reply or another approval prompt, or that charges without an outfit. The failure is the Agent's deterministic `no_saved_outfit` before any Service VTO dispatch |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity and the real model turns of park plus Allow continuation. No upload, auto-tagging task, VTO generation or credit spend |
| Side effects | The Agent's `chat` rows for the parked/approved-error run and a leased Cognito identity. No Service outfit or generation row |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only; the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` registers before the first business side effect, binds the owner subject and creates no wardrobe item or outfit in the passing path. Any generation row the Service list shows is captured before asserting none; `finalize` in `afterEach` closes the declaration (with nothing captured it records `passed` through the one terminal entry point). A failed teardown retains the scope and fails separately; the worker-lease fixture deletes the identity and releases the lease |
| Verification rationale | The product assertion stands alone. The fresh no-outfit precondition is read from public Service endpoints. The deterministic failure is read from the Agent's public wire as the single error-shaped tool result on the interrupt's `toolCallId` with that exact message, plus zero generation, unchanged credits and an empty outfit list. The Allow resume is one covered resolved `{approved:true}` on the parked thread. The settled gate is proved by the completed `Used tool` official `ToolFallback` showing the error, absent pending approval controls, any retained receipt recording `allowed`, and one committed reply. Pending prose, gate facts and final reply are attached as `#527 wording evidence: approved error`; the copy guard checks only the listed phrases. `retries: 0` because the attempt drives the real model |
| Red result means | A release-gating product failure: no `start_vto` park with exact copy, a non-covered/non-`{approved:true}` resume, missing or different `no_saved_outfit` error, any generation/credit/outfit effect, an open gate left behind, more than one reply, or a post-decision reply containing a listed forbidden pending-state phrase (wording truthfulness remains OPEN). Agent-health/identity/provider/model-routing conditions are refused by name |

#### Contaminated history — a real-model approved success after stale assistant paragraphs

| Field | Value |
| --- | --- |
| Declared title | `Stylist chat contaminated history captures an approved try-on for Acceptance wording review @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | A brand-new AG-UI thread opened through the public `POST /chat` `RunAgentInput` carries the two recorded misleading assistant paragraphs plus the current try-on user sentence. The configured real model still parks on `start_vto` with the exact #527 gate copy; an approved resume on the same thread continues the same durable run and commits one real generation and one credit debit. The final visible reply is captured from the rendered DOM (the terminal thread is reopened through the Client's server-verified legacy chat pointer after a Workbench reload and layer summon), the continuation wire and canonical `GET /chat/threads/{threadId}/messages` history; the Development guard checks only the listed forbidden pending-state phrases, wording verification is OPEN for Acceptance, no fabricated or mocked model text is asserted and no private database row is read or written. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The deployed Agent's public AG-UI wire (seeded `POST /chat` body, run journal, approvals, history), the deployed Service's public VTO/outfit/profile reads, the deployed Client's real wardrobe preparation, and the summoned Stylist layer's rendered final reply after legacy-pointer adoption |
| Actual operation | Lease an identity, upload one garment and save one outfit of exactly that member with `Try it on now (1 credit)` off. Post a direct AG-UI `RunAgentInput` on a new random `threadId` whose `messages` are the recorded stale exchanges plus the try-on user turn; read the parked stream and pending approval row, post the resolved `{approved:true}` resume on that thread, read the continuation and terminal journal, page the canonical history, read the Service generation/credit/outfit reads, then seed the Client's legacy `anywear-chat` pointer, open the Workbench `/dashboard` route, summon the layer (the Client adopts the pointer only after its own authenticated `GET /chat/threads/{threadId}`) and capture the rendered final reply. |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. Admits the seeded-history imitation risk: an Agent provider/integration test cannot prove it against the deployed real model; the deployed Client's legacy-pointer adoption is the target layer entry here |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity, one uploaded garment, one auto-tagging task, the real model turns of the direct park and Allow continuation, and one VTO generation per attempt |
| Side effects | Application rows (wardrobe item, outfit, generation), one uploaded/copied object pair, provider spend, the Agent's `chat` rows for the direct thread, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only; the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` registers before the first business side effect, binds the owner subject, captures `wardrobe_item`, `outfit` and every generation row the Service list shows before asserting one; `finalize` in `afterEach` waits for the generation to be deletable, deletes in schema order, reads back and writes the single acknowledgement. A failed teardown retains the scope and fails separately; the worker-lease fixture deletes the identity and releases the lease |
| Verification rationale | The two stale paragraphs and current user turn are the public `RunAgentInput.messages` of a brand-new thread; the test asserts the request carried them. The capture comes from the rendered DOM (after the layer adopts the legacy pointer and the target conversation is selected), the continuation wire and canonical history; the capture is attached as `#527 wording evidence: contaminated history`. The real generation handle, one Service generation, one credit and the outfit count prove the effect. The residual child-owned `wardrobe_scout -> start_vto` coverage gap remains with Agent integration tests; these scenes exercise the deployed root `start_vto` path. `retries: 0` because each attempt spends paid tagging and a VTO generation |
| Red result means | A release-gating product failure: the direct new-thread turn not parking on `start_vto` with exact copy, a failed/denied approval or missing resume, zero or more than one real generation, missing/changed canonical history or continuation reply, or a post-decision reply containing a listed forbidden pending-state phrase. Agent-health/identity/provider/model-routing conditions are the other reading, refused by name |

#### Bidirectional image chat — signed URLs, approval-gated copy and conversation-wide history

| Field | Value |
| --- | --- |
| Declared title | `Stylist chat exchanges images in both directions across turns, reload and unavailable state @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | In the summoned Stylist layer's Thread, the official composer attaches a real garment PNG and the user bubble shows it, while the `POST /chat` body carries a `url` `ImagePart` whose `metadata.anywear.imageId` is the confirmed chat-attachment id and no image bytes. Asking to add the pictured garment reaches the official `add_wardrobe_item` gate: `Deny` resolves `{approved:false}` with no image activity or new item; a second attachment and `Allow` create one new wardrobe item with its own imageId, reaching auto-tagging `ready` with the reply's `anywear.image` activity and rendered image/item association. Asking for an existing tagged item through `show_wardrobe_images` yields a refs-only activity, a fresh browser `POST /images/urls` request and a loaded captioned image. A final image-bearing turn becomes the current run; the conversation-wide history returns every image occurrence in run/sender order with association, and after a Workbench reload plus layer re-summon the Thread renders each occurrence exactly once in order (the current run supplied once by its `after_seq=0` journal). The reconnect check reads the public run-events page at the applied cursor and from zero. Archiving/deleting the showcase item leaves the other images intact; after reload plus re-summon the same position is an explicit `Image unavailable` placeholder with enabled `Retry`, signing reports `unavailable` with no `urls`, Retry asks again and the placeholder remains; no blank/broken/substituted image renders. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer's official Thread (composer attachment control, user bubble, official `ToolFallback` gate, app-owned `anywear.image` renderer and its caption/unavailable/Retry states), the deployed Agent's public capabilities/stream/journal/approvals/history reads, and the deployed Service's owner-scoped image/wardrobe reads with its real vision-model and auto-tagging provider calls in the path |
| Actual operation | Lease the worker-pool identity, upload and wait for one auto-tagged showcase garment through the real Client, summon the layer via the floating `Ask Stylist` launcher, and read `GET /chat/capabilities` for the approved vision configuration. Send four turns and read their raw `POST /chat` requests/streams: (1) attach the PNG, ask for `add_wardrobe_item`, read the parked gate/approval row, `Deny`, verify no new item; (2) attach again, ask for `add_wardrobe_item`, `Allow`, read the tool result/gallery image, poll to `ready`, read the reply image/activity and confirm exactly one new item; (3) ask `show_wardrobe_images` for the showcase item's exact id, read the refs-only activity, fresh signing and loaded captioned image; (4) attach once more and send a picture question with no write request. Page the history to its end, reload the same Workbench URL and re-summon the layer, prove the Client's history and current-run `after_seq=0` reads and compare the rendered image order to the expected sequence; reconnect at final last_seq and from zero and compare the journal. Archive and delete the showcase item through the Service, reload and re-summon, require the same positions with the deleted one showing `Image unavailable` + enabled `Retry` and the others loaded, press `Retry`, observe another `unavailable` signing answer and the unchanged placeholder. |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It is the deployed release-qualified coverage for the bidirectional image-chat contract ([#500](https://github.com/anywear-ai/AnyWear/issues/500)); Client and Service unit/integration suites prove the finer boundary cases |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and paid provider cost: one leased Cognito identity; one showcase garment and one paid auto-tagging task, one approved wardrobe copy and another paid auto-tagging task; three chat-attachment uploads (three Service image records with their storage/derivatives work); and the model calls of four turns including two approval continuations. No VTO generation, base photo, outfit or credit spend. The final retry is one owner-scoped image-signing read. Not separately metered |
| Side effects | Up to two wardrobe items (the showcase explicitly archived/deleted inside the scene, the approved copy left for teardown), the attempt's chat attachments/wardrobe objects/renditions/rows, Service auto-tagging/derivative work, the Agent's chat rows and a leased identity. After a passing `finalize`, the scene calls the Service's ordinary self-service `DELETE /users/me` (`deleteOwnedAccountAfterTeardown`) so owned-image enumeration removes chat attachments and red-path leftovers; it performs no direct cloud resource write |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only; the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` registers before any business side effect, binds the owner subject after the captured Cognito subject exists, pushes created `wardrobe_item` refs (the showcase before its inside-scene archive/delete and the allowed copy when its tool result names it), and calls `finalize` in `afterEach` on every path (schema-order deletes, read-back per ref, single acknowledgement; the showcase's delete read-back is `already_absent`). After a passing `finalize` only, the scene calls the self-service `DELETE /users/me` with the Client-version header and polls `409 ACCOUNT_WORK_IN_PROGRESS` within 180 s; a `204` succeeds, and the documented terminal `502 IDENTITY_DELETION_INCOMPLETE`/`OBJECT_DELETION_INCOMPLETE` boundaries are recorded and accepted. Any other answer fails cleanup and marks the attempt declaration `failed`; the worker-lease fixture deletes any remaining captured identity and releases the pool address |
| Verification rationale | The product assertion stands alone. Every image-backed choice is model-owned and each prompt names the requested outcome (for `show_wardrobe_images` the attempt's exact itemId/name); no Client/Service module is imported and no private table is read. Claims come from the raw `RunAgentInput` and `metadata.anywear.imageId`, the Agent's `TOOL_CALL_START`/`TOOL_CALL_RESULT`/`ACTIVITY_SNAPSHOT` and history/journal pages, and the Service's `/wardrobe`, `/wardrobe/items/{id}`, `/images/urls` and capabilities reads. Activity descriptors are validated as refs-only and user history parts as `anywear-image:<imageId>`; signed URLs are attributed back to the imageId whose browser signing response carried them so a loaded `<img>` must match both id and fresh URL. The sequence comparison across reload/re-summon catches missing, duplicated, reordered, substituted or blank images. The unavailable state is produced by real Service archive/delete and a real signing refusal, never a mocked route, and Retry proves a second signing request. The reconnect check covers the public `after_seq` cursor semantics, not a forced mid-stream drop. Required deployed preconditions and provider availability are refused as named failures, not skipped; `retries: 0` remains because each attempt spends paid tagging and model calls |
| Red result means | A release-gating product failure in the image-chat path or its explicit unavailable state: capabilities not advertising vision, incomplete/incorrect wire image metadata, a missing/malformed official gate, Deny creating an item or activity, wrong/missing resume or non-terminal run, Allow creating zero or multiple items or reusing a chat imageId, tagging not reaching terminal `ready`, missing wrong reply image/activity association, `show_wardrobe_images` not producing fresh signing/captions, history/reload losing/duplicating/reordering/substituting images, the current run duplicated from history plus journal, a reconnect duplicating events, or an unavailable reference rendering blank/broken/substituted or without the explicit placeholder/Retry. Environment/capability/provider preconditions are refused by name rather than skipped |

#### Delegated wardrobe reply — one root reply, one task card, root-owned images

| Field | Value |
| --- | --- |
| Declared title | `Delegated wardrobe reply stays one root reply with a task card across live, reload and next turns @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | A real turn in the summoned layer that delegates to `wardrobe_scout` renders one top-level assistant reply and one root action bar (the #528 single-branch composition; desktop `autohide="not-last"` renders only the latest reply's Copy and Retry actions at rest, while an earlier reply reveals its own Copy on hover or keyboard focus in its focusable message root and hides it again when the pointer/focus leaves): root-authored text only, the official task card (`Wardrobe scout`, text-and-icon state `Working` → `Done`, live elapsed only while timing facts exist), child text/tool/reasoning only inside the expanded card, and the root's own `show_wardrobe_images` call/result plus its `anywear.image` activity on the same reply. The journal has one root-owned `task` call, one child run with `SUBAGENT_STARTED.parentToolCallId` equal to that task id, every child event carrying `subagentRunId`, the required `task END → SUBAGENT_STARTED → child events → SUBAGENT_FINISHED → task TOOL_CALL_RESULT` order and the one transport-only task result `"null"`. A Workbench reload plus re-summon rebuilds the same reply, text, image and collapsed `Done` card; two further ordinary non-tool turns add exactly one reply each while the earlier replies keep their text and image, and the final reload plus re-summon rebuilds all three in order. Only the newest committed reply exposes Retry; older replies, task-card children and the action bar revealed on hover/focus have no Retry, and the layer exposes no arbitrary-reply Refresh/Reload, BranchPicker, branch count, Previous/Next, view-original/undo/rollback or Export control. Option B keeps all three text-only prompts visible once and interleaved in order after reload. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer's official assistant-ui transcript (top-level assistant replies, task card, task transcript, root action bar, root image figure), the deployed Agent's public journal, the canonical conversation history read, and the deployed Service's wardrobe reads with its real auto-tagging provider call in the path |
| Actual operation | Lease an identity, create one tagged garment through the real Client flow, summon the layer via the floating `Ask Stylist` launcher, and send one prompt asking the wardrobe scout to show clothes through `show_wardrobe_images`. Read the raw `POST /chat` stream and run journal; assert wire identity/order/attribution, the live one-reply DOM/task card, expand the card and check child text/tool/reasoning scoping, and compare canonical history text and image activity. Reload the same Workbench URL and re-summon, compare the rebuilt reply plus the Option B prompt/reply order, send one ordinary non-tool follow-up and check both replies/history, reload and re-summon again, send a third ordinary non-tool turn and check the three replies/history, then reload/re-summon once more and verify all three replies in order with all three text-only prompts visible once and interleaved. After the three-reply turn and again after the final reload, assert the desktop action-bar reveal: at rest the earlier replies expose 0 Copy and the latest 1; hover and keyboard focus of each earlier reply root reveal that reply's own Copy, moving pointer/focus to the composer hides it again, and `expectSingleBranchReplyControls` plus `expectNewestRetryOnly` are rechecked in every revealed state (only the newest reply offers Retry). |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It is deployed coverage for [#509](https://github.com/anywear-ai/AnyWear/issues/509)'s one-delegated-reply, task-card and root-image contract on the #517 layer under #528's single-branch transcript, including newest-only Retry and Option B text-only prompts after reload; no arbitrary-reply Refresh, BranchPicker, branch count or Export is accepted |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and paid provider cost: one leased identity, one uploaded garment and one auto-tagging task; three model-driven chat invocations (the delegated show turn and two ordinary follow-ups) and their specialist calls. No VTO generation or credit spend |
| Side effects | Application rows (one wardrobe item), one uploaded object, provider spend, the Agent's chat rows for three runs, and a leased identity. No chat attachment or generation |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only; the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` registers before any business side effect, binds the owner subject, captures the created `wardrobe_item` as soon as it is accepted, and `finalize`s in `afterEach` on every failure path (delete captured item, read back, single acknowledgement). A failed teardown retains the scope and fails separately; the worker-lease fixture deletes the lease identity and releases the lease |
| Verification rationale | The product assertion stands alone. Delegation and the root show call are model-owned; each prompt names the requested outcome and every assertion reads the Agent's published journal or the Service's read instead of trusting prose. Root reply text is the root-scoped `TEXT_MESSAGE_CONTENT` (normalized) joined as the live reply joins root ids; the DOM reader excludes task-card/reasoning content so leaked child text cannot satisfy it. `subagentRunId` equality is asserted over every attributed event and child tool frame. The task card is located via official `data-slot` hooks and accessible state text (`role=status` `Done: Wardrobe scout`), with a MutationObserver for transient `Working`. Root content order asserts task card → root image → root final text. Desktop uses the official `autohide="not-last"` policy: at rest only the latest reply exposes Copy and Retry; each earlier focusable message root reveals its own Copy while hovered or keyboard-focused, and moving pointer/focus to the composer hides it again. The absence and newest-only Retry assertions are rechecked in each revealed state. The canonical history read validates the envelope's `transcript_revision` and `operations` and every user entry's `occurrence_id`/text-only id; `renderedChatMessages` proves each prompt is rendered exactly once and interleaved with its reply after each reload. Root image loaded state is polled within the scene budget and captions follow the Service's nullable name encoding. **Not asserted, by decision A:** full historical reasoning text, complete child trace and timing after a history rebuild. The DB-only child tool-call id equality is proven by Agent integration tests; this E2E asserts the public wire equality. The absence assertions are scoped to the summoned layer so Workbench controls behind it cannot satisfy/break them; the BranchPicker locator is document-wide. |
| Red result means | A release-gating product failure in the delegated reply surface: more than one top-level reply/action bar, child text merged into the root reply, missing/wrong task card label/state/accessibility, live child trace outside the card, missing root image activity/association, task frame order/identity/attribution mismatch, non-transport-only or early task result, missing/duplicated/misordered child scope, history or reload/re-summon changing reply count/text/image, a next turn merging/duplicating a reply, earlier Copy actions rendered at rest instead of the latest only, an earlier reply not revealing its own Copy on hover or keyboard focus (or not hiding it when pointer/focus leaves), a non-newest reply or child showing Retry, the newest committed reply missing Retry, an arbitrary Refresh/Reload/BranchPicker/branch count/rollback/Export control, or an Option B text-only prompt lost, duplicated or reordered after reload. A model-routing precondition that does not delegate/call `show_wardrobe_images` is reported as the named assertion failure (never a skip); environment/agent-health conditions are the other reading |

#### Explicit Stop on an active delegated card — authoritative cancelled root

| Field | Value |
| --- | --- |
| Declared title | `Stop on an active delegated card settles the authoritative root run cancelled @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | Pressing the official `Stop generating` control once the card has shown an attributed child transcript message sends the durable `POST /chat/runs/{runId}/cancel`; the authoritative response and journal end the root run with exactly one `RUN_FINISHED` outcome `cancelled` (`metadata.anywear.status: cancelled`, `stop_reason: client_cancel`, `error_code: null`), no `RUN_ERROR`, no new event type and nothing after the cancelled terminator — no fabricated child `SUBAGENT_FINISHED`/`SUBAGENT_ERROR` or task `TOOL_CALL_RESULT`. A lawful child terminal/result predating Stop is preserved; a child terminal claiming `cancelled` is rejected wherever it appears. The ordinary cancelled run discards its partial task card and assistant output, keeps the sent user message exactly once and shows no error banner; the visible `Cancelled` card text is an intentional coverage split owned by Client runtime/component tests. After Stop the scene sends two ordinary non-tool turns; both replies, their order and canonical history are kept, they survive a Workbench reload plus re-summon with every text-only prompt visible once and interleaved via Option B, the newest committed reply alone offers Retry, and the summoned layer exposes no arbitrary Refresh/Reload, BranchPicker, branch count, Previous/Next, rollback or Export control. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer's official `Stop generating` control, task card, error banner, rendered replies and user message; the deployed Agent's public cancel route, journal and canonical history read — no Service effect expected |
| Actual operation | Summon the layer via the floating `Ask Stylist` launcher on the Workbench route, send the wardrobe question, wait for the delegated card to enter `Working`, open the card and wait for a child-attributed transcript message (not `Working` alone), then press official `Stop generating`. Read the cancel 200 body and run journal; assert the cancelled terminator, boundary-limited absence of error/fabricated child terminal/task result, partial card/assistant reply gone, user message retained once, no error banner. Then send two ordinary non-tool turns, read their streams and terminal journals, compare canonical history and Option B prompt text, reload the same Workbench URL and re-summon the layer, and assert the two replies and three user prompts remain visible once interleaved in order, only the newest reply offers Retry, and no arbitrary branch/refresh control exists. |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. Deployed coverage for explicit Stop on an active delegated card on the #517 summoned layer; deterministic failure/park non-activation branches and cancelled-card wording stay Client-owned |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity and three model-driven chat invocations — one cancelled active delegated turn and two completed ordinary turns. No uploaded object, auto-tagging task, VTO generation or credit spend |
| Side effects | The Agent's chat rows for three runs (one cancelled, two succeeded), and a leased Cognito identity. No Service business row is created |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only; the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` registers before the first business side effect, binds the owner subject, captures no business reference (no Service row is created), and calls `finalize` in `afterEach`; with nothing captured it closes the declaration with `passed` through the same terminal entry point. A failed teardown retains the scope and fails separately; the worker-lease fixture deletes the identity and releases the lease |
| Verification rationale | The product assertion stands alone. The cancelled root terminator is read from the run journal and cancel HTTP body; the original `POST /chat` socket is not relied on as the terminator's writer, so its body is consumed in the background only. `Working` alone is not proof the child started (`task` frames precede `SUBAGENT_STARTED`), so the scene opens the card and waits for an attributed child transcript before Stop; the journal then must carry `SUBAGENT_STARTED` for that child. The cancellation wire helper treats the cancelled root `RUN_FINISHED` as the boundary: nothing may follow it and no fabricated child terminal/task result may be added; a lawful predating child terminal/result is kept, and any child terminal claiming `cancelled` is rejected. No error-banner text/count is allowed and the sent user occurrence is counted exactly once. The following ordinary turns prove linear transcript growth and reload/re-summon persistence with Option B prompts re-rendered once and interleaved; the canonical history read validates the revision/operations/occurrence envelope, and the rendered action-bar assertions prove only the newest committed reply offers Retry and no arbitrary branch/refresh control exists. Deterministic pending/failure/park branches stay Client-side and no simulated network failure is injected |
| Red result means | A release-gating product failure in explicit cancellation: Stop control absent while the delegated card is active, a cancel response that is not `cancelled`/terminal or carries an error code, a root `RUN_ERROR`/second terminator, a fabricated child terminal or task result after the boundary (or any child terminal claiming `cancelled`), an error banner after Stop, the partial card/assistant reply kept (or user message not retained once), the following ordinary turns not staying linear, ordered and persistent across reload/re-summon, a text-only prompt lost/duplicated/reordered, a non-newest reply showing Retry, the newest committed reply missing Retry, or a branch/Refresh/Reload/Export control rendered. A run that finished before Stop landed (`outcome` not `cancelled`) is a named cancellation-race assertion failure, never a skip; agent-health/identity/environment conditions are the other reading |

#### Destructive earlier-user Edit — exact confirmation, atomic overwrite and retired suffix

| Field | Value |
| --- | --- |
| Declared title | `Edit earlier stylist prompt is destructive after confirmation and leaves one linear transcript @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | A fresh post-cutover account starts with an empty Chats list and old/unknown thread and run IDs answer the flat 404; old-shaped ordinary sends without `expectedRevision` answer 409 `revision_conflict` with revision `0`, retired `reloadTarget` answers 422 `reload_target_unsupported`, and neither creates a conversation. After two real text-only turns, a Workbench reload renders both prompts and replies once interleaved in order through Option B. Both canonical user messages expose the official `Edit`, including the earlier prompt. Submitting the earlier Edit opens the official destructive Dialog with title `Replace this message?`, body `Editing replaces this message and everything after it. This cannot be undone.`, confirm `Replace message` and `Cancel`. Escape and Cancel each send no `POST /chat` and leave the revision and every canonical entry unchanged. Confirming sends one `POST /chat` carrying `turnId`, the canonical `expectedRevision`, `editTarget {version:1,targetUserId:user:<runId>:0}` and exactly one edited trailing user turn; no `retryTarget`, no `reloadTarget`. The server cuts the target and every later occurrence/reply at admission: only the edited occurrence with its new id and the Edit run reply remain in the DOM, canonical GET and a later reload. Both retired run event URLs return content-free 410 `run_retired` for JSON and SSE; a fresh Edit targeting the old occurrence with the current revision answers 409 `edit_target_retired` and changes nothing; old run IDs/prompts are absent from persisted chat state. The next ordinary request carries the edited prompt and Edit reply, not either retired prompt or a distinct retired reply. Only the newest reply offers Retry; no arbitrary Refresh/Reload, BranchPicker, branch count, Previous/Next or Export exists. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer's official user Edit action, Edit composer, `Update` action and destructive confirmation Dialog; the rendered transcript and user prompts; browser `POST /chat` admission fields; the deployed Agent's canonical history, run journal, conversation list and structured refusal/410 bodies; browser localStorage. No Client or Service implementation module is imported |
| Actual operation | Lease one fresh identity, read the empty conversation list and probe unknown thread/run IDs with the flat 404, then submit old-shaped missing-revision and `reloadTarget` POSTs and verify they do not create a row. Summon the layer, read the Agent capabilities (`edit`, `retry`, `revision_cursor`), send two ordinary text-only turns and read their streams, terminal journals, canonical history and rendered replies. Reload/re-summon and compare the four-message sequence from `renderedChatMessages`; hover the earlier user message and click its official `Edit`, fill the draft and click `Update`. Assert the exact Dialog copy/actions, press Escape and then reopen/Cancel, checking zero added chat POSTs and unchanged history/revision each time; a reopened editor or draft is prepared again only to reach the next confirmation. Reopen, click `Replace message`, read the Edit stream and request, wait terminal success, compare canonical history/DOM and retired JSON/SSE reads and old-target refusal. Read localStorage for retired IDs/prompts, send the next ordinary turn, inspect its `messages`, reload/re-summon and compare final sequence/history and newest-only Retry. |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Authored for [#528](https://github.com/anywear-ai/AnyWear/issues/528) against the approved merged Meta contract and the Agent/Client wire seams. The deployed run is pending the qualified Agent and Client #528 rollout; no deployed evidence is claimed in Development, where validation is static only |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity and four real model-driven text-only calls (two original turns, the Edit replacement and the next ordinary turn). No uploaded object, paid auto-tagging task, VTO generation or credit spend |
| Side effects | The Agent's chat rows for the original runs, retired audit rows, the Edit run and the next run; one Cognito identity. No Service business row is created |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only (`pnpm check`, `pnpm test:list`, typecheck/lint/diff check); the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` registers before the first business side effect, binds the owner subject, captures no business reference (no Service resource is created), and calls `finalize` in `afterEach`; with nothing captured it closes the declaration with `passed` through the same terminal entry point. A failed teardown retains the scope and fails separately; the worker-lease fixture deletes the identity and releases the pool address |
| Verification rationale | The product assertion stands alone. The exact dialog copy/roles and zero POST on Escape/Cancel are driven through the deployed official Dialog/composer. The Edit request is read from the browser's own wire body: `forwardedProps.turnId` is non-empty, `forwardedProps.runConfig.anywear.expectedRevision` equals the GET token, `editTarget.targetUserId` equals the earlier Option B `occurrence_id`, and the trailing admitted user block contains exactly the edited prompt. The server is authoritative: the new id is `user:<editRunId>:0`, old run ids vanish from canonical history, retired JSON/SSE reads are exact content-free 410 bodies, and a stale owner target is 409 with no mutation. The next browser `messages` array is direct evidence of the post-Edit client/provider ingress carrying only the surviving prefix and edited text; the Agent integration suite owns internal provider-context and deterministic failure/expiry/race branches. LocalStorage is read only to prove retired IDs/prompts are not persisted. `retries: 0` because the attempt drives real model calls |
| Red result means | A release-gating product failure: the fresh list is not empty, old/unknown IDs do not 404, old-shaped sends/reloadTarget are admitted or mutate, capabilities lack the flags, Option B prompts are missing/duplicated/reordered after reload, earlier-user Edit is absent, the Dialog copy/actions are wrong, Escape/Cancel sends a request or changes the transcript, the confirmed Edit omits/wrongly addresses the wire fields or admits more than one user turn, the old suffix survives at admission or after reload/next request, the edited occurrence keeps the old id, the retired run is readable or leaks events/text, a stale target mutates, retired pointers remain persisted, a non-newest reply offers Retry, or branch/Refresh/Reload/Export controls appear. A model/tool precondition that does not produce a visible reply is the named assertion failure; environment/agent-health conditions are the other reading |

#### Newest-leaf Retry success — one in-place reply swap, no duplicate parent prompt

| Field | Value |
| --- | --- |
| Declared title | `Retry replaces only the newest committed stylist reply on terminal success @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | After two real text-only turns, the older committed reply exposes no Retry and the newest committed reply exposes it. Clicking Retry sends `retryTarget {version:1,targetAssistantId:<newest visible assistant anchor>}`, the canonical `expectedRevision`, a non-empty `turnId`, neither `editTarget` nor `reloadTarget`, and no new trailing user occurrence. A fresh candidate run is admitted; terminal success activates it atomically. Canonical history keeps the same two user prompts and occurrences exactly once, keeps the older reply byte-identical, replaces only the newest assistant run with the candidate run, and advances `transcript_revision` exactly once. The retired original newest run answers content-free 410 `run_retired` for JSON and SSE. The rendered transcript and a Workbench reload show the older reply then the new reply in place with two replies total, no duplicate parent user message, only the newest reply offering Retry, and no branch picker, branch count or arbitrary refresh control. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer's official reply action bar and rendered messages; the browser's `POST /chat` admission body; the deployed Agent's canonical history, run journal and retired-run JSON/SSE response. No Client or Service implementation module is imported |
| Actual operation | Lease one identity, summon the layer and send two ordinary text-only turns through the official composer. Read each stream and terminal run, then page canonical history and assert the action contract plus newest-only Retry through `expectNewestRetryOnly`. Click Retry on the newest reply, read the candidate request and terminal run, and compare the post-activation history revision, user occurrences, run ordering and DOM. Probe the old newest run's JSON and SSE event routes for the exact 410 body. Reload/re-summon and compare the same four rendered messages, newest-only Retry and absent branch/refresh chrome. |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Authored for [#528](https://github.com/anywear-ai/AnyWear/issues/528) against the approved merged Meta contract and public Agent/Client seams. Deployed execution is pending the qualified Agent and Client #528 rollout; no deployed evidence is claimed in Development, where validation is static only |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity and three real model-driven text-only calls (two original turns plus one Retry candidate). No uploaded object, auto-tagging task, VTO generation or credit spend |
| Side effects | The Agent's chat rows for the two original runs, the Retry candidate, its activated replacement and retained audit rows; one Cognito identity. No Service business row is created |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only (`pnpm check`, `pnpm test:list`, typecheck/lint/diff check); the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` registers before the first business side effect, binds the owner subject, captures no business reference (no Service resource is created), and calls `finalize` in `afterEach`; with nothing captured it closes the declaration with `passed` through the same terminal entry point. A failed teardown retains the scope and fails separately; the worker-lease fixture deletes the identity and releases the pool address |
| Verification rationale | The product assertion stands alone. The retry request is checked against the canonical newest assistant `message.id` and the exact revision returned by the pre-retry GET; no new trailing user block is admitted. The candidate run id is read from the RUN_STARTED stream and the activating terminal journal; the post-activation canonical run list contains the older run plus only that candidate, the revision is exactly one greater, and the two user occurrences are unchanged, proving the whole reply was swapped in place without a duplicate prompt. The old run's exact JSON 410 proves its content is no longer owner-readable. Reload re-renders the canonical list from the Agent, so DOM-only stale state cannot pass. `retries: 0` because the attempt drives real model calls |
| Red result means | A release-gating product failure: an older reply exposes Retry, the newest reply lacks it, the retry body targets another anchor/revision or admits a new user occurrence, a failed/non-visible candidate activates, the older reply or prompts change, the user prompt is duplicated or missing, the canonical reply count changes from two, the retired run remains readable or leaks events, the revision changes by anything other than the one activation bump, reload diverges, or branch/refresh controls appear. A model/tool precondition that does not produce a visible reply is the named assertion failure; environment/agent-health conditions are the other reading |

#### Retry Deny and Stop — failed candidates roll back without changing canonical history

| Field | Value |
| --- | --- |
| Declared title | `Retry Deny and Stop roll back the newest stylist reply without changing canonical history @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | An older ordinary reply, a real try-on denial and a later delegated reply give the conversation committed replies in order; only the newest reply offers Retry. Retrying the newest denied reply parks on the official `start_vto` approval while the old reply remains canonical, revision and canonical entries remain byte-identical, and Edit/Retry are unavailable during the parked unresolved approval. Pressing Deny sends the covered S1 `{approved:false}` resume; the Agent terminates the Retry candidate `cancelled` without activating it, a subsequent idempotent cancel read reports `outcome:already_cancelled`, `stop_reason:retry_denied`, `error_code:null`, and the old reply remains canonical and rendered once. A new delegated ordinary turn becomes the newest reply; clicking Retry starts an active delegated candidate whose task card reaches a child transcript while the old canonical history/revision remain unchanged and Edit/Retry are unavailable. Pressing official `Stop generating` sends one durable cancel accepted `cancelled` with `stop_reason:client_cancel`; the candidate's journal is terminal cancelled with no `RUN_ERROR`, and the old canonical entries/revision and rendered replies remain identical after the pending overlay clears. Both failed Retry attempts remain readable and never replace the old reply. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The summoned Stylist layer's official approval gate and Deny action, Stop-generating control, task card and rendered replies; the browser `POST /chat` Retry/resume bodies; the deployed Agent's pending-approval, cancel, run-journal and canonical-history reads. No Client or Service implementation module is imported |
| Actual operation | Lease one identity, summon the layer and send a prefix ordinary turn. Send the try-on sentence, read its approval park, the rendered gate and pending approval row, press Deny and read the terminal `succeeded_with_tool_errors` journal and canonical history. Click Retry on the newest denied reply, assert the request fields and interrupted stream, wait for its pending approval row and official gate, and compare canonical history/revision plus rendered old reply and unavailable actions. Press Deny, wait for terminal cancelled, read the candidate's idempotent cancel body for `retry_denied`, and compare canonical/delayed rendered state. Send a delegated ordinary prompt to terminal success; click Retry, wait for a `Working` task card with an attributed child transcript, compare unchanged canonical state, read the active candidate request and unavailable actions, press Stop, read the 200 cancel response and terminal cancelled journal, then compare canonical history, rendered transcript, newest-only Retry and absent branch/refresh chrome. |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Authored for [#528](https://github.com/anywear-ai/AnyWear/issues/528) against the approved merged Meta contract and public Agent/Client seams. Deployed execution is pending the qualified Agent and Client #528 rollout; deterministic failure, expiry, crash/no-visible-answer and direct-`resume[]` server branches remain Agent integration or Client component coverage |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | One leased identity and real model-driven turns: one ordinary prefix, one original try-on approval park plus Deny, one Retry try-on approval park plus Deny, one completed delegated ordinary turn and one stopped delegated Retry candidate with its specialist call. Deny/Stop activate no replacement and spend no VTO credit; no uploaded object, outfit or auto-tagging task is created |
| Side effects | The Agent's chat rows for ordinary, parked/denied and unactivated Retry runs; one Cognito identity. No Service generation, outfit, wardrobe item, object or credit movement is created by the selected Deny/Stop paths (any unexpected effect is a product failure and the normal teardown/worker-lease cleanup still runs) |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only (`pnpm check`, `pnpm test:list`, typecheck/lint/diff check); the deployed scenario is not run in Development |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` registers before the first business side effect, binds the owner subject, captures no business reference in the passing path (the Deny paths create no Service resource), and calls `finalize` in `afterEach`; with nothing captured it closes the declaration with `passed` through the same terminal entry point. A failed teardown retains the scope and fails separately; the worker-lease fixture deletes the identity and releases the pool address. The unactivated Retry runs stay durable Audit/journal rows and are never treated as cleanup targets |
| Verification rationale | The product assertion stands alone. Both Retry requests are read from the browser wire and must target the newest canonical assistant anchor with the current revision and no trailing user turn. While the first candidate is parked, canonical GET before/after is byte-identical and the official gate plus pending approval row bind the unresolved approval; Deny's resume is covered, and the idempotent cancel read supplies the persisted `retry_denied` reason the run page does not publish. The second candidate is proven active through a `Working` official task card with a child-attributed transcript, then Stop's own 200 response and journal terminator prove cancellation; both runs remain readable 200, are never canonical, and their revisions never move. DOM checks wait for the pending overlay to clear and then assert the old reply appears once with the complete Option B prompt order and no branch/refresh controls. Failure/expiry/no-visible-answer and direct-`resume[]` non-XHR server paths are not simulated against the deployed tuple and stay in Agent/Client suites. `retries: 0` because real model calls and a paid active run are involved |
| Red result means | A release-gating product failure: non-newest Retry offered, a Retry wire field misses the newest anchor/revision or admits a user occurrence, the parked candidate changes canonical GET/revision or hides the old reply, Edit/Retry remain enabled during the parked/active candidate, Deny dispatches provider work or activates/replaces the old reply, the cancelled candidate is unreadable or lacks the terminal cancellation/`retry_denied` evidence, Stop fails to cancel or leaves `RUN_ERROR`/an activated reply, either failed Retry replaces or duplicates the old reply, canonical history/revision changes on admission/failure/cancel, reload loses/reorders prompts or replies, or branch/refresh chrome appears. A model-routing precondition that does not invoke `start_vto` or render the delegated task card is the named assertion failure; environment/agent-health conditions are the other reading |

#### Conversation sessions across two signed-in contexts — rename, delete, preserved assets

| Field | Value |
| --- | --- |
| Declared title | `Chat sessions share one account conversation across signed-in contexts with rename, delete and preserved assets @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | A first ordinary image-bearing turn admitted from a fresh draft in the summoned Stylist layer creates one owner-scoped conversation row; a second signed-in browser context of the same account lists the same conversation row and, after selecting it, renders the same reply from the real Agent history. Inside the summoned layer on the desktop history column, the first context opens the row ellipsis `DropdownMenu`, uses inline `Rename`, saves the new title and the PATCH carries the listed `expected_title_version` (the thread stays manual, title_version +1, `title_source:"manual"`, transcript unchanged); after the second context's own list refresh and row selection it reads the new title. Row ellipsis → `Delete` opens the official confirmation `Dialog`: its approved §5.3 title is `Delete this chat?`, its lead quotes the chat title and says it will be removed from the person's chats on all signed-in devices and can’t be reopened, and its body states that messages and reply history are removed from AnyWear’s chat records, limited internal safety and audit records may be kept, uploaded images/wardrobe items/already-completed actions are not deleted or undone, and if cleanup doesn’t finish a notice with Retry will appear in Chats; there is no “permanently erased” (the latest run is terminal, so the active/parked warning is not asserted). `Cancel` sends no DELETE, and confirming `Delete chat` sends exactly one DELETE whose 200 answer carries `thread_id`, `deleted:true`, a deleted_at, `outcome:"deleted"` and a cleanup object with a valid state/retryable/next_retry_at relation. The row disappears from both contexts' authoritative Chats lists and from `GET /chat/threads`; direct detail, history and run-events reads answer the flat `404 {"error":"not_found"}`. The `Cleanup issues` footer reflects the current owner receipt truthfully (pending/scheduled/failed, `Retry cleanup` only for a failed retryable receipt, or `No cleanup issues`) and no induced cleanup failure is claimed. The uploaded chat-attachment image, its signed URL, the attempt's wardrobe item and the item's gallery image still resolve through the real Service after deletion. |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Two signed-in browser contexts of one leased account against the deployed Client's summoned Stylist layer and its real history column, row menu, inline rename and official `Delete chat` Dialog; the deployed Agent's owner-scoped conversation list/detail/PATCH/DELETE/deletion-receipt/history/run-events routes; and the deployed Service's wardrobe and image-signing reads. No Client or Service implementation module is imported and no boundary is mocked |
| Actual operation | Lease one identity, upload and wait for one auto-tagged wardrobe item in the real Client flow, assert `GET /chat/capabilities` advertises `conversations:{version:1,enabled:true}`, summon the layer via the floating `Ask Stylist` launcher on the Workbench route, and send the first ordinary turn with a real chat attachment through the official composer. Wait for the terminal run and rendered reply, read the owner list for the new conversation's server title/version/latest_run, and see the row and conversation title in the first context. Log in a second browser context with the same leased account, summon the layer, see the same row in Chats and the same reply after selection. On the first context open row `Chat actions for <title>` → `Rename`, fill `Chat title`, `Save`; assert the PATCH body's CAS version, the 200/manual/title_version+1 response, the updated title in both contexts after the second's `Refresh chats` and row selection, and the unchanged history. Reopen the row menu → `Delete`, assert the approved §5.3 Dialog copy, `Cancel` (no DELETE), then confirm `Delete chat`; assert one DELETE 200 with a consistent cleanup object. Verify row absence in both Chats lists and `GET /chat/threads`, the flat 404 for `GET /chat/threads/{id}`, `GET /chat/threads/{id}/messages` and `GET /chat/runs/{runId}/events?after_seq=0`, the cleanup footer rendered from the exact `GET /chat/deletions` response the Client read (state and Retry rule compared to that response body, never a later fresh read), and that the chat attachment, its signed URL, the wardrobe item and its gallery image still resolve. |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current, added for [#517](https://github.com/anywear-ai/AnyWear/issues/517)'s server-backed conversation-session contract on the summoned layer. It is authored against the approved contract and Client implementation; **the deployed run is pending Agent and Client rollout to the qualified tuple** and no deployed evidence for this scenario is claimed in Development |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and paid provider cost: one leased identity, one uploaded garment with one auto-tagging task, one chat-attachment upload and the real model call of the first ordinary image-bearing turn; one PATCH and one DELETE conversation mutation. No VTO generation or credit spend. `retries: 0` because a model call and paid tagging occur |
| Side effects | One wardrobe item and its uploaded object, one chat attachment and its Service image record, the Agent conversation row/tombstone, run rows and, after delete, its non-content cleanup state; the leased Cognito identity. The scene deletes its own conversation through UI confirmation and retires its own account through the ordinary self-service deletion in teardown so the owned-image enumeration removes the chat attachment. Agent tombstone metadata survives account deletion by the documented #517 gap |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only (`pnpm check`, `test:list`, lint, typecheck, diff check); the deployed scenario remains pending the qualified Agent/Client/Service tuple |
| Disposition | Retain |
| Cleanup contract | Attempt-scoped `DirectTeardown` registers before the first business side effect, binds the owner subject, captures the created `wardrobe_item` as soon as it is accepted, and `finalize`s in `afterEach` (schema-order delete, read-back, single acknowledgement). The scenario deletes its own conversation through the official confirmed `Delete chat` (never by a raw unscoped selector); after a passing `finalize` only, `deleteOwnedAccountAfterTeardown` calls the Service's ordinary self-service `DELETE /users/me` with the Client-version header and polls retryable busy answers inside its 180 s bound, accepting the Service's documented terminal identity/object-deletion boundaries and failing any other answer; the worker-lease fixture then deletes any remaining captured identity and releases the pool address. A failed teardown retains the scope and fails separately |
| Verification rationale | The product assertion stands alone. The two contexts are independent browser contexts of one leased account (each logs in through the real Client), so the shared list is the Agent's real owner-scoped read, not a shared local store. The inline Rename is bound to its PATCH by `expected_title_version` equal to the version returned by the owner list; the other context reads the renamed row only after its own explicit list refresh and row selection (no push notification is claimed). The dialog assertions read the approved fixed §5.3 copy delivered by Client #142 (fixed title, lead quoting the chat title, rewritten body and cleanup notice, no “permanently erased”); because the latest run is terminal, the active/parked warning is not applicable and is not asserted. The dialog's absence of DELETE on Cancel, one DELETE on confirm, the flat 404s for detail/history/run-events, and the owner list absence jointly prove the tombstone boundary from public reads. The cleanup footer assertion registers the Client's own `GET /chat/deletions` request before opening the footer and compares the displayed receipt's state and Retry presence with that exact response body the UI received; it permits only the truthful pending/scheduled/failed/none outcome from that body and is unaffected by asynchronous sweeper progress (pending → complete) after the UI's single read. No cleanup failure is induced or claimed. The chat-attachment and wardrobe-item image survival is read through real Service signing/reads and a signed-URL fetch after deletion. The scenario does not claim a deleted-chat browser/restore path or a replacement-UI promise; #528's destructive Edit, newest-leaf Retry and Beta v5 clear are classified in their own scenarios |
| Red result means | A release-gating product failure in the conversation-session path: the serving capability absent, the first admitted turn not creating one listed conversation visible to a second signed-in context, wrong/missing reply on the other context, Rename not persisting via title CAS in both contexts or changing history, the Delete dialog sending DELETE on Cancel or missing its truthful copy, a confirmed delete not answering 200 or not removing the row from both lists/owner list, any stale detail/history/run-events read not answering the flat 404, the cleanup footer misreporting the owner receipt/Retry, or the chat attachment/wardrobe item/gallery image no longer resolving. A missing Agent/Client rollout, capability, identity or environment condition is refused by name rather than skipped; the deployed scenario is pending that qualified rollout |

**Child-originated `start_vto` gate is not a deployed scenario.** The deployed root model's
routing sends a try-on request to its own `start_vto` call (never `task`), so a prompt asking the
root to delegate a try-on would contradict the Agent contract and is not used here. The child gate
inside the task card, its parked snapshot and its Allow/Deny continuation stay proven by the
AnyWear-Agent integration suites and Client runtime/component tests. The root `start_vto`
approval path above and the three #527 wording-evidence scenes cover the deployed root path; the
residual real-model child-owned `wardrobe_scout -> start_vto` coverage gap is non-blocking and
remains owned by Agent provider/integration tests.


## Retired scenarios

A retired scenario keeps its record here because the policy treats retirement as a caller and
lifecycle decision with a recorded rationale, not as a test-count change. Its source stays in
Git history and its original acceptance evidence stays in the immutable run artifacts.

| Scenario | Retired | Reason | Replacement coverage |
| --- | --- | --- | --- |
| `tests/auth.spec.ts` — Optional public registration, `@regression @full-stack` | [#213](https://github.com/git-malu/AnyWear/issues/213), 2026-10-23 | Beta registration is gated by the exact tester allowlist in the Cognito `PreSignUp` trigger; public self-registration is no longer a product surface, so there is no "registration open" state for the scenario to observe. It never ran: it required `E2E_PUBLIC_REGISTRATION_OPEN=true`, which no workflow set, and that variable is removed with it. | The deployed suite proves a leased allowlisted pool identity signs in and binds its profile through the real identity boundary (`tests/auth-startup.spec.ts`, `tests/worker-smoke.spec.ts`), and `scripts/beta-admission-eligibility.mjs` refuses before any account exists unless every pool address this run can lease is on the exact allowlist. A refusal for an unlisted address is proven by the Service's `PreSignUp` tests against the deployed policy, not by a deployed E2E scenario, because this repository cannot hold an unlisted account in Beta. |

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
