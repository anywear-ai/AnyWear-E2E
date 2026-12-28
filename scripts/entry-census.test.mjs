import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { jobOf, readWorkflow, stepNamed, stepNames } from '../tests/support/workflow-structure.mjs';
import { repositoryRoot } from './test-selection.mjs';

// #163: the repository-side census of the entry face. The E2E deployable unit ends with two
// entries — one automatic check and one manual qualify — one manual dispatch surface and one
// activation switch, and the qualify chain keeps each AWS-credential job behind the
// credential-free preflight with a credential-free record job after it. These are source
// assertions so the next change cannot drift the entry face without failing `pnpm check`.

const directory = join(repositoryRoot, '.github', 'workflows');
// GitHub Actions accepts both workflow extensions. Enumerate both, so a `.yaml` entry
// cannot appear beside the tracked `.yml` files without changing the census.
const entries = readdirSync(directory).filter((name) => /\.ya?ml$/.test(name)).sort();
const read = (name) => readFileSync(join(directory, name), 'utf8');

// #259: the consumer-side drift gate (#228) is removed, together with the strict ZIP reader it
// alone used. Naming the deleted paths and tokens here is what makes the removal guarded: the
// assertions below fail if any of them comes back.
const REMOVED_DRIFT_PATHS = Object.freeze([
  'scripts/verify-smoke-drift.mjs',
  'scripts/verify-smoke-drift.test.mjs',
  'scripts/artifact-zip.mjs',
  'scripts/artifact-zip.test.mjs',
]);
const REMOVED_DRIFT_TOKENS = Object.freeze([
  'verify-smoke-drift',
  'smoke-drift',
  'SMOKE_DRIFT_BASELINE',
  'artifact-zip',
]);
// #358: the qualification ledger is removed. `record-reader-census.test.mjs` is the token-level
// tombstone for a reintroduced producer; this census is the workflow-level one. Naming the job
// and the artifacts here is what makes the removal guarded in the entry itself.
const REMOVED_LEDGER_JOB = 'record';
const REMOVED_LEDGER_ARTIFACTS = Object.freeze([
  // `beta-qualification-<run>-<attempt>`, attached by the deleted `record` job.
  'beta-qualification-${{',
  // The `full` job's handoff to the deleted `record` job.
  'beta-qualification-handoff-',
  // The renamed diagnostics artifact; the old name must not come back.
  'beta-qualification-diagnostics-',
]);
const REMOVED_LEDGER_TOKENS = Object.freeze([
  'qualification-record.json',
  'verifyQualificationForPromotion',
  'create-qualification-record',
  'verify-qualification-record',
  // The validation lane the ledger owned; the gate's verdict is the run's own conclusion.
  'qualification:generate',
  'qualification:verify',
]);
// The gate diagnostics artifact and the report path the run keeps for a reader. #358 renamed
// both: the ledger's `beta-qualification-diagnostics-*` and `test-results/qualification-report
// .json` no longer exist.
const GATE_DIAGNOSTICS = 'beta-e2e-diagnostics-${{ github.run_id }}-${{ github.run_attempt }}';
const GATE_REPORT_PATH = 'test-results/beta-e2e-report.json';
// The retired workflow file name. #358 renamed the entry to `beta-e2e.yml` and kept this file as
// a short-lived refusal stub for dispatches that still named it; step 5 of the issue deletes the
// stub, so the retired name must not exist in the workflow directory at all.
const RETIRED_ENTRY = 'beta-qualification.yml';
// The retired dispatch trigger values and the retired Infra gate-job name. Step 5 of #358
// deletes them from the entry, the validator and the admission gate once `AnyWear-Infra`
// dispatches the gate values and runs the renamed gate job.
const RETIRED_TRIGGERS = Object.freeze(['deploy-qualify', 'release-qualify']);
const RETIRED_HOLD_JOB = 'qualify-hold';

// #369/#370: the two entries as parsed structure. The text above stays for the assertions that
// name a token a workflow must not carry; everything that asks what the entry declares — its
// triggers, its concurrency, its job order, a job's permissions, `needs`, `if`, `environment`,
// `timeout-minutes` and `env`, the dispatch menu, a step and its fields, an artifact's `path`
// list and `run-name` — reads the parse.
const check = read('check.yml');
const qualify = read('beta-e2e.yml');
const workflow = readWorkflow('beta-e2e.yml');
const checkWorkflow = readWorkflow('check.yml');

// #344: the daily reconcile dispatch moved into `AnyWear-Infra`'s scheduled entry, so this
// repository's own schedule file is deleted. Naming the deleted file and its token here is
// what makes the removal guarded: the assertions below fail if either comes back.
const REMOVED_SCHEDULE_ENTRY = 'reconcile-schedule.yml';
const REMOVED_SCHEDULE_TOKENS = Object.freeze(['reconcile-schedule']);
const CENSUS = 'scripts/entry-census.test.mjs';

// #344: the admission gate as the workflow states it — a disjunction of
// `inputs.trigger == '<value>'` clauses. Reading it as a set lets a test ask which dispatch
// triggers reach the read, rather than only pinning the expression as a string.
function admittedTriggers(expression) {
  const triggers = new Set();
  for (const clause of expression.split('||').map((part) => part.trim())) {
    const match = /^inputs\.trigger == '([a-z-]+)'$/.exec(clause);
    assert.ok(match, `the admission gate clause ${JSON.stringify(clause)} must compare inputs.trigger`);
    triggers.add(match[1]);
  }
  return triggers;
}

// #363/#370: one `case` branch of the preflight's trigger validator, located by its label in
// the parsed `run` scalar. The locator answers "which shell did this trigger's rule declare?";
// the assertions that use it name a token the located shell must carry, so no assertion depends
// on where in the branch a line sits.
function triggerBranch(run, trigger) {
  const lines = run.split('\n');
  const start = lines.findIndex((line) => line.trim() === `${trigger})`);
  assert.ok(start >= 0, `the preflight must validate the ${trigger} trigger`);
  const branch = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === ';;') return branch.join('\n');
    branch.push(line);
  }
  assert.fail(`the preflight's ${trigger} branch must be terminated`);
}

// #370: the `needs:` of one parsed job as a list — one dependency is a scalar, several are a
// flow sequence, and a job with no `needs:` depends on nothing.
function needsOf(job) {
  if (job.needs === undefined) return [];
  return Array.isArray(job.needs) ? job.needs : [job.needs];
}

// #370: every string a parsed value carries, freed of the shape that holds it. Absence claims
// read this list, so a token reintroduced in any field of a parsed job fails without the test
// knowing which field carries it.
function stringsIn(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value && typeof value === 'object') return Object.values(value).flatMap(stringsIn);
  return [];
}

// #370: the `path:` entries of one uploaded artifact, read from the step's parsed block scalar
// as its entries in file order. A list is ordered and complete: an entry added, dropped or
// reordered fails the assertion.
function artifactPaths(job, artifact) {
  const step = job.steps.find((candidate) => candidate.with.name === artifact);
  assert.ok(step, `${job.id} must upload the ${artifact} artifact`);
  return step.with.path.split('\n');
}

test('[c2] the deployable unit exposes exactly two entries: one automatic check and one manual gate', () => {
  // #385: the exact two-file workflow inventory is removed with its accepted risk in the
  // delivery — an extra automatic check can now return without a census change, found by
  // a reviewer at PR time or by the operator at the first affected qualification. The
  // dispatched-entry contract below is what keeps this repository's two entries honest.

  // The automatic entry absorbs quality and tool-regressions. `quality.yml` carried no path
  // filter, so the workflow-level union is unfiltered and tool-regressions now runs on every
  // check; the cost is recorded in the PR body for #163.
  //
  // #369: the trigger declaration is read as a mapping, not as a line layout. The entry declares
  // exactly two automatic triggers, and the merge queue's serial re-test (#220) is one of them;
  // each branch-gated trigger still filters on `main`. #541 removed the duplicate post-merge
  // `push` trigger: the queue already tests the commit that lands.
  assert.deepEqual(Object.keys(checkWorkflow.triggers).sort(), ['merge_group', 'pull_request'],
    'check.yml must declare exactly its automatic triggers');
  for (const automaticTrigger of ['pull_request', 'merge_group']) {
    assert.deepEqual(checkWorkflow.triggers[automaticTrigger].branches, ['main'],
      `${automaticTrigger} must still filter on main`);
  }
  assert.doesNotMatch(check, /workflow_dispatch/);
  assert.doesNotMatch(check, /\bpaths:/);

  // The manual entry is the only dispatch surface, and it declares the operation menu.
  assert.deepEqual(Object.keys(workflow.triggers), ['workflow_dispatch'],
    'the manual entry must declare workflow_dispatch and no other trigger');
  const inputs = workflow.triggers.workflow_dispatch.inputs;
  const operation = inputs.operation;
  assert.equal(operation.required, 'true');
  assert.equal(operation.type, 'choice');
  assert.deepEqual(operation.options, ['full', 'smoke', 'reconcile'],
    'the operation menu is the closed allow-list a dispatch reads');
  // #217: the manual `recover` operation is removed. The menu is the allow-list a dispatch
  // reads, so the removed operation must be absent from it and no `recover` job may exist.
  assert.equal(Object.hasOwn(inputs, 'recover'), false, 'the operation menu must not offer the removed recover operation');
  assert.equal(workflow.jobs.some((candidate) => candidate.id === 'recover'), false,
    'the gate entry must not declare a recover job');
  // The retired measurement operation carried the only sizing stage input; nothing in the
  // entry may declare it again.
  assert.doesNotMatch(qualify, /sizing_stage/, 'the retired measurement operation carries no dispatch input');

  // #180: the live-tuple dispatch surface. The expectation is optional and only `full`
  // compares it; the trigger is a closed choice; #363 makes the dispatching run URL present
  // only on an automation dispatch and refused on a hand dispatch.
  for (const name of ['expected_service_commit', 'expected_client_commit']) {
    const input = inputs[name];
    assert.equal(input.required, 'false');
    assert.equal(input.type, 'string');
  }
  const trigger = inputs.trigger;
  assert.equal(trigger.type, 'choice');
  assert.equal(trigger.default, 'manual');
  // #217/#344: `scheduled` is the daily reconcile dispatch from `AnyWear-Infra`'s scheduled
  // entry; it may only ask for the reconcile operation.
  // #226: `deploy-gate` is the deploy chain's gate; it may only ask for full.
  // #358: the canonical set is the gate wording, and the two retired spellings are gone from
  // both the input menu and the preflight validator.
  assert.deepEqual(trigger.options, ['manual', 'deploy-smoke', 'deploy-gate', 'release-gate', 'scheduled']);
  const dispatchedBy = inputs.dispatched_by;
  // #363: the field is the dispatching run's HTTPS URL and only that. It is optional and empty
  // by default, because a hand dispatch has no dispatching run to name; the run name states
  // `@<actor>` instead. The preflight accepts a non-empty value only from a dispatch an app
  // identity created.
  assert.equal(dispatchedBy.required, 'false', 'a hand dispatch must be able to omit dispatched_by');
  assert.equal(dispatchedBy.type, 'string');
  assert.equal(dispatchedBy.default, '', 'a dispatch with no dispatching run supplies no value');
  // #385: the help-description pin is removed with its accepted risk recorded in the
  // delivery; the empty default above is the load-bearing half.
  // The gate entry reads no committed compatibility file and checks out no producer source:
  // the live tuple comes from the deployed endpoints. #358 removed the repository's own
  // full-resource platform observation with the ledger, so the entry names no snapshot script.
  assert.doesNotMatch(qualify, /compatibility\.json/);
  assert.doesNotMatch(qualify, /check-compatibility\.mjs/);
  assert.doesNotMatch(qualify, /trusted-deployment-inputs\.mjs/);
  assert.doesNotMatch(qualify, /\.infra-source/);
  assert.doesNotMatch(qualify, /infra-observation\.mjs/);
  assert.match(stepNamed(jobOf(workflow, 'preflight'),
    'Verify the live deployed tuple, supported-Client floor and immutable Service release (full and smoke only)').run,
  /node scripts\/service-release\.mjs/);
  assert.match(stepNamed(jobOf(workflow, 'full'), 'Read the minimum supported Client floor').run,
    /minimum-supported-client\.json/);
});

// #226: the receiver changes by one trigger value, one run name and one queue key. The
// single account-pool group keeps its non-cancelling property and now queues up to
// GitHub's maximum, and the run name carries the dispatch key the dispatching hooks read back.
test('[c2] the gate entry queues its account pool and names each run with the dispatch key', () => {
  assert.deepEqual(workflow.concurrency, {
    group: 'beta-e2e-account-pool',
    'cancel-in-progress': 'false',
    queue: 'max',
  }, 'the single beta-e2e-account-pool group must stay non-cancelling and queue its runs');

  // #358: the run name is the cross-repository read contract. `AnyWear-Infra`'s
  // `e2e-admission.mjs` filters the repository run list by the `Beta E2E gate: full` prefix, and
  // `AnyWear-Meta` ADR-0027 §4 pins the whole name, so the prefix, the ` · ` separators and the
  // four segments are pinned here. A dispatch with no expected commit renders `-`. #363: a hand
  // dispatch names no dispatching run, so the fourth segment falls back to `@<actor>`.
  //
  // #416: the third segment names the qualification pair — `service=<sha> agent=<sha>` — so the
  // agent expression is part of the same four-segment contract, not a fifth segment.
  const runName = workflow.runName ?? '';
  assert.ok(runName.length > 0, 'the gate entry must declare a run-name');
  assert.match(runName, /^Beta E2E gate: /, 'the run name must carry the gate run-name prefix');
  for (const expression of [
    '${{ inputs.operation }}',
    '${{ inputs.trigger }}',
    "${{ inputs.expected_service_commit || '-' }}",
    "${{ inputs.expected_agent_commit || '-' }}",
    "${{ inputs.dispatched_by || format('@{0}', github.actor) }}",
  ]) {
    assert.ok(runName.includes(expression), `the run name must render ${expression}`);
  }
  // Both pair members render into the third segment, labelled, with `-` for an unnamed member.
  assert.match(runName,
    /service=\$\{\{ inputs\.expected_service_commit \|\| '-' \}\} agent=\$\{\{ inputs\.expected_agent_commit \|\| '-' \}\}/,
    'the third segment must name the Service and agent pair with their labels');
  // The hand-dispatch fallback is required, not merely allowed: a bare `by <dispatched_by>`
  // would render an empty fourth segment for a `manual` dispatch and break the read contract.
  assert.ok(runName.includes("by ${{ inputs.dispatched_by || format('@{0}', github.actor) }}"),
    'the fourth segment must fall back to `@<actor>` when a hand dispatch carries no dispatched_by');
  assert.doesNotMatch(runName, /by \$\{\{ inputs\.dispatched_by \}\}/,
    'the run name must not render a bare `by <dispatched_by>` with no actor fallback');
  assert.equal(runName.split(' · ').length, 4, 'the run name must keep exactly four ` · ` separated segments');

  // The deploy chain's trigger is accepted only with its own payload: the full operation, a
  // supplied expected Service commit, worker slot offset 0 and, since #363, the dispatching
  // Infra run URL. A smoke or slot-bearing dispatch is refused here, before the reconcile job
  // or the suite. #358 removed the retired deploy-qualify spelling.
  const validation = stepNamed(jobOf(workflow, 'preflight'),
    'Validate the dispatch operation, trigger and input scope');
  const deployGate = triggerBranch(validation.run, 'deploy-gate');
  assert.match(deployGate, /trigger \$TRIGGER requires operation full/);
  assert.match(deployGate, /trigger \$TRIGGER requires expected_service_commit/);
  assert.match(deployGate, /trigger \$TRIGGER requires worker_slot_offset 0/);
  assert.match(deployGate, /requires dispatched_by/, 'the deploy chain is an automation dispatch and names its run');
  // The human re-gate accepts the same bindings; its retired spelling is gone too. #363: a direct
  // operator re-gate is a hand dispatch, so it carries no `dispatched_by`.
  const releaseGate = triggerBranch(validation.run, 'release-gate');
  assert.match(releaseGate, /trigger \$TRIGGER requires operation full/);
  assert.match(releaseGate, /trigger \$TRIGGER requires expected_service_commit/);
  assert.match(releaseGate, /dispatched_by/, 'the direct re-gate branch must state both accepted shapes');
  assert.doesNotMatch(releaseGate, /requires dispatched_by/, 'a direct operator re-gate carries no dispatched_by');
});

// #416: the qualification pair's producer side. `full` accepts the agent triple as one dispatch
// member, refuses it everywhere else, and passes it to the credential-free live-tuple reads and
// to both of its own tuple reads; the preflight summary states the agent it observed.
test('[c2] the gate names and reads the agent half of the qualification pair', () => {
  const inputs = workflow.triggers.workflow_dispatch.inputs;
  for (const name of ['expected_agent_commit', 'expected_agent_image_digest', 'agent_url']) {
    assert.equal(Object.hasOwn(inputs, name), true, `the dispatch must declare ${name}`);
    assert.equal(inputs[name].required, 'false', `${name} must stay optional so an agent-free full remains legal`);
    assert.equal(inputs[name].type, 'string');
    assert.match(inputs[name].description, /\bfull\b/, `${name} must state that only operation full accepts it`);
  }

  const preflight = jobOf(workflow, 'preflight');
  const validation = stepNamed(preflight, 'Validate the dispatch operation, trigger and input scope');
  for (const [name, expression] of [
    ['EXPECTED_AGENT_COMMIT', '${{ inputs.expected_agent_commit }}'],
    ['EXPECTED_AGENT_IMAGE_DIGEST', '${{ inputs.expected_agent_image_digest }}'],
    ['AGENT_URL', '${{ inputs.agent_url }}'],
  ]) {
    assert.equal(validation.env[name], expression, `the preflight validation must read ${name}`);
  }

  // Every non-full operation refuses any of the three by name, before the trigger rules run.
  const scopeStart = validation.run.indexOf('if [[ "$OPERATION" != full ]]; then');
  assert.ok(scopeStart >= 0, 'the preflight must scope the agent triple to operation full');
  const scopeEnd = validation.run.indexOf('agent_inputs=0', scopeStart);
  assert.ok(scopeEnd > scopeStart, 'the non-full agent scope must precede the triple accounting');
  const nonFullScope = validation.run.slice(scopeStart, scopeEnd);
  assert.match(nonFullScope, /for name in EXPECTED_AGENT_COMMIT EXPECTED_AGENT_IMAGE_DIGEST AGENT_URL; do/);
  assert.ok(nonFullScope.includes('echo "::error::$name is only accepted by operation full"'),
    'the non-full scope must refuse the agent inputs by name');

  // A partial triple is refused naming the missing member, and the whole triple needs the Service
  // revision it serves.
  assert.match(validation.run, /if \(\( agent_inputs > 0 && agent_inputs < 3 \)\); then/);
  assert.ok(validation.run.includes('echo "::error::the agent inputs are accepted together only; missing $missing_agent_inputs"'),
    'a partial agent triple must be refused naming the missing member');
  assert.match(validation.run, /if \(\( agent_inputs == 3 \)\) && \[\[ -z "\$EXPECTED_SERVICE_COMMIT" \]\]; then/);
  assert.ok(validation.run.includes('require expected_service_commit'),
    'the agent triple must require the Service revision it serves');

  // The deploy chain names the pair on every dispatch; a `deploy-gate` without it is refused.
  const deployGate = triggerBranch(validation.run, 'deploy-gate');
  assert.ok(deployGate.includes('agent_inputs < 3'), 'a deploy-gate must require the whole agent triple');
  assert.ok(deployGate.includes('requires the agent triple expected_agent_commit, expected_agent_image_digest and agent_url'),
    'the deploy-gate refusal must name the triple it requires');
  // The direct re-gate stays legal without the triple: it names the Service revision alone.
  const releaseGate = triggerBranch(validation.run, 'release-gate');
  assert.equal(releaseGate.includes('agent_inputs'), false,
    'release-gate must stay legal without the agent triple');

  // Shapes: the commit is the shared 40-hex check, the digest is `sha256:<64hex>` and the URL is
  // HTTPS.
  assert.ok(validation.run.includes('for name in EXPECTED_SERVICE_COMMIT EXPECTED_CLIENT_COMMIT EXPECTED_AGENT_COMMIT; do'),
    'the agent commit must be checked with the other commit inputs');
  assert.ok(validation.run.includes('=~ ^sha256:[0-9a-f]{64}$'), 'the agent digest must have one shape');
  assert.ok(validation.run.includes('=~ ^https://[^[:space:]]+$'), 'the agent endpoint must be an HTTPS URL');

  // The credential-free live-tuple reads pass the triple through to the reader.
  for (const [job, name] of [
    ['preflight', 'Verify the live deployed tuple, supported-Client floor and immutable Service release (full and smoke only)'],
    ['full', 'Verify the live deployed tuple and the immutable Service release'],
  ]) {
    const step = stepNamed(jobOf(workflow, job), name);
    assert.equal(step.env.AGENT_URL, '${{ inputs.agent_url }}', `${job} must read the dispatch agent URL`);
    assert.equal(step.env.EXPECTED_AGENT_COMMIT, '${{ inputs.expected_agent_commit }}');
    assert.equal(step.env.EXPECTED_AGENT_IMAGE_DIGEST, '${{ inputs.expected_agent_image_digest }}');
    assert.ok(step.run.includes('args+=(--agent-url "$AGENT_URL")'), `${job} must pass --agent-url`);
    assert.ok(step.run.includes('args+=(--expected-agent-commit "$EXPECTED_AGENT_COMMIT")'),
      `${job} must pass --expected-agent-commit`);
    assert.ok(step.run.includes('args+=(--expected-agent-image-digest "$EXPECTED_AGENT_IMAGE_DIGEST")'),
      `${job} must pass --expected-agent-image-digest`);
    assert.ok(step.run.includes('node scripts/service-release.mjs "${args[@]}"'));
  }

  // Both `full` tuple reads carry the triple; no other `pnpm e2e:collect` read does, so a
  // pair-named `full` compares the agent before and after the suite and an agent-free run keeps
  // the pre-change observation shape.
  const tupleReads = workflow.jobs.flatMap((candidate) => candidate.steps
    .filter((step) => (step.run ?? '').trim() === 'pnpm e2e:collect')
    .map((step) => ({ job: candidate.id, step })));
  assert.deepEqual(tupleReads.map(({ job, step }) => `${job}:${step.name}`), [
    'full:Observe authenticated deployed tuple before suite',
    'full:Confirm deployed identities remained stable',
    'smoke:Observe authenticated deployed tuple before smoke',
    'smoke:Confirm authenticated deployed tuple remained stable',
  ]);
  assert.deepEqual(tupleReads.filter(({ step }) => Object.hasOwn(step.env, 'AGENT_URL')).map(({ job, step }) => `${job}:${step.name}`), [
    'full:Observe authenticated deployed tuple before suite',
    'full:Confirm deployed identities remained stable',
  ], 'only the two full tuple reads may carry the agent triple');
  for (const { step } of tupleReads.filter(({ job }) => job === 'full')) {
    assert.equal(step.env.AGENT_URL, '${{ inputs.agent_url }}');
    assert.equal(step.env.EXPECTED_AGENT_COMMIT, '${{ inputs.expected_agent_commit }}');
    assert.equal(step.env.EXPECTED_AGENT_IMAGE_DIGEST, '${{ inputs.expected_agent_image_digest }}');
  }

  // The preflight summary states the observed agent when the dispatch named one, and states that
  // none was named otherwise. The existing Client/Service/Image/Minimum Client/release lines stay.
  const summary = stepNamed(preflight,
    'Verify the live deployed tuple, supported-Client floor and immutable Service release (full and smoke only)').run;
  const summaryStart = summary.indexOf('echo "### Live Beta tuple"');
  assert.ok(summaryStart >= 0, 'the preflight must publish the live tuple summary');
  const summaryBlock = summary.slice(summaryStart);
  for (const line of ['- Client:', '- Service:', '- Image:', '- Minimum Client:', '- Service release:']) {
    assert.ok(summaryBlock.includes(`echo "${line}`), `the preflight summary must keep the ${line} line`);
  }
  assert.ok(summaryBlock.includes('if [[ -n "$AGENT_URL" ]]; then'), 'the summary must branch on the named agent');
  assert.ok(summaryBlock.includes("echo \"- Agent: \\`$(jq -r '.agent.agent_commit' .e2e-inputs/live-identity.json)\\`"),
    'the summary must state the observed agent commit');
  assert.ok(summaryBlock.includes("$(jq -r '.agent.agent_image_digest' .e2e-inputs/live-identity.json)"),
    'the summary must state the observed agent image digest');
  assert.ok(summaryBlock.includes('echo "- Agent: none named by this dispatch"'),
    'the summary must state when no agent was named');
});

test('[c1] the gate chain keeps one credential job per operation and no ledger job', () => {
  // #369: the reader's own floor. Every structural assertion in this file is built on this parse,
  // so the parse is asserted against the entry's known shape before anything reads it: GitHub sees
  // exactly these four jobs, in this declaration order. #385: the twelve-step count of `preflight`
  // is removed with its accepted risk in the delivery — each step the checks below name is
  // located by `stepNamed`, which throws when it is absent, so a dropped step still fails and
  // only an added one is no longer counted.
  assert.deepEqual(workflow.jobs.map((candidate) => candidate.id), ['preflight', 'reconcile', 'full', 'smoke']);
  const preflight = jobOf(workflow, 'preflight');

  assert.deepEqual(preflight.permissions, { contents: 'read' });
  assert.equal(preflight.environment, undefined, 'preflight must declare no environment');
  assert.equal(preflight.permissions['id-token'], undefined, 'preflight must request no OIDC token');
  assert.equal(preflight.steps.some((step) => (step.uses ?? '').includes('configure-aws-credentials')), false,
    'preflight must hold no AWS credential step');
  assert.match(stepNamed(preflight, 'Require protected execution').run,
    /node scripts\/execution-guard\.mjs --source-only/);
  // #180: the live tuple is verified in the credential-free preflight through the Service
  // App token, and the retired producer sources are gone.
  assert.match(stepNamed(preflight,
    'Verify the live deployed tuple, supported-Client floor and immutable Service release (full and smoke only)').run,
  /node scripts\/service-release\.mjs/);
  assert.equal(stepNamed(preflight, 'Generate Service artifact read token').with.repositories, 'AnyWear-Service');
  for (const token of ['check-compatibility', 'trusted-deployment-inputs', '.infra-source', 'steps.evidence-token']) {
    assert.equal(stringsIn(preflight).some((value) => value.includes(token)), false,
      `preflight must not name the retired ${token}`);
  }

  for (const operation of ['full', 'smoke']) {
    const gate = jobOf(workflow, operation);
    assert.ok(needsOf(gate).includes('preflight'), `${operation} must need preflight`);
    assert.equal(gate.if,
      `github.ref == 'refs/heads/main' && needs.preflight.outputs.operation == '${operation}'`);
    assert.equal(gate.environment, 'beta');
    assert.equal(gate.permissions['id-token'], 'write');
    const credentialSteps = gate.steps.filter((step) => (step.uses ?? '').includes('configure-aws-credentials'));
    assert.equal(credentialSteps.length, 1, `${operation} has exactly one AWS credential step`);
    // #217: a step that can create or delete an identity must assume the qualification role
    // under the run-scoped session the reconcile attributes the creation through.
    assert.equal(credentialSteps[0].with['role-session-name'],
      'e2e-${{ github.run_id }}-${{ github.run_attempt }}',
      `${operation} must set the run-scoped credential session`);
  }

  // #217: the reconcile job is both its own operation and the job every gate suite waits for.
  // It gates on the validated preflight output, never on the raw dispatch input, and its bound
  // is the 15 minutes the reviewed retention states.
  const reconcile = jobOf(workflow, 'reconcile');
  assert.deepEqual(needsOf(reconcile), ['preflight']);
  assert.equal(reconcile.if,
    "github.ref == 'refs/heads/main' && (needs.preflight.outputs.operation == 'reconcile' || needs.preflight.outputs.operation == 'full' || needs.preflight.outputs.operation == 'smoke')");
  assert.doesNotMatch(reconcile.if, /inputs\.operation/, 'reconcile must not gate its job on the raw dispatch input');
  assert.equal(reconcile.environment, 'beta');
  assert.equal(reconcile.permissions['id-token'], 'write');
  assert.equal(reconcile.permissions.actions, 'read', 'reconcile reads the recent lifecycle artifacts');
  // The ordinary bound is 15 minutes; the one 90-day migration dispatch is bounded to 30.
  assert.equal(reconcile['timeout-minutes'],
    "${{ inputs.operation == 'reconcile' && inputs.reconcile_lookback_days == '90' && 30 || 15 }}");
  const reconcileCredentials = reconcile.steps.filter((step) => (step.uses ?? '').includes('configure-aws-credentials'));
  assert.equal(reconcileCredentials.length, 1, 'reconcile has exactly one AWS credential step');
  assert.equal(reconcileCredentials[0].with['role-session-name'],
    'e2e-${{ github.run_id }}-${{ github.run_attempt }}',
    'reconcile must set the run-scoped credential session');
  // #217: the lookback is a closed dispatch input, 7 or 90, and only the reconcile operation
  // accepts the 90-day migration window. The job deadline follows the window it reads.
  const inputs = workflow.triggers.workflow_dispatch.inputs;
  assert.equal(inputs.reconcile_lookback_days.type, 'choice');
  assert.deepEqual(inputs.reconcile_lookback_days.options, ['7', '90'],
    'the lookback is a closed dispatch input');
  assert.equal(reconcile.env.E2E_ACCOUNT_RECONCILE_LOOKBACK_DAYS, '${{ inputs.reconcile_lookback_days }}');
  assert.equal(reconcile.env.E2E_ACCOUNT_RECONCILE_DEADLINE_SECONDS,
    "${{ inputs.reconcile_lookback_days == '90' && '1500' || '720' }}");
  const validation = stepNamed(preflight,
    'Validate the dispatch operation, trigger and input scope');
  assert.equal(validation.env.RECONCILE_LOOKBACK_DAYS, '${{ inputs.reconcile_lookback_days }}');
  assert.match(validation.run, /7\|90\) ;;/);
  assert.match(validation.run, /reconcile_lookback_days is only accepted by operation reconcile/);
  assert.match(stepNamed(reconcile, 'Reconcile recent E2E leftover identities').run,
    /node scripts\/reconcile-accounts\.mjs/);
  // Every gate suite runs after the reconcile job, so a run starts from a reconciled
  // environment and cannot report a clean one it did not verify.
  for (const operation of ['full', 'smoke']) {
    assert.deepEqual(needsOf(jobOf(workflow, operation)), ['preflight', 'reconcile'],
      `${operation} must run after reconcile`);
  }

  // #358: the credential-free `record` job is gone with the qualification ledger. The gate's
  // verdict is the run's own conclusion, so no job validates, attaches or reproduces a record.
  assert.equal(workflow.jobs.some((candidate) => candidate.id === REMOVED_LEDGER_JOB), false,
    'the gate entry must declare no record job');
  assert.doesNotMatch(qualify, /verify-qualification-record\.mjs/);
  for (const job of workflow.jobs) {
    assert.equal(stringsIn(job).some((value) => /qualification:generate|qualification:verify/.test(value)), false,
      `${job.id} must not produce or verify a ledger`);
  }

  // The release decision is the green `full` run: there is no human approval job and no
  // approval Environment. The dispatch event (actor and time) and the run object are the audit
  // trail.
  assert.equal(workflow.jobs.some((candidate) => candidate.id === 'approve'), false,
    'the gate entry must not declare an approval job');
  assert.equal(Object.hasOwn(inputs, 'dispatched_by'), true);
  assert.doesNotMatch(qualify, /beta-release-approval/);
  assert.doesNotMatch(qualify, /AwaitingApproval|Approved|Rejected/);
  // The workflow's last job is `smoke`, whose last step uploads the failure screenshots every
  // operation keeps. No job follows it, and none reads another job's ledger.
  const lastJob = workflow.jobs.at(-1);
  assert.equal(lastJob.id, 'smoke', 'smoke must be the last gate job');
  assert.equal(lastJob.steps.at(-1).with['if-no-files-found'], 'ignore',
    'the last step must still ignore a run that produced no failure screenshot');
});

test('[c1] the consumer-side drift gate and the qualification ledger are removed from the entry', () => {
  // #259: the drift gate (#228) is deleted, so `full` no longer consults another run's revision
  // artifact. #358: the qualification ledger is deleted too, so no job validates or attaches a
  // record. The deleted paths, jobs and artifacts must not return; the pins below keep what the
  // deletions had to leave standing.
  const full = jobOf(workflow, 'full');

  // `full` keeps only the scopes a remaining step uses.
  assert.deepEqual(full.permissions, { contents: 'read', 'id-token': 'write' });
  assert.ok(Object.keys(full.env).length > 0, 'full must declare its job environment');
  // Exactly one Actions read scope remains: `reconcile`'s own lifecycle lookback lists other
  // runs' artifacts, and no other job does.
  assert.deepEqual(workflow.jobs.filter((candidate) => Object.hasOwn(candidate.permissions, 'actions'))
    .map((candidate) => candidate.id), ['reconcile'], 'only reconcile may hold actions: read');
  assert.deepEqual(jobOf(workflow, 'reconcile').permissions,
    { actions: 'read', contents: 'read', 'id-token': 'write' });
  // No gate job may authenticate to the Actions API: the removed drift steps held the only
  // `secrets.GITHUB_TOKEN` uses outside `reconcile`, whose lifecycle lookback needs it.
  for (const name of ['preflight', 'full', 'smoke']) {
    assert.equal(stringsIn(jobOf(workflow, name)).some((value) => value.includes('secrets.GITHUB_TOKEN')), false,
      `${name} must hold no Actions API credential`);
  }
  assert.ok(stringsIn(jobOf(workflow, 'reconcile')).includes('${{ secrets.GITHUB_TOKEN }}'),
    'reconcile is the one job that reads the Actions API');

  // `full` runs its own before-observation, the release-gating suite and the after-observation,
  // in that order, and nothing compares another run's evidence in between. #385: the order is
  // read from the commands the steps run — the two `pnpm e2e:collect` tuple reads and the suite —
  // rather than from a name filter that could not see a step it did not already name.
  const fullSteps = jobOf(workflow, 'full').steps;
  const tupleReads = fullSteps
    .map((step, index) => ({ run: (step.run ?? '').trim(), index }))
    .filter((step) => step.run === 'pnpm e2e:collect');
  assert.equal(tupleReads.length, 2, 'full must read the deployed tuple exactly twice: before and after the suite');
  const suiteStep = fullSteps.findIndex((step) => (step.run ?? '').includes('pnpm test'));
  assert.ok(suiteStep >= 0, 'full must run the release-gating suite');
  const captureAfter = fullSteps.findIndex((step) => (step.run ?? '').trim() === 'node scripts/e2e-environment.mjs capture --phase after');
  assert.ok(captureAfter >= 0, 'full must capture the Beta worker identity after the suite');
  assert.ok(tupleReads[0].index < suiteStep, 'the before-observation must precede the suite');
  // The four steps are one chain, so every edge is stated: the before-read, the suite, the
  // capture the suite leaves behind, and the after-read. Dropping the `suite -> capture` edge
  // would let the after-capture move ahead of the suite while still sitting between the two
  // tuple reads, which is the ordering this block exists to refuse.
  assert.ok(suiteStep < captureAfter, 'the suite must precede the Beta worker identity after-capture, so that capture reads the post-suite state');
  assert.ok(captureAfter < tupleReads[1].index, 'the after-capture must precede the after-observation');

  // The gate's modules and identifiers are gone; none may return to the workflow.
  for (const path of REMOVED_DRIFT_PATHS) {
    assert.equal(existsSync(join(repositoryRoot, path)), false, `${path} must not be restored: the drift gate is removed (#259)`);
  }
  for (const token of REMOVED_DRIFT_TOKENS) {
    assert.equal(qualify.includes(token), false, `the gate entry must not name the removed drift-gate token ${token}`);
  }

  // #358: no ledger artifact and no ledger program may reappear in the entry. The diagnostics
  // artifact keeps its own files under the gate name; the report path is the gate report.
  for (const token of REMOVED_LEDGER_ARTIFACTS) {
    assert.equal(qualify.includes(token), false, `the gate entry must not name the removed ledger artifact ${token}`);
  }
  for (const token of REMOVED_LEDGER_TOKENS) {
    assert.equal(qualify.includes(token), false, `the gate entry must not name the removed ledger token ${token}`);
  }
  assert.equal(workflow.jobs.some((candidate) => candidate.id === REMOVED_LEDGER_JOB), false,
    'the gate entry must declare no record job');
  assert.doesNotMatch(qualify, /qualification-record\.json/);
  assert.deepEqual(artifactPaths(full, GATE_DIAGNOSTICS), [
    '.e2e-inputs/live-identity.json',
    '.e2e-inputs/service-release.json',
    '.e2e-inputs/beta-environment-before.json',
    '.e2e-inputs/beta-environment-after.json',
    'deployment-evidence-before.json',
    'deployment-evidence.json',
    GATE_REPORT_PATH,
    'test-results/beta-environment-verdict.json',
    'test-results/**/error-context.md',
  ]);
  // The report the run keeps is declared once, as the job environment the reporter reads.
  assert.equal(full.env.E2E_REPORT_PATH, GATE_REPORT_PATH);
  assert.doesNotMatch(qualify, /E2E_QUALIFICATION_REPORT/);
  // #563: the account-budget cap follows the current @regression selection (22 tests).
  // Two `rejection-contract` probes lease no account; the other twenty tests each lease
  // one workerAccount row. Seventeen run with retries: 0 — 12 agent-chat + 3 vto + 2
  // wardrobe — so those consume 17 leases. The three default-retry leasers
  // (account-deletion, auth-startup, worker-smoke) can take initial + two CI retries = 3
  // attempts each, at most 9 more. Worst-case demand is 17 + 9 = 26; the cap is 30, four
  // leases of headroom. Keep this arithmetic and the workflow comment in step with the
  // selection. `maxActiveAccounts` stays 2 = E2E_WORKERS: one attempt leases one account.
  const fullNewAccountCap = Number(full.env.E2E_MAX_NEW_ACCOUNTS_PER_RUN);
  const fullWorstCaseLeases = 12 + 3 + 2 + 3 * 3;
  assert.equal(fullWorstCaseLeases, 26);
  assert.equal(full.env.E2E_MAX_ACTIVE_ACCOUNTS, '2');
  assert.equal(fullNewAccountCap, 30);
  assert.equal(fullNewAccountCap - fullWorstCaseLeases, 4, 'the full cap keeps four leases of headroom');

  // The `smoke` diagnostic keeps its own evidence: the authenticated observation and its
  // revision upload, which no machine reads any more, and no verdict of its own.
  const smoke = jobOf(workflow, 'smoke');
  assert.equal(stepNamed(smoke, 'Upload tested revisions').with.name,
    'tested-revisions-${{ github.run_id }}-${{ github.run_attempt }}');
  assert.match(stepNamed(smoke, 'Confirm authenticated deployed tuple remained stable').run, /pnpm e2e:collect/);
  for (const name of ['preflight', 'smoke', 'reconcile']) {
    assert.equal(stringsIn(jobOf(workflow, name)).some((value) => value.includes('verify-smoke-drift')), false,
      `${name} must never run the removed drift gate`);
  }

  // No workflow may reference the deleted vendored contract.
  for (const [name, source] of [['beta-e2e.yml', qualify], ['check.yml', check]]) {
    assert.doesNotMatch(source, /vendor/, `${name} must not reference the deleted vendored contract`);
  }
});

test('[c1] no gate job downloads a producer deployment record or checks out producer source', () => {
  for (const name of ['preflight', 'reconcile', 'full', 'smoke']) {
    const job = jobOf(workflow, name);
    for (const token of ['platform-deployment-record.json', '.e2e-inputs/deployment-record.json']) {
      assert.equal(stringsIn(job).some((value) => value.includes(token)), false,
        `${name} must not retain the retired ${token}`);
    }
    for (const step of job.steps) {
      assert.notEqual(step.with.repository, 'anywear-ai/AnyWear-Infra', `${name} must not check out the Infra observer`);
    }
  }
  // The full job writes and retains the two files it reads the live tuple from: the live
  // identity and the Service release identity (#193 renamed the identity input and removed the
  // manifest bytes from the path). #385: the duplicate path-membership assertions are removed —
  // block 4's `artifactPaths(full, GATE_DIAGNOSTICS)` equality above states the whole list, so a
  // dropped `.e2e-inputs` entry cannot pass there and this copy added nothing.
  const full = jobOf(workflow, 'full');
  assert.equal(stringsIn(full).some((value) => value.includes('service-artifacts.json')), false);
  assert.doesNotMatch(qualify, /service-artifacts\.json/);
  assert.doesNotMatch(qualify, /manifest_asset_id|manifest_sha256/);
});

test('[c1] the only activation switch in this repository is ENABLE_BETA_MUTATION', () => {
  const names = new Set(stringsIn(workflow)
    .flatMap((value) => [...value.matchAll(/\bENABLE_[A-Z0-9_]+\b/g)].map((match) => match[0])));
  assert.deepEqual([...names], ['ENABLE_BETA_MUTATION']);
  assert.doesNotMatch(check, /\bENABLE_[A-Z0-9_]+\b/);
  const guard = readFileSync(join(repositoryRoot, 'scripts', 'execution-guard.mjs'), 'utf8');
  assert.match(guard, /environment\.ENABLE_BETA_MUTATION/);
  assert.doesNotMatch(guard, /ENABLE_INFRA_E2E/);
});

test('[c1] the daily reconcile dispatch belongs to AnyWear-Infra and no E2E schedule entry remains', () => {
  // #344: `AnyWear-Infra`'s scheduled entry is the single starter of the daily reconcile. It
  // dispatches this entry with `operation=reconcile` and `trigger=scheduled`, because the
  // execution guard requires `workflow_dispatch` and a `schedule` event here would fail closed.
  // The E2E schedule file, its cron trigger and its own `gh workflow run` shape are deleted
  // with the move and must not return: a second starter would be a second writer of the
  // account-pool schedule.
  assert.equal(existsSync(join(directory, REMOVED_SCHEDULE_ENTRY)), false,
    `${REMOVED_SCHEDULE_ENTRY} must not return: the daily reconcile dispatch moved to AnyWear-Infra (#344)`);
  for (const name of entries) {
    const source = read(name);
    assert.doesNotMatch(source, /^ {2}schedule:\n/m, `${name} must declare no schedule trigger`);
    assert.doesNotMatch(source, /^\s*-\s*cron:/m, `${name} must declare no cron trigger`);
    assert.doesNotMatch(source, /gh workflow run/, `${name} must not dispatch this repository's own entry`);
    for (const token of REMOVED_SCHEDULE_TOKENS) {
      assert.equal(source.includes(token), false, `${name} must not name the deleted ${REMOVED_SCHEDULE_ENTRY}`);
    }
  }
  for (const name of readdirSync(join(repositoryRoot, 'scripts')).filter((file) => file.endsWith('.mjs')).sort()) {
    // The census names the deleted file and the forbidden dispatch shape to assert on them, so
    // it excludes itself from its own scan (the same exclusion `record-reader-census.test.mjs`
    // makes).
    if (`scripts/${name}` === CENSUS) continue;
    const source = readFileSync(join(repositoryRoot, 'scripts', name), 'utf8');
    assert.doesNotMatch(source, /gh workflow run/, `scripts/${name} must not dispatch this repository's own entry`);
    for (const token of REMOVED_SCHEDULE_TOKENS) {
      assert.equal(source.includes(token), false, `scripts/${name} must not name the deleted ${REMOVED_SCHEDULE_ENTRY}`);
    }
  }

  // The receiver keeps exactly what the Infra entry dispatches: the closed operation menu and
  // the `scheduled` trigger bound to the reconcile operation and slot offset 0.
  const validation = stepNamed(jobOf(workflow, 'preflight'),
    'Validate the dispatch operation, trigger and input scope');
  const scheduled = triggerBranch(validation.run, 'scheduled');
  assert.match(scheduled, /trigger scheduled requires operation reconcile/);
  assert.match(scheduled, /trigger scheduled requires worker_slot_offset 0/);
  // #385: the two option-array copies are removed — block 1's `operation` and `trigger` menu
  // assertions above are the single statement of the same closed sets, in this file.
});

test('[c1] the preflight admits a gate through one credential-free outbound writer read', () => {
  // #344: the admission is one check in the credential-free preflight, carried by two steps:
  // one mints its own read-only App token for `AnyWear-Infra` (`actions: read` only, #344
  // allocation 7) with the same app id and private key the Service read uses, and the other
  // reads the writer runs through `scripts/writer-admission.mjs`. The mint is a step of its own
  // because every App token in this repository is minted by that reviewed action.
  const preflight = jobOf(workflow, 'preflight');
  const token = stepNamed(preflight, 'Generate Infra writer read token');
  assert.equal(token.uses, 'actions/create-github-app-token@v3');
  assert.equal(token.with['app-id'], '${{ vars.APP_ID }}');
  assert.equal(token.with['private-key'], '${{ secrets.APP_PRIVATE_KEY }}');
  assert.equal(token.with.repositories, 'AnyWear-Infra');
  assert.equal(token.with['permission-actions'], 'read');
  assert.equal(Object.hasOwn(token.with, 'permission-contents'), false);
  assert.notEqual(token.with['permission-actions'], 'write');

  const admission = stepNamed(preflight, 'Admit this gate only when no Infra writer holds the tuple');
  assert.equal(admission.env.GH_TOKEN, '${{ steps.infra-writer-token.outputs.token }}');
  assert.equal(admission.env.DISPATCHED_BY, '${{ inputs.dispatched_by }}');
  // One declared command, and one input: the rule's only exemption is the dispatch's
  // `dispatched_by` matching a candidate run — there is no second exemption flag.
  assert.equal(admission.run, 'node scripts/writer-admission.mjs --dispatched-by "$DISPATCHED_BY"');

  // #344 review: the read belongs to the operator entry. `manual` is the human dispatch of all
  // three operations and `release-gate` the human re-gate; the automated dispatches are the
  // writer's own children, so the gate skips the read entirely for them instead of letting a
  // queued foreign writer refuse them. Both steps carry the same gate, so an automated dispatch
  // mints no token either.
  //
  // #358: the retired `release-qualify` spelling is deleted from the gate, so an operator cannot
  // dispatch a value that skips the read.
  const gate = admission.if;
  assert.equal(gate, "inputs.trigger == 'manual' || inputs.trigger == 'release-gate'",
    'the admission must be gated on the operator triggers');
  assert.equal(token.if, gate, 'the token mint must carry the admission gate');

  const gated = admittedTriggers(gate);
  assert.deepEqual([...gated].sort(), ['manual', 'release-gate'],
    'only the operator dispatch triggers may reach the admission read');
  // The deploy chain's `full` (`operation=full`, `trigger=deploy-gate`), the deployment smoke and
  // the daily reconcile are automated: they do not run the admission, so they cannot be refused
  // by a queued foreign writer.
  for (const automated of ['deploy-gate', 'deploy-smoke', 'scheduled']) {
    assert.equal(gated.has(automated), false, `trigger ${automated} must skip the admission read`);
  }

  // The step sits after the source and operation-scope checks and before the Service read, so
  // it precedes every job that can hold an AWS credential; it declares no environment and no
  // AWS or OIDC material of its own. #369: the position is an index into the parsed step list.
  const preflightSteps = stepNames(preflight);
  const admissionIndex = preflightSteps.indexOf('Admit this gate only when no Infra writer holds the tuple');
  assert.ok(admissionIndex > preflightSteps.indexOf('Require protected execution'));
  assert.ok(admissionIndex < preflightSteps.indexOf('Generate Service artifact read token'));
  assert.equal(existsSync(join(repositoryRoot, 'scripts', 'writer-admission.mjs')), true,
    'the admission program must be a shipped script');

  // Both new steps are credential-free: the job's absent environment and its parsed permissions
  // are unchanged by the addition.
  assert.deepEqual(preflight.permissions, { contents: 'read' });
  assert.equal(preflight.environment, undefined);
  for (const step of [token, admission]) {
    assert.equal((step.uses ?? '').includes('configure-aws-credentials'), false);
    assert.equal(stringsIn(step).some((value) => value.includes('id-token')), false);
  }
});

// #287: the cleanup capability version ARN is read from the deployment by one resolver, pinned
// once per job, and gated before the first account or deletion. The retired repository variable
// must not return, and no second reader may appear.
test('[c1] both entries read the cleanup capability version from the deployment, once per job', () => {
  // No workflow reads the retired repository variable, in any spelling.
  for (const [name, source] of [['beta-e2e.yml', qualify], ['check.yml', check]]) {
    assert.doesNotMatch(source, /vars\.BETA_CLEANUP_STATE_MACHINE_VERSION_ARN/, `${name} must not read the retired repository variable`);
  }
  const entries = [
    ['reconcile', 'Load the Beta pool and the live cleanup identity'],
    ['full', 'Load Beta test identity configuration'],
    ['smoke', 'Load Beta test identity configuration'],
  ];
  for (const [name, header] of entries) {
    // #369: the per-job facts are counts over the job's parsed steps, so a second resolve or a
    // second pin fails wherever in the job it sits, not only where a slice would have looked.
    const runs = jobOf(workflow, name).steps.map((step) => step.run ?? '');
    // Exactly one resolve in the job: nothing re-resolves the value for use.
    assert.equal(runs.filter((run) => run.includes('node scripts/cleanup-capability.mjs resolve')).length, 1,
      `${name} must resolve the version exactly once in its job`);
    // The pin is written once: no later step re-derives or overwrites it.
    assert.equal(runs.filter((run) => run.includes('BETA_CLEANUP_STATE_MACHINE_VERSION_ARN=')).length, 1,
      `${name} must write the pin exactly once`);
    // The resolve sits inside the identity-configuration step that fixes the envelope's Service
    // identity, and the command substitution is the command: a refused resolve fails the step.
    const identity = stepNamed(jobOf(workflow, name), header);
    assert.match(identity.run, /version_arn=\$\(node scripts\/cleanup-capability\.mjs resolve\)/,
      `${name} must pin the resolved value with a command substitution that carries the failure`);
    assert.match(identity.run, /echo "BETA_CLEANUP_STATE_MACHINE_VERSION_ARN=\$version_arn"/,
      `${name} must pin the resolved value in the job environment`);
    assert.match(identity.run, /\} >> "\$GITHUB_ENV"/,
      `${name} must append the resolved value to the job environment`);
  }
  // #370 item 6: in each gate job the cleanup-capability gate runs in the suite step, not in a
  // second step. The set of step names whose `run` names the gate must be exactly the suite
  // step, so a gate moved into a separate step, wrapped in its own `if:`, or dropped fails.
  //
  // Retired: the order *inside* one `run:` block. `bash -e` aborts the step when the gate
  // refuses, so a reorder shows as a failed run; it becomes assertable as structure only if the
  // gate becomes its own step, and `beta-e2e.yml` does not change.
  const suiteSteps = [
    ['full', 'Run the release-gating business regression suite'],
    ['smoke', 'Run deployed Beta smoke tests'],
    ['reconcile', 'Reconcile recent E2E leftover identities'],
  ];
  for (const [name, suiteStep] of suiteSteps) {
    const gated = jobOf(workflow, name).steps
      .filter((step) => /\bcleanup-capability\.mjs gate\b/.test(step.run ?? ''))
      .map((step) => step.name);
    assert.deepEqual(gated, [suiteStep],
      `${name}: the only step that names the cleanup-capability gate must be the suite step`);
  }
});

test('[c1] no workflow or shipped script carries a version ARN or a second reader', () => {
  const scripts = readdirSync(join(repositoryRoot, 'scripts'))
    .filter((name) => /\.mjs$/.test(name) && !/\.test\.mjs$/.test(name)).sort();
  assert.ok(scripts.includes('cleanup-capability.mjs'), 'the resolver must exist');
  for (const name of scripts) {
    const text = readFileSync(join(repositoryRoot, 'scripts', name), 'utf8');
    // The only copy of the version-ARN grammar is the reviewed constant in the operation; a
    // shipped script carries no ARN literal, so no copy of a deployed revision is committed.
    assert.doesNotMatch(text, /arn:aws:states:[a-z0-9-]+:\d{12}:stateMachine:/, `${name} must not carry a version ARN`);
    assert.doesNotMatch(text, /list-state-machine-versions/, `${name} must not read the published-version list`);
  }
  for (const name of entries) {
    assert.doesNotMatch(read(name), /arn:aws:states:[a-z0-9-]+:\d{12}:stateMachine:/, `${name} must not carry a version ARN`);
  }
  // The resolver is the only reader: no other shipped script invokes it or the variable.
  const readers = scripts.filter((name) => name !== 'cleanup-capability.mjs'
    && readFileSync(join(repositoryRoot, 'scripts', name), 'utf8').includes('cleanup-capability.mjs'));
  assert.deepEqual(readers, ['cleanup-worker-accounts.mjs', 'reconcile-accounts.mjs'],
    'only the teardown and the reconcile import the start guard, and neither resolves the value');
  // `minimum-supported-client.json` remains the only committed live-path input.
  assert.equal(existsSync(join(repositoryRoot, 'minimum-supported-client.json')), true);
});

test('[c2] the retired workflow file and the retired dispatch literals are gone', () => {
  // #358 step 5: the refusal stub, the two retired trigger spellings and the retired Infra
  // gate-job name were the last transitional literals in this repository. They are deleted once
  // `AnyWear-Infra` dispatches `deploy-gate`/`release-gate` and runs its gate job; the census
  // keeps them deleted, because each one's failure mode is silent: an old-name dispatch would
  // 404, an old trigger value would be refused at dispatch, and an old gate-job name would make
  // a live writer invisible to the admission read.
  assert.equal(existsSync(join(directory, RETIRED_ENTRY)), false,
    `${RETIRED_ENTRY} must not exist: the entry is beta-e2e.yml and the stub is deleted`);
  assert.deepEqual(entries.filter((name) => name.includes('beta-qualification')), [],
    'no workflow file may carry the retired entry name');
  const sources = entries.map((name) => [name, read(name)]);
  for (const trigger of RETIRED_TRIGGERS) {
    assert.equal(qualify.includes(trigger), false, `the gate entry must not name the retired trigger ${trigger}`);
    for (const [name, source] of sources) {
      assert.equal(source.includes(trigger), false, `${name} must not carry the retired trigger value ${trigger}`);
    }
  }
  for (const [name, source] of sources) {
    assert.equal(source.includes(RETIRED_HOLD_JOB), false, `${name} must not name the retired Infra gate job ${RETIRED_HOLD_JOB}`);
  }
  // #491 Step A: the writer admission shipped script accepts both the old and the new gate-job
  // name for each workflow until the Gate C cleanup retires the old names.
  const admission = readFileSync(join(repositoryRoot, 'scripts', 'writer-admission.mjs'), 'utf8');
  assert.equal(admission.includes(RETIRED_HOLD_JOB), false,
    `scripts/writer-admission.mjs must not accept the retired gate job ${RETIRED_HOLD_JOB}`);
  assert.match(admission, /'mutate\.yml': Object\.freeze\(\['e2e-hold', 'e2e-gate'\]\)/);
  assert.match(admission, /'schedule\.yml': Object\.freeze\(\['hold', 'e2e-gate'\]\)/);
});

test('[c3] the docs carry no retired literal', () => {
  // #358 step 5 cleans the prose the way it cleaned the code. A doc that still describes the
  // ledger, the retired trigger values, the retired gate-job name or the old entry file name
  // sends a reader to a mechanism that no longer exists.
  const docs = ['AGENTS.md', 'README.md', 'docs/account-reconcile.md', 'docs/scenario-inventory.md'];
  // The one file allowed to name the retired lifecycle path: it documents the named exception
  // that keeps pre-rename lifecycle artifacts bound (see the test below).
  const LIFECYCLE_EXCEPTION = 'docs/account-reconcile.md';
  const retired = [
    'qualification-record.json',
    'anywear_beta_qualification',
    'verifyQualificationForPromotion',
    'beta-qualification-',
    'qualification-environment.mjs',
    '.qualification-inputs/',
    'E2E_QUALIFICATION_REPORT',
    'qualification:generate',
    'qualification:verify',
    'qualification:collect',
    'deploy-qualify',
    'release-qualify',
    'qualify-hold',
  ];
  for (const path of docs) {
    const text = readFileSync(join(repositoryRoot, path), 'utf8');
    for (const token of retired) {
      assert.equal(text.includes(token), false, `${path} must not carry the retired literal ${token}`);
    }
    if (path === LIFECYCLE_EXCEPTION) continue;
    assert.equal(text.includes('beta-qualification.yml'), false,
      `${path} must not name the retired workflow file: the entry is beta-e2e.yml`);
  }

  // #385: the doc prose and heading pins, and the two-space `actionlint` indentation regex,
  // are removed with their accepted risks recorded in the delivery: stale runbook prose is
  // found by a reader or an operator following the runbook, and an invalid `actionlint` path
  // still fails `actionlint` itself in `check.yml`. The tombstone below stays, because it is
  // what keeps the retired entry name out of `actionlint`'s reviewed exception.
  const actionlint = readFileSync(join(repositoryRoot, '.github', 'actionlint.yaml'), 'utf8');
  assert.equal(actionlint.includes('beta-qualification'), false);
});
