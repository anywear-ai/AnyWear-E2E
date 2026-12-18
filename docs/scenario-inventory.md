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

This file declares six scenarios: the approval that executes one effect over one AG-UI run,
classified in the table below; the kill-and-recover and refused-tool-call scenes classified in
the two `####` sub-sections that follow it; the bidirectional image-chat scene; and the two
delegated-reply scenes added by [#509](https://github.com/anywear-ai/AnyWear/issues/509), each
classified in its own `####` sub-section. The approval, refused-tool-call, image-chat and the
two delegated-reply scenes carry `@regression @full-stack` and are selected by the gate's
release-gating suite step; the kill-and-recover scene is tagged `@full-stack` only and is a
manual, non-gating drill. The three original AG-UI journal scenes declare the same
`DirectTeardown` cleanup contract; the image-chat scene uses that contract for its wardrobe
items and then retires its own leased account through the ordinary self-service deletion so its
chat attachments are removed too. The delegated wardrobe-reply scene uses that contract for its
wardrobe item. They differ in the fault they
produce or feature they exercise against the deployed agent and in what they assert about the
run's own AG-UI journal and the Service's rows. They run
in one file under `test.describe.configure({ mode: 'serial' })` because the agent service runs
`desiredCount: 1` and the recovery scene's stop takes the whole agent down for about a minute:
the destructive stop never overlaps another agent scenario, and no other `@regression` scenario
touches `/chat`.

The wire these scenarios read is AG-UI 1.0 ([ADR-0045](https://github.com/anywear-ai/AnyWear-Meta/blob/main/architecture/ADR/0045-chat-interaction-layer-ag-ui.md)
§1/§4/§5/§6/§8): a protocol run opens with `RUN_STARTED` and closes with `RUN_FINISHED` or
`RUN_ERROR`, every persisted event carries its journal position in `metadata.anywear.seq`, a
parked run's protocol run closes with `RUN_FINISHED` whose `outcome.type` is `interrupt`, and the
continuation is a new protocol run on the same `threadId` carrying `RunAgentInput.resume[]`.
There is no `id: <seq>` frame field and no `data: [DONE]`, `POST /chat/approvals/{id}` does not
exist, and the transport keepalive is the SSE comment `: anywear-keepalive`. The scenarios drive
the deployed Client's official assistant-ui `Thread` — the `Message input`/`Send message`
composer, the official `ToolFallback` approval gate inside the rendered tool call with its
`Allow`/`Deny` controls and, once the continuation settles, its `Used tool` result, and the
transcript the runtime repaints — and observe the deployed agent only through its own public
reads (`GET /chat/health`, `GET /chat/runs/{id}/events`, `GET /chat/approvals`) plus the
Service's own system of record.

A Path A approval gate is the AG-UI `tool_call` interrupt: `reason: "tool_call"`, the public
`chat.approvals.id`, a non-empty unique `toolCallId` bound to a `TOOL_CALL_START`/`_END` the run
rendered, `message: "approval required for start_vto"`, an ISO `expiresAt` and the one shared
seam-safe S1 `responseSchema` (`{type:"object", properties:{approved:{type:"boolean"},
reason:{type:"string"}}, required:["approved"]}`). The official `ToolFallback` renders the
prompt with `Allow`/`Deny`; an Allow press sends one `resume[]` covering the whole open batch,
each entry `status:"resolved"` with `{approved:true}` (a denial is resolved with
`{approved:false}`, never `cancelled`). The official `Allowed` receipt is transient: the runtime
no longer displays it once the resumed run starts (T1/D24), so the deployed scenes do not require
it. They assert the continuation's final `Used tool` state and tool result instead, and the
transient receipt stays Client-test evidence. Once the resumed run starts the official
`DefaultToolGroup` collapses and its Base UI `Collapsible.Panel` unmounts the `ToolFallback`, so
the approval scene reopens the assistant message's tool group through its own `tool-group-trigger`
and the `ToolFallback` through its own trigger before asserting `Used tool` and the approved
`tool-fallback-result`. No
`data-approval-id`/`data-tool-call-id`/`data-message-role` hook exists: the binding is the
`RUN_FINISHED` interrupt id, the pending-only `GET /chat/approvals` row it resolves to, and the
outbound `resume[].interruptId`. A credential pause remains the app-owned
`anywear:authorization_required` interrupt with its Continue banner and `{}` resume.

| Field | Value |
| --- | --- |
| Declared title | `Stylist chat approval executes one effect over one AG-UI run @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | A try-on message in the deployed Client renders the official `ToolFallback` approval gate for `start_vto` with the prompt `approval required for start_vto` and parks the run: the `POST /chat` stream is one AG-UI run (`RUN_STARTED` first, one terminator last, strictly increasing `metadata.anywear.seq`, no `id:` frame, no `[DONE]`) that closes with `RUN_FINISHED` whose `outcome.type` is `interrupt`, and each `interrupts[]` gate is the Path A AG-UI `tool_call` gate: the public approval id, a non-empty unique `toolCallId` bound to a `TOOL_CALL_START`/`_END` the run rendered, the prompt, an ISO `expiresAt` and the one S1 `responseSchema`. The pending-only `GET /chat/approvals` row resolves the wire interrupt id to the parked run, the official `ToolFallback` shows the prompt with `Allow`/`Deny`, and no product DOM hook carries the id. While the run is parked, its journal tail writes the transport comment `: anywear-keepalive` inside CloudFront's and the ALB's 60 s idle windows, and a reconnect at the position the surface applied (`GET /chat/runs/{id}/events?after_seq=<applied seq>`) replays nothing at that position and exactly the suffix before it, so no part can be duplicated. A page reload then rebuilds the run from `after_seq=0` plus `GET /chat/approvals`, repaints the parked run and offers its covered resume; pressing `Allow` on the rebuilt official gate sends a `RunAgentInput` whose one `resume[]` entry is `status:"resolved"`, `payload:{approved:true}` and names the wire interrupt id on the same `threadId`, the continuation is accepted as a stream and closes with the success outcome, one resume invocation bumps `chat.runs.attempt` exactly once, and nothing ever posts to the deleted `POST /chat/approvals/{id}`, which answers `404`. One wardrobe question sent first dispatches the declared `wardrobe_scout` specialist, and that turn's journal is where the balanced `SUBAGENT_STARTED`/`SUBAGENT_FINISHED` pair for one `subagentRunId` (the durable `chat.child_runs.id`) is proved, with no subagent open at its terminator; the try-on run's journal carries no subagent fact at all, because `createRegistryPlanner` answers a try-on sentence with `start_vto` before its specialist branch and so dispatches no specialist. The try-on run reaches `terminal: true` as `succeeded` with no `RUN_ERROR`, and the Service's own reads show exactly one effect — one row in `GET /vto/generations`, one credit below the attempt's baseline, and one generation row on the attempt's own outfit |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Deployed Client UI (`/stylist`, the official assistant-ui `Thread`: the `Message input`/`Send message` composer, the official `ToolFallback` approval gate with `Allow`/`Deny` and its completed `Used tool` result, and the repainted transcript) together with the deployed agent's own AG-UI wire (`POST /chat`'s `text/event-stream` body as the browser received it, `GET /chat/runs/{id}/events?after_seq=`, `GET /chat/approvals`, and the deleted `POST /chat/approvals/{id}` answering `404`), against the deployed Service's own system of record (`GET /vto/generations`, `GET /outfits`, `GET /users/me`), with the Service's real VTO provider call in the path |
| Actual operation | Leases a synthetic Cognito identity and its lease, uploads one garment through the real Client wardrobe flow and waits for terminal `ready`, saves one outfit of exactly that member in the Fitting Room with `Try it on now (1 credit)` off, opens `/stylist` through the top row's `Ask Stylist` entry, sends one wardrobe question, waits for that turn's own journal page to reach its terminal status and reads its one protocol run's `SUBAGENT_STARTED`/`SUBAGENT_FINISHED` pair, then sends one try-on sentence and reads the raw `POST /chat` body the browser received, asserts the rendered official `ToolFallback` gate states the interrupt's prompt with `Allow`/`Deny`, resolves the pending approval row by the wire interrupt id through `GET /chat/approvals` and reads the run behind it, reads the run's own journal from `after_seq=0`, holds that journal open as an SSE tail until a `: anywear-keepalive` is observed, reconnects at the applied position and before it, reloads the page and asserts the Client's own `after_seq=0` and `GET /chat/approvals` reads and that the rebuilt official gate is offered again; presses `Allow`, then reopens the collapsed official tool group (in the assistant message that owns the gated call) and ToolFallback through their own triggers before asserting the completed `Used tool` label, the generation handle in `tool-fallback-result`, the terminal run page, the generation list, the credit balance and the outfit's own generation count. It uploads no base photo and creates no room |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It is the only deployed coverage of an approval that executes an effect on the AG-UI surface, and it is admitted because both ends are the deployed components: the official `ToolFallback` gate, the journal reattach and the rebuilt resume are the Client's own, and the effect is the Service's own rows, so neither end can be replaced by a mock |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and paid provider cost: one leased identity, one uploaded garment object, one auto-tagging task and one VTO generation per attempt. The keepalive observation holds one journal tail open for up to 90 s, which reads the run's own rows and spends nothing. Not separately metered |
| Side effects | Application rows, one uploaded S3 object, one generated result object, provider spend, the agent's own `chat` rows in its database, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass |
| Disposition | Retain |
| Cleanup contract | `DirectTeardown` against the attempt's own `run_scope`/`test_scope`: register before the first business side effect, bind the owner subject, capture the created `wardrobe_item` and `outfit` as they are created, capture every generation row the attempt's list shows as soon as the run reaches terminal — before the wire-shape and one-row assertions, so a red result is still disposable — then call `finalize` with the attempt's own authorization — the only terminal entry point. `finalize` deletes the captured refs in schema order, reads every one of them back (one routed `GET` per reference), and only then writes the single acknowledgement, so the record is computed from the per-reference dispositions (`removed`, `already_absent`, `absent_unattributed`, `present`, `unverified`) and only `present`/`unverified` withhold `passed`. A generation the approved call created cannot be deleted while it is `Pending` or `Processing` (`DELETE /vto/generations/{id}` answers `409`), so the attempt waits for it to become deletable inside its own scene budget before the deletes run; a generation that never settles records `present`, retains the scope and fails the separate teardown gate rather than being skipped. The agent's own run, approval and event rows live in its database and are owned by the leased identity the worker-lease fixture deletes. The worker-lease fixture then deletes the Cognito identity and releases the lease |
| Verification rationale | The product assertion stands alone; teardown is reported beside it and never rewrites it. The approval request is deterministic because the routing decision is `createRegistryPlanner`'s regular expression over the try-on alternatives (试穿, try on, vto, virtual try), not a model choice, so a changed planner contract fails this scenario naming it instead of skipping. The specialist proof rests on the same planner's next branch: the wardrobe question matches (衣柜, 穿什么, 搭配, 推荐, outfit, wardrobe, wear) and dispatches every registered name, which is why the wardrobe turn carries the pair, and the try-on branch that is tested first is why the try-on runs' empty subagent projection is the truthful assertion rather than a weakened one. Every claim is read from its own authority: the framing from the raw `text/event-stream` body, the protocol identity (`threadId`, `${durableRunId}#${attempt}`) from `RUN_STARTED`/`RUN_FINISHED`, the journal position from `metadata.anywear.seq`, the decision ingress from the request body the Client actually sent, the keepalive from the arrivals of an SSE tail the scenario opened, and the effect from the Service's rows. The official gate is identified by its official `data-slot` and labels only (no product test hook): its Path A shape — `tool_call` reason, S1 `responseSchema`, unique ids bound to rendered `TOOL_CALL_*` frames — is asserted from the parked stream, the pending approval row is resolved by the wire interrupt id, and the outbound `resume[].interruptId` proves the same id. The resume must cover the whole open batch in one request and carry `status:"resolved"` with `{approved:true}` (a denial would be `{approved:false}`, never `cancelled`), and the settled continuation must show the completed `Used tool` state with the tool result. Because the official `DefaultToolGroup` collapses once the gate is no longer action-pending (its Base UI panel unmounts), the approval scene reopens the group through its own `tool-group-trigger` scoped to the assistant message that owns the call, then opens the remounted `ToolFallback` through its own trigger, before asserting `Used tool` and that `tool-fallback-result` carries the wire result's `generationId`; the refused scene does the same before asserting the Service refusal text. The transient `Allowed` receipt is not required once the resumed run starts (T1/D24) and stays Client-test evidence. The deleted route is proved absent by a direct `POST` that must answer `404` and by the page's own recorded requests, which must never name it. Every wait is a bounded `expect.poll` that states the platform behaviour it outlasts — official approval gate ≤120 s, approvals row ≤15 s, decision ≤15 s, run terminal ≤300 s, keepalive observed inside the 60 s idle window and aborted by 90 s, cold-rebuild reads ≤60 s — and never a latency measurement. `retries: 0` is configured, because each attempt spends a real VTO generation and one approval and a failed attempt must not be repeated automatically |
| Red result means | A release-gating product failure in the approval path on the AG-UI surface: a stream that is not one well-formed protocol run or that still carries an `id:` frame or `[DONE]`, a park that does not close with the interrupting outcome, an approval gate that is not the Path A `tool_call` gate with the S1 `responseSchema`, unique ids and a rendered tool-call binding, a pending approval row that does not resolve the wire interrupt id, a missing keepalive inside the idle window, a reconnect that replays an applied position, a cold rebuild that does not read `after_seq=0` or does not repaint the official gate, a continuation whose resume does not cover the whole open batch on the same `threadId`, is not `resolved` with `{approved:true}` or does not name the wire interrupt id, a resume that bumps the attempt by zero or by more than one, a live `POST /chat/approvals/{id}`, a wardrobe turn without its `SUBAGENT_STARTED`/`SUBAGENT_FINISHED` pair, a subagent fact on a try-on run or a subagent left open at a terminator, a second generation or a second credit, or a `Used tool` label the completed call never reaches. An agent-health, identity or environment condition is the other reading, and the agent-health precondition is refused by name rather than skipped |

#### Agent task killed mid-run — task termination plus the recovery scan

| Field | Value |
| --- | --- |
| Declared title | `Agent task killed mid-run recovers with no second effect @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@full-stack` |
| Intent | The agent's only running task is stopped immediately after the approved continuation is accepted, on the task observed while the run was parked, while the run holds a live lease; exactly one invocation after the continuation appears — a protocol run at `attempt + 1`, which is the sweep's claim because `chat.runs.attempt` is bumped by every invocation and a terminal run is never claimed — and the run settles within 180 s of the task reaching `STOPPED` (a terminal status is a recorded success, not a failure), the attempt still shows exactly one generation and one credit (the receipt path is the exactly-once proof whether the kill lands before or after the effect), the stopped task reads back `STOPPED` with the drill's own reason, and ECS runs a different task `RUNNING`. The sweep holds no user token, so a recovered drive that needs the Service parks on the `anywear:authorization_required` interrupt; the drill wakes it with a covered `resume[]` on the same `threadId`, which is the one ingress ADR-0045 §5 keeps. The deployed `ecs:StopTask` is graceful (SIGTERM and the agent's own exit), so the drill proves process death plus the recovery scan, not literal SIGKILL delivery, and it is a manual diagnostic rather than an acceptance path |
| Current caller | Manual only: `pnpm test:full-stack` (or `playwright test --grep @full-stack`). The `full` operation's release-gating `@regression` selection does not include it, so it never gates a release or acceptance |
| Assertion boundary | Deployed Client UI and the deployed agent's own AG-UI journal for the invocation identities and the recovered park, the gate principal's ECS task reads for the kill, and the deployed Service's system of record for the effect — with the agent's real ECS task death in the path |
| Actual operation | Leases a synthetic Cognito identity and its lease, uploads one garment, saves one outfit, sends one try-on sentence, and observes `ListTasks(serviceName: beta-anywear-agent, desiredStatus: RUNNING)` plus `DescribeTasks` while the run is parked `waiting_approval` — exactly one task ARN and its `startedAt`, with an ambiguous target refused by name. It then presses `Allow` on the official `ToolFallback` gate and reads the continuation's protocol identity from its stream, issues `StopTask` on that pre-observed task immediately after the continuation is accepted, with `reason: beta-e2e F9 drill <run scope>` and no re-listing inside the kill window. It scans the run's own journal for the single recovered invocation at `attempt + 1`, reads the recovered park's interrupts (waking a grant park with a covered `resume[]` on the same `threadId`), reads the generation list, the credit balance and the outfit's generation count, reads the stopped task's `stoppedReason` back, and requires a replacement task `RUNNING` through the same ECS reads |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current, as a manual non-gating drill: it is the only deployed coverage of the recovery scan and is retained for diagnosis, not acceptance. It proves **task termination plus the recovery scan, not literal SIGKILL delivery** — ECS `StopTask` delivers SIGTERM with a 30 s grace and the agent installs a graceful handler that force-exits after 10 s — so what the scene proves is that the run survives its process dying and is claimed by the sweep without a second effect |
| Command | `pnpm test:full-stack`; `pnpm test:regression` and the gate's suite step (`pnpm test`) do not select it |
| Default trigger | Manual only. No gate run dispatches it; an operator runs the drill deliberately |
| Cost | External write and paid provider cost: one leased identity, one uploaded garment object, one auto-tagging task and one VTO generation per attempt, plus one ECS task stop that takes the single agent task out of service for about a minute |
| Side effects | Application rows, one uploaded S3 object, one generated result object, provider spend, the agent's `chat` rows including the recovered invocation's own protocol run, one terminated ECS task and its replacement, and a Cognito identity |
| Evidence level | Manual diagnostic; never release-gating or acceptance evidence |
| Disposition | Retain as a manual, non-gating drill |
| Cleanup contract | The same `DirectTeardown` contract the file's other scenarios declare, against this attempt's own `run_scope`/`test_scope`: register before the first business side effect, bind the owner subject, capture the created `wardrobe_item` and `outfit` as they are created, capture every generation row the attempt's list shows on each red path that can precede the one-row assertion — immediately after the task reads `STOPPED`, again before the named missed-window failure is raised, before the replacement-task check, and before the wake's assertions — and again after the `anywear:authorization_required` wake when the recovered run parked, so a red result is still disposable — then call `finalize` through its one terminal entry point, which deletes in schema order, reads every reference back and only then writes the single acknowledgement. The generation wait and the `present`/`unverified` rule are the file's own, as the approval scene states them. The drill creates no resource of its own: the pre-observed task and the stop act on the deployed service, and ECS heals it with a replacement task, so nothing about the kill is captured or disposed of. The worker-lease fixture then deletes the Cognito identity and releases the lease |
| Verification rationale | The drill is a manual, non-gating diagnostic: its red result informs an operator but withholds no release, and the deployed `ecs:StopTask` is graceful, so it does not prove literal SIGKILL delivery and is not an acceptance path. The product assertion stands alone; teardown is reported beside it and never rewrites it. The task is discovered and described while the run is parked, before the decision, so discovery costs nothing inside the kill window; the stop is issued on that task immediately after the continuation is accepted, with no re-listing. The recovery claim is read from the wire rather than from the retired `run_recovered` audit fact, which no HTTP read exposes any more: the sweep's claim is the one invocation at `attempt + 1`, and a killed invocation is left without a terminator by design, so the page is scanned tolerantly (`scanInvocations`) instead of being refused as malformed. A run that settles with no recovered invocation fails by name at the first observation — `the kill window was missed: the run settled <status> at attempt <n> before the stop produced a recovery` — with the task's stop evidence attached, rather than waiting out the bound; the 180 s bound covers only the legitimate recovery path. That recovery is the first eligible sweep after lease expiry — at most 60 s of remaining lease, 15 s to the next pass and one drive — asserted at 180 s, not one sweep interval from the stop, because the claim predicate cannot reclaim a live lease. The one-effect proof is the Service's system of record — one generation row and one credit — not the agent's receipts, which no HTTP read exposes, and not a wire-frame count, which a resumed driver legitimately re-emits; the receipt path keeps the effect exactly once whether the kill lands before or after it. The run id comes from the approvals row, and the run's lease owner is the agent revision rather than a task, so the drill refuses an ambiguous task target by name instead of guessing. `retries: 0` is configured, because the scene is destructive and spends a generation |
| Red result means | A product failure in the recovery drill (manual and non-gating): a run that carries no invocation after the continuation, a status that stays `running` past the bound, a second generation or a second credit, a stopped task without the drill's reason, or a service that shows no replacement task. A run that settles before the stop is the named `kill window was missed` failure, not a pass. An ambiguous task target, a missing `ecs:StopTask` grant and an agent-health condition are refused by name |

#### Refused tool call — the Service's refusal recorded with no effect

| Field | Value |
| --- | --- |
| Declared title | `Stylist chat records a refused tool call with no effect @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | The deployed Service refuses the approved `start_vto` call because the attempt archived the approved outfit's only available member between the gate and the decision: the run's journal carries exactly one `TOOL_CALL_RESULT` whose bounded content is the Service's own answer (`{"error":"the Service answered 4xx"}`), the run ends `succeeded_with_tool_errors` with its two protocol runs publishing `waiting_approval` then `succeeded_with_tool_errors` and no `RUN_ERROR` anywhere, every chat response of the attempt is 2xx, nothing posts to the deleted `POST /chat/approvals/{id}` (which answers `404`), the Client's official `ToolFallback` shows the Service's refusal text rather than a failed reply, and the attempt gains no generation row, no credit movement and no row on its outfit |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Deployed Client UI (`/stylist`, the official `ToolFallback` and the error banner), the deployed agent's own AG-UI journal for the tool result and the run's per-invocation statuses, and the deployed Service's own reads for the refusal's target and the attempt's effect budget |
| Actual operation | Leases a synthetic Cognito identity and its lease, uploads one garment, saves one outfit of exactly that member, sends one try-on sentence, resolves the pending approval row by the wire interrupt id through `GET /chat/approvals` and reads the run behind it, archives the attempt's member through `POST /wardrobe/items/{item_id}/archive` and reads it back through `GET /wardrobe/items/{id}` before the decision, presses `Allow` on the official `ToolFallback` gate and reads the continuation's raw stream and request body, then reads the run's journal for the single refused tool result and the terminal status, the official `ToolFallback` trigger (`Used tool`) and result, the generation list, the credit balance and the outfit's own generation count |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current, as a **short-term** degradation proof. It exercises the Service-refusal branch — the receipt `failed`, `succeeded_with_tool_errors`, no 5xx and no effect — but not the retry or breaker branch, because a 4xx short-circuits the agent's three-attempt retry. A literal Service 503 is not producible from a client, so the retry path stays unproven and a green gate must not be read as evidence for it |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and paid provider cost bounded to the tagging call: one leased identity, one uploaded garment object and one auto-tagging task per attempt. The refused tool call spends no credit and writes no generation |
| Side effects | Application rows, one uploaded S3 object, provider spend for the tagging task, the agent's `chat` rows for the run and its tool result, and a Cognito identity |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass |
| Disposition | Retain |
| Cleanup contract | The same `DirectTeardown` contract the file's other scenarios declare, against this attempt's own `run_scope`/`test_scope`: register before the first business side effect, bind the owner subject, capture the created `wardrobe_item` and `outfit` as they are created, then call `finalize` through its one terminal entry point, which archives and deletes the captured refs in schema order (the outfit before the item its members reference), reads both references back and only then writes the single acknowledgement. It captures any generation row the attempt's list shows before asserting none, so a red result is still disposable; the arrangement expects none. The worker-lease fixture then deletes the Cognito identity and releases the lease |
| Verification rationale | The product assertion stands alone; teardown is reported beside it and never rewrites it. The scene asserts that the refusal arrived, not why: the agent's tool result carries only the status and the message, so the arranged precondition's own read-back — `archivedAt` set on the attempt's only member, and the outfit's member set and zero generation count read before the decision — is the evidence that the refusal was caused by the arrangement and not by a malformed body. The refusal is observed within 15 s of the decision and no retry window is asserted, because a 4xx is not retried. The zero-effect clause rests on the Service's own reads rather than on the agent's word. The official `ToolFallback` is bound to the wire by the run's one rendered tool call (`TOOL_CALL_START`/`TOOL_CALL_RESULT` share the refused id), with no product DOM hook, and the page's `role="alert"` count is zero, so a failed reply cannot stand in for the recorded tool failure. `retries: 0` is configured, because the attempt still spends a paid auto-tagging call |
| Red result means | A release-gating product failure in the degraded-tool path: a run that does not end `succeeded_with_tool_errors`, a tool result that reaches neither the journal nor the Client's official `ToolFallback`, a `RUN_ERROR` frame or a non-2xx chat response, a live `POST /chat/approvals/{id}`, a generation row or a credit movement, or a refusal observed only after the retry window. An agent-health, identity or environment condition is the other reading, and the agent-health precondition is refused by name rather than skipped |

#### Bidirectional image chat — signed URLs, approval-gated copy and conversation-wide history

| Field | Value |
| --- | --- |
| Declared title | `Stylist chat exchanges images in both directions across turns, reload and unavailable state @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | A signed-in person uses images in both directions in the deployed `/stylist` Thread: the official composer attaches a real garment PNG and the user bubble shows it, while the `POST /chat` body carries a `url` `ImagePart` whose `metadata.anywear.imageId` is the confirmed chat-attachment id and no image bytes. Asking to add the pictured garment reaches the official `ToolFallback` gate for `add_wardrobe_item`; `Deny` resolves with `{approved:false}`, emits no image activity and leaves no new wardrobe item. A second attachment and `Allow` resolve with `{approved:true}` and create exactly one new wardrobe item whose own new `imageId` differs from every chat-attachment id and from the showcase image; its tool result starts at `processing`, reaches the normal auto-tagging terminal `ready`, and the reply's `anywear.image` activity and rendered image use the new item's image and item association. Asking for the pre-existing tagged showcase item through `show_wardrobe_images` produces a refs-only activity `{imageId,itemId,name}`, a fresh browser `POST /images/urls` for that image, and a loaded rendered `<img>` with the item's name as its caption. A final image-bearing turn becomes the current run; the conversation-wide `GET /chat/threads/{threadId}/messages` read returns every run's image occurrences in run and sender order with item association, and after reload the Thread renders each occurrence exactly once in that order, with the current run supplied once by its `after_seq=0` journal rather than duplicated from history. The reconnect check reads the public `GET /chat/runs/{id}/events` page at the final run's applied cursor and from zero: nothing replays at the cursor and the full read yields the same one image-bearing journal record in order (a public cursor-replay read, not a forced mid-stream network drop). Archiving and deleting the showcased item leaves the other images intact; after reload the same position is an explicit `Image unavailable` placeholder with an enabled `Retry`, `POST /images/urls` reports `status:"unavailable"` with no `urls`, Retry asks again and the placeholder remains; no blank, broken or substituted image is rendered |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | The deployed Client's official `/stylist` Thread (the official composer attachment control and user bubble, the official `ToolFallback` `Allow`/`Deny` gate, the app-owned `anywear.image` data renderer and its visible caption/unavailable/Retry states), the deployed Agent's public `GET /chat/capabilities`, `POST /chat` AG-UI stream, `GET /chat/runs/{id}/events`, `GET /chat/approvals` and `GET /chat/threads/{threadId}/messages` reads, and the deployed Service's owner-scoped `/images/urls`, `/wardrobe` and `/wardrobe/items/{id}` reads with its real vision-model and auto-tagging provider calls in the path |
| Actual operation | Leases the attempt's worker-pool identity, uploads and waits for one auto-tagged showcase garment through the real Client wardrobe flow, opens `/stylist` via `Ask Stylist`, and reads `GET /chat/capabilities` for the approved vision configuration. It sends four user turns and reads their raw `POST /chat` requests/streams: (1) attach the real PNG fixture with the official Add Attachment control and ask for `add_wardrobe_item`, assert the user bubble and wire imageId, read the parked interrupt and pending approval row, press `Deny`, read the continuation and terminal journal and prove the wardrobe still holds only the showcase item; (2) attach the fixture again and ask for `add_wardrobe_item`, press `Allow`, read the tool result and new item's own gallery image, poll the new item to `ready`, read the reply activity and rendered `<img>`, and prove `/wardrobe` gained exactly that one item; (3) ask `show_wardrobe_images` for the showcase item's exact Service itemId, read the tool result, refs-only activity, fresh browser `POST /images/urls` request/response, loaded `<img>` and its caption; (4) attach the fixture once more and send a picture question with no write request, so the final image-bearing run is the current run at reload. It pages `GET /chat/threads/{threadId}/messages` to the last cursor, reloads `/stylist`, proves the browser made the conversation-history and current-run `after_seq=0` reads, and compares the rendered image sequence/captions/URLs with the expected order; it reconnects at the final run's last_seq and from zero and compares the journal. It then archives and deletes the attempt's showcase item through the Service, reloads, requires the exact same image positions with the deleted one rendered as `Image unavailable` + enabled `Retry` and the other four still loaded, presses `Retry` and observes another `POST /images/urls` unavailable answer and the unchanged placeholder |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It is the deployed release-qualified coverage for the bidirectional image-chat contract ([#500](https://github.com/anywear-ai/AnyWear/issues/500)); Client and Service unit/integration suites prove the finer boundary cases and the Agent/Service/Infra/Client implementation work is delivered separately |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and paid provider cost: one leased Cognito identity; one uploaded showcase garment and one paid auto-tagging task, one approved original-byte wardrobe copy and another paid auto-tagging task; three chat-attachment uploads (three Service image records, each with original/derivative storage and an image-derivatives task); and the model calls of four user turns including two approval continuations. No VTO generation, base photo, outfit or credit spend. The final retry is one additional owner-scoped image-signing read. Not separately metered |
| Side effects | Up to two wardrobe items (the showcase is explicitly archived/deleted inside the scene, the approved copy remains for teardown), the attempt's chat attachments and wardrobe objects/renditions/rows, Service auto-tagging/derivative work, the Agent's `chat` rows, and a leased Cognito identity. The scene then deletes its own account through `DELETE /users/me` so the ordinary owned-image enumeration removes the chat attachments and any red-path leftovers; it performs no direct cloud resource write |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only (`pnpm check` lists the scenario; it executes no deployed test) |
| Disposition | Retain |
| Cleanup contract | Registers the same attempt-scoped `DirectTeardown` before any business side effect, binds the owner subject after the captured Cognito subject exists, pushes the created `wardrobe_item` refs as they are created (the showcase before its later explicit deletion and the Allow-created item as soon as its tool result names it), and calls `finalize` in `afterEach` after every failure path, deleting in schema order and reading each ref back before the single acknowledgement. The showcase's explicit archive/delete makes its teardown delete a `404` readback `already_absent`; the surviving copy is removed and proved absent normally. After a passing `finalize` only, the image-chat scene calls the Service's ordinary self-service `DELETE /users/me` (with the committed Client-version header) and polls retryable `409 ACCOUNT_WORK_IN_PROGRESS` inside its 180 s bound; this is the product's owned-image enumeration for the three chat attachments, which have no single-resource DELETE route. A `204` is success; the Service's own terminal `502 IDENTITY_DELETION_INCOMPLETE` (rows/objects gone, only the worker-fixture-owned identity left) and `502 OBJECT_DELETION_INCOMPLETE` (account and identity gone, committed object-deletion manifest left to the Service worker reaper) are accepted and logged as the documented completion boundaries; any other answer fails cleanup and flips the attempt's business-cleanup declaration to `failed` so the worker-lease fixture retains the identity. On a `204` or the object-deletion case the existing worker-lease captured-identity path treats the deleted identity's absence as the success case; in the identity-incomplete case that fixture deletes the remaining captured identity itself before releasing the pool address. No cloud credential or direct cleanup helper is called |
| Verification rationale | The product assertion stands alone; teardown is reported beside it and never rewrites it. Every image choice is model-owned, so each user prompt states the requested outcome and, for `show_wardrobe_images`, the exact itemId returned by this attempt's Service read; the test never imports a Client/Service implementation module or queries a private table. Each claim is read from its own public authority: the raw `POST /chat` `RunAgentInput` and `metadata.anywear.imageId` for the wire, the Agent's AG-UI `TOOL_CALL_START`/`TOOL_CALL_RESULT`/`ACTIVITY_SNAPSHOT` and history/journal pages for sender/order/item association, and Service `/wardrobe`, `/wardrobe/items/{id}`, `/images/urls` and `POST /chat/capabilities` for identity/ownership/state. Activity descriptors are validated as refs-only (1–4 entries, allowed keys only, UUID ids, no URL/bytes) and user history parts as `anywear-image:<imageId>`. Signed display URLs are attributed back to the imageId whose browser `POST /images/urls` answer carried them, so a loaded `<img>` must match both its id and fresh URL; the live user attachment's official composer preview may legitimately be a `blob:` object URL and is bound to the confirmed id on the wire, while restored user bubbles are held to the signed-URL attribution. The rendered sequence is compared before and after deletion, turning a missing, duplicated, reordered, substituted or silently blank image into a red comparison. The current run is deliberately image-bearing at reload: the history response includes its user image entry, yet the DOM must show that occurrence once while the Client also reads that run's journal from `after_seq=0`. The unavailable state is produced through the Service's real owner-scoped archive/delete and a real browser signing refusal, not a mocked route; Retry proves a second signing request and the unchanged explicit placeholder. The reconnect proof is limited to the public journal page's `after_seq` cursor semantics on the settled run; it does not force a mid-stream browser disconnect or exercise route re-entry. The scenario also cannot observe the provider request or prove pixel-level visual understanding from a deployed model reply; Agent integration tests own image hydration, and this E2E proves the wire id, admission, tool choice/effect, rendered images and history. `retries: 0` is configured because each attempt spends real model and auto-tagging provider budget |
| Red result means | A release-gating product failure in the bidirectional image-chat path or its explicit unavailable state: capabilities not advertising the approved vision configuration, an attachment not visible or wrong metadata on the wire, a missing or malformed official Allow/Deny gate, Deny creating an item or emitting image activity, a wrong/missing continuation or non-terminal run, Allow creating zero or more than one item, reusing a chat imageId as the wardrobe copy, not entering normal auto-tagging (`processing` → `ready`), a missing/wrong reply image or activity association, `show_wardrobe_images` not executing or not producing a fresh signing/caption, history or reload losing/duplicating/reordering/substituting images, the current run not being excluded from history while supplied by its journal, a reconnect duplicating events, or an unavailable reference rendering blank/broken/substituted or without the explicit `Image unavailable`/Retry state. A deployed agent/identity/capability/environment precondition is refused by name rather than skipped, and the Beta tuple configuration and provider availability are the other reading |

#### Delegated wardrobe reply — one root reply, one task card, root-owned images

| Field | Value |
| --- | --- |
| Declared title | `Delegated wardrobe reply stays one root reply with a task card across live, reload, refresh and next turn @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | A real `/stylist` turn that delegates to `wardrobe_scout` renders one top-level assistant reply and one root action bar: root-authored text only, the official task card (`Wardrobe scout`, text-and-icon state `Working` → `Done`, live elapsed only while the timing facts exist), child text/tool/reasoning only inside the expanded task card, and the root's own `show_wardrobe_images` call/result plus its `anywear.image` activity on the same reply. The journal has exactly one root-owned `task` `TOOL_CALL_START`/`ARGS`/`END`, one child run with `SUBAGENT_STARTED.parentToolCallId` equal to that task id, every child-attributed event carrying that `subagentRunId`, the required `task END → SUBAGENT_STARTED → child events → SUBAGENT_FINISHED → task TOOL_CALL_RESULT` order and the one transport-only task result content `"null"`. The Markdown export contains the root-authored text once and no child text. Reload rebuilds the same one reply, final root text and root image; a next user turn adds exactly one new reply while the earlier reply stays one reply with its image; and a terminal-success whole-reply Refresh sends the unchanged `forwardedProps.runConfig.anywear.reloadTarget = {version:1,targetAssistantId}` anchor on the same thread with a fresh turnId and no resume, then activates exactly one replacement reply and retires the whole selected reply plus old-branch tail (the old run ids disappear from canonical assistant history) |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Deployed Client UI (`/stylist` official assistant-ui `Thread`: top-level assistant message roots, task card, task transcript, root action bar, real Markdown download, root image figure) together with the deployed Agent's public AG-UI journal (`GET /chat/runs/{id}/events`), the canonical conversation history read (`GET /chat/threads/{threadId}/messages`) and the deployed Service's wardrobe reads, with its real auto-tagging provider call in the path |
| Actual operation | Leases a synthetic Cognito identity and its lease, creates one tagged garment through the real Client wardrobe flow, opens `/stylist` via `Ask Stylist`, sends one prompt asking to show the clothes through the wardrobe scout and `show_wardrobe_images`, and reads the raw `POST /chat` stream plus the run journal. It asserts the wire identity/order/attribution, the live one-reply DOM and task card, expands the card and checks the child text/tool/reasoning scoping, exports the reply through the official More → Export as Markdown download, compares the canonical history text and image activity, reloads and compares the rebuilt one reply, sends one ordinary non-tool follow-up and checks both replies and history, reloads again, then presses Refresh on the first reply and reads the outgoing `RunAgentInput`, the replacement run's terminal journal, the activated canonical history and the one visible replacement reply (also after a final reload) |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It is the deployed release-qualified acceptance coverage for [#509](https://github.com/anywear-ai/AnyWear/issues/509)'s one-delegated-reply, task-card, root-image and whole-reply-Refresh contract; Client and Agent unit/integration suites prove the finer boundary cases |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | The `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and paid provider cost: one leased identity, one uploaded garment and one auto-tagging task; three model-driven chat invocations (the delegated show turn, the ordinary follow-up and the Refresh replacement) and their specialist calls. No VTO generation or credit spend |
| Side effects | Application rows (one wardrobe item), one uploaded object, provider spend, the Agent's chat rows for three runs, and a leased Cognito identity. The scenario writes no chat attachment and creates no generation |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only (authoring + `pnpm typecheck`/`lint`/`test:core`/`test:list`); the deployed scenario is NOT run in Development |
| Disposition | Retain |
| Cleanup contract | Registers the attempt-scoped `DirectTeardown` before any business side effect, binds the owner subject, captures the created `wardrobe_item` as soon as it is accepted, and calls `finalize` in `afterEach` on every failure path — deleting the captured item, reading each reference back and only then writing the single acknowledgement. A teardown that is not `passed` retains the scope and fails a separate gate; the worker-lease fixture then deletes the leased Cognito identity and releases the lease |
| Verification rationale | The product assertion stands alone; teardown is reported beside it and never rewrites it. The delegation, the root show call and the replacement text are model-owned: the prompt names the requested outcome, and every assertion reads the Agent's published journal or the Service's own read instead of trusting prose. Root reply text is the root-scoped `TEXT_MESSAGE_CONTENT` (markdown normalized) joined the way the live reply joins root message ids; the DOM reader excludes anything inside the task card or a reasoning disclosure, so leaked child text cannot satisfy it. `subagentRunId` equality is asserted over every attributed event and every frame of the child's own tool calls. The task card is located through the official `data-slot` hooks and accessible state text (`role=status` `Done: Wardrobe scout`), and a MutationObserver records the transient `Working` state instead of sampling a layout race. The root content order tokens assert the one task card precedes the root image activity, which precedes the root final text (the Client tests assert the complete exact part order; this deployed check is the strongest order statement the DOM reader can derive on its own). The Markdown export is the real downloaded bytes from the official `ExportMarkdown` primitive. The canonical history read is consumed as returned; the Refresh anchor is checked only for the published shape and root-owned (not child) identity because the visible-reply id is the Client's own anchor. **Not asserted here, by user decision A:** full historical reasoning text, the complete internal child trace and timing after a history rebuild; the Client has no public Thinking toggle in this build, so Thinking-on scoping is asserted only where the live journal exposes child reasoning and Thinking-off visibility is left to the Client-owned runtime tests. The DB-only middleware/`chat.child_runs.tool_call_id` equality is proven by the Agent integration suites; this E2E asserts the public wire equality (rendered task id, `SUBAGENT_STARTED.parentToolCallId`, snapshot task call id, and the task result's own id) |
| Red result means | A release-gating product failure in the delegated reply surface: more than one top-level assistant reply or action bar, child text merged into the root reply or export, a missing/wrong task card label/state/text-or-icon accessibility, a live child trace outside the card, a missing root image activity or its item association, a task call frame count/order/identity/attribution mismatch, a non-transport-only or early task result, a missing/duplicated/mis-ordered child event scope, history or reload changing the visible reply count/root text/image, a next turn merging or duplicating a reply, a Refresh request missing/mis-shaped or carrying a child/foreign anchor, or a terminal-success replacement that does not retire the whole selected reply and old-branch tail. A model-routing precondition that does not delegate or call `show_wardrobe_images` is reported as the named assertion failure that observed it (never a skip); an identity, agent-health or provider condition is the other reading |

#### Explicit Stop on an active delegated card — authoritative cancelled root

| Field | Value |
| --- | --- |
| Declared title | `Stop on an active delegated card settles the authoritative root run cancelled @regression @full-stack` |
| Policy class | Full deployed system E2E |
| Tags | `@regression @full-stack` |
| Intent | Pressing the official `Stop generating` control once the card has shown an attributed child transcript message (an authoritative child-started observation) sends the durable `POST /chat/runs/{runId}/cancel`; the authoritative response and the journal end the root run with exactly one `RUN_FINISHED` outcome `cancelled` (`metadata.anywear.status: cancelled`, `stop_reason: client_cancel`, `error_code: null`), no `RUN_ERROR`, no new event type, and nothing after the cancelled root terminator — no fabricated child `SUBAGENT_FINISHED`/`SUBAGENT_ERROR` or task `TOOL_CALL_RESULT`. A lawful child terminal or task result that predates Stop is preserved, and a child terminal claiming a cancelled outcome is rejected wherever it appears. The ordinary cancelled run discards its partial task card and assistant output, keeps the sent user message exactly once and shows no error banner; the visible `Cancelled` card text is an intentional coverage split owned by Client runtime/component tests. Separately, a Refresh replacement stopped while pending leaves the old reply and its later old-branch tail reply visible and canonical in order (the pending state shows exactly those two replies and the `Refreshing the reply...` status; both survive reload) and writes no assistant rows for the cancelled replacement into canonical history |
| Current caller | The `full` operation of the protected gate entry, through the release-gating selection. `test:smoke` does not select it |
| Assertion boundary | Deployed Client UI (`/stylist` official `Stop generating` control, task card, error banner, rendered replies and user message) and the deployed Agent's public cancel route, journal and canonical history read — no Service effect is expected |
| Actual operation | Opens `/stylist`, sends the wardrobe question, waits for the delegated card to enter `Working`, opens that card and waits for a child-attributed transcript message (not `Working` alone) before pressing the official `Stop generating` control, reads the `POST /chat/runs/{id}/cancel` 200 body and the run's terminal journal, asserts the root cancelled terminator and the boundary-limited absence of an error/fabricated child terminal/task result, and asserts that the partial task card and assistant reply are gone, the user message is retained exactly once and no error banner exists. It then sends two ordinary non-tool turns (the Refresh target and its later old-branch tail), captures both committed reply texts, presses Refresh on the first, observes the pending `Refreshing the reply...` status with exactly those two old replies in order, presses Stop on the replacement, and asserts the cancelled replacement's journal, both old replies' canonical history and DOM texts, no assistant rows for the cancelled replacement, the pending status cleared and no error banner; a final reload still shows the two old replies in order |
| Owner | AnyWear-E2E maintainers |
| Lifecycle | Current. It is the deployed coverage for explicit Stop on an active delegated card and for the cancelled-Refresh old-branch preservation consumed from #508; the deterministic failure/park non-activation branches stay Client-owned |
| Command | `pnpm test:regression`, and `pnpm test` because the suite step runs the same selection |
| Default trigger | `full` operation of the gate entry, whose selection this scenario is part of |
| Cost | External write and paid provider cost: one leased identity and four model-driven chat invocations — one cancelled active delegated turn, two completed ordinary turns (Refresh target and old-branch tail) and one cancelled Refresh replacement. No uploaded object, no auto-tagging task, no VTO generation and no credit spend |
| Side effects | The Agent's chat rows for four runs (two cancelled, two succeeded), and a leased Cognito identity. No Service business row is created by the scenario |
| Evidence level | Release gate, when the complete selection and the pre/post identity checks pass. Local Development validation is static only; the deployed scenario is NOT run in Development |
| Disposition | Retain |
| Cleanup contract | Registers the attempt-scoped `DirectTeardown` before the first business side effect and binds the owner subject, captures no business reference (the scenario creates no Service row), and calls `finalize` in `afterEach`; with nothing captured the same entry point closes the declaration with `passed`. A teardown that is not `passed` retains the scope and fails a separate gate; the worker-lease fixture then deletes the leased Cognito identity and releases the lease |
| Verification rationale | The product assertion stands alone; teardown is reported beside it and never rewrites it. The cancelled root terminator is read from the run journal (`RUN_FINISHED` outcome `cancelled`) and from the cancel HTTP body; the original `POST /chat` socket is not relied on as the terminator's writer (it may close without one), so its body is consumed in the background only. `Working` alone is not proof the child started — the bridge flushes the task call's own frames before `SUBAGENT_STARTED` — so the scene opens the card and waits for an attributed child transcript message (a child-scoped event can render nested only once the runtime holds its attribution) before Stop; the journal then must carry the `SUBAGENT_STARTED` for that child. The cancellation wire helper treats the cancelled root `RUN_FINISHED` as the boundary: nothing may follow it and no child terminal or task result may be fabricated after it; a lawful child terminal/task result predating Stop is kept, and any child terminal that claims `cancelled` is rejected wherever it appears. No error-banner text or count is allowed; the ordinary Stop cleanup keeps the user occurrence exactly once (counted, not merely present). The old-branch preservation part reads canonical history before and after the cancelled Refresh and asserts the cancelled replacement has no assistant row, the pending state has exactly the two old replies with the official `Refreshing the reply...` status, both the old reply and its later old-branch tail keep their text and order in the DOM and history, and both survive reload. **Intentional coverage split:** the visible `Cancelled` task-card wording is asserted by the Client runtime/component tests (ordinary Stop cleanup removes the partial card), and the exact root-part order is asserted by Client tests; this E2E asserts the deployed `task card → root image → root final text` order and the cleanup outcome. The deterministic pending/failure/park non-activation branches are covered Client-side; a simulated network failure is not injected here |
| Red result means | A release-gating product failure in explicit cancellation: the Stop control absent while the delegated card is active, a cancel response that is not `cancelled`/terminal or that carries an error code, a root `RUN_ERROR`/second terminator, a fabricated child terminal or task result after the cancellation boundary (or any child terminal claiming `cancelled`), an error banner after Stop, the partial card or assistant reply kept (or the sent user message not retained exactly once), a cancelled Refresh replacing or dropping the old reply or its later old-branch tail in DOM or canonical history, the pending state not showing exactly the two old replies with the pending status, or those replies not surviving reload. A run that finished before the Stop landed (`outcome` not `cancelled`) is reported as the named cancellation-race assertion failure, never a skip; an agent-health, identity or environment condition is the other reading |

**Child-originated `start_vto` gate is not a deployed scenario.** The deployed root model's
routing rules send a try-on request to its own `start_vto` call (and never to `task`), so a
prompt that asks the root to delegate a try-on would contradict the Agent contract and is not
used here. The original child gate inside the task card, its parked snapshot and its
Allow/Deny continuation stay proven by the AnyWear-Agent integration suites and the Client
runtime/component tests; the deployed root `start_vto` approval path remains covered by the
existing approval scenario above.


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
