import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { jobOf, readWorkflow, stepNamed } from '../tests/support/workflow-structure.mjs';
import { repositoryRoot } from './test-selection.mjs';

// #163 follow-up: an environment-scope guard for the workflows. A job that declares no
// `environment:` resolves `vars.*` and `secrets.*` at repository scope, so a value that
// only exists on the protected `beta` environment reads as empty there. The entry's
// environment-free `preflight` must therefore resolve the deployment account and region
// from workflow constants, and every environment-only value must stay in a job that
// declares `environment: beta`.
//
// The repository has no YAML parser in devDependencies, so this check reads the workflows
// through the dependency-free reader in `tests/support/workflow-structure.mjs` (#369): the
// workflow's `env`, `triggers`, `concurrency` and jobs, each job with its own `env`,
// `permissions`, `environment`, `needs`, `if`, `outputs` and ordered steps, and each step with
// the fields it declares. A claim about what the entry declares is a value, a name or an
// absence read from that parse; a whole-file absence scan stays the excluded form it always was.
//
// The `gh release verify` / `attestations: read` pin below is currently **vacuous**: no step
// in this repository invokes `gh release verify` today. It is kept generic so the first
// step that does must declare the attestation read scope.

const workflowDirectory = join(repositoryRoot, '.github', 'workflows');
// GitHub Actions accepts both workflow extensions. Scan both, so a `.yaml` workflow cannot
// escape the environment-scope guard by its suffix.
const files = readdirSync(workflowDirectory).filter((name) => /\.ya?ml$/.test(name)).sort();
const read = (name) => readFileSync(join(workflowDirectory, name), 'utf8');
const parsed = (name) => readWorkflow(name);

// The names that exist only on the protected environment (or would only be correct there).
// Keep this list explicit: it is the reviewable statement of what a no-environment job may
// not resolve, independently of which job carries it. #180 keeps BETA_CLIENT_URL and
// BETA_SERVICE_URL here even though the qualification entry now reads the same public
// endpoints from workflow constants: the environment-scoped copies still exist, and a
// no-environment job that started resolving them again would read empty values.
const ENVIRONMENT_SCOPED = Object.freeze([
  'AWS_ACCOUNT_ID',
  'AWS_REGION',
  'BETA_CLIENT_URL',
  'BETA_SERVICE_URL',
  'BETA_CLEANUP_STATE_MACHINE_VERSION_ARN',
  'E2E_CLEANUP_SERVICE_IMAGE_DIGEST',
  'E2E_CLEANUP_SERVICE_SOURCE_SHA',
  'E2E_TEST_CONTROL_VERSION_ARN',
]);

// Every string a parsed value carries, freed of the shape that holds it. A reference claim reads
// this list, so a job that resolves an environment-scoped name in any field of the parse fails
// without the test knowing which field carries it.
function stringsIn(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value && typeof value === 'object') return Object.values(value).flatMap(stringsIn);
  return [];
}

// The `needs:` of one parsed job as a list — one dependency is a scalar, several are a flow
// sequence, and a job with no `needs:` depends on nothing.
function needsOf(job) {
  if (job.needs === undefined) return [];
  return Array.isArray(job.needs) ? job.needs : [job.needs];
}

// #370: the operation names a live-identity publication admits, read as a value set from the
// parsed `run`: every `"$OPERATION" == <name>` comparison the publication branch states.
function publishedOperations(run) {
  return [...run.matchAll(/"\$OPERATION" == ([a-z][a-z-]*)/g)].map((match) => match[1]);
}

const workflow = parsed('beta-e2e.yml');
const environmentReference = (name) => new RegExp(`\\$\\{\\{\\s*(?:vars|secrets)\\.${name}\\s*\\}\\}`);

test('the deployment account and region are literal workflow constants', () => {
  const env = workflow.env;
  assert.equal(env.AWS_ACCOUNT_ID, '650880818323', 'workflow AWS_ACCOUNT_ID must be the literal account');
  assert.equal(env.AWS_REGION, 'ap-east-1', 'workflow AWS_REGION must be the literal region');

  // #180: the two public Beta endpoints are workflow constants for the same reason as the
  // account and region. The environment-free preflight must read the live tuple, and it
  // cannot resolve the environment-scoped copies. Exactly one declaration keeps the
  // preflight comparison, the suite and the record on the same endpoints.
  for (const name of ['E2E_CLIENT_URL', 'E2E_SERVICE_URL']) {
    assert.match(env[name], /^https:\/\/[a-z0-9-]+\.cloudfront\.net$/, `workflow ${name} must be the literal public endpoint`);
  }
  for (const candidate of workflow.jobs) {
    for (const name of ['E2E_CLIENT_URL', 'E2E_SERVICE_URL']) {
      assert.ok(!Object.hasOwn(candidate.env, name), `${candidate.id} must inherit the workflow ${name} constant rather than override it`);
    }
  }

  // These values are constants for every job, so no job may shadow them.
  for (const file of files) {
    for (const candidate of parsed(file).jobs) {
      assert.ok(!Object.hasOwn(candidate.env, 'AWS_ACCOUNT_ID'), `${file}:${candidate.id} must not shadow AWS_ACCOUNT_ID`);
      assert.ok(!Object.hasOwn(candidate.env, 'AWS_REGION'), `${file}:${candidate.id} must not shadow AWS_REGION`);
    }
  }

  // The environment-scoped repository variables must not be the source of account/region
  // anywhere: a job without an environment would read them as empty.
  const environmentAccount = /\$\{\{\s*vars\.AWS_(?:ACCOUNT_ID|REGION)\s*\}\}/;
  for (const file of files) {
    assert.doesNotMatch(read(file), environmentAccount, `${file} must not resolve the account/region from repository variables`);
  }
});

test('no job without an environment references an environment-scoped name', () => {
  const allJobs = files.flatMap((file) => parsed(file).jobs.map((job) => ({ file, job })));
  // Discovery sanity: the repository has both environment and environment-free jobs, so the
  // assertions below judge a real split rather than an empty set.
  assert.ok(allJobs.some(({ job }) => job.environment !== undefined), 'no environment job was discovered');
  assert.ok(allJobs.some(({ job }) => job.environment === undefined), 'no environment-free job was discovered');

  for (const { file, job } of allJobs) {
    if (job.environment !== undefined) continue;
    for (const name of ENVIRONMENT_SCOPED) {
      const reference = environmentReference(name);
      assert.equal(stringsIn(job).some((value) => reference.test(value)), false,
        `${file}:${job.id} declares no environment: and must not reference ${name}`);
    }
  }
});

test('preflight is environment-free and its effective env resolves at repository scope', () => {
  const preflight = jobOf(workflow, 'preflight');
  assert.equal(preflight.environment, undefined, 'preflight must not declare an environment');
  assert.equal(preflight.permissions['id-token'], undefined, 'preflight must not request an OIDC token');

  // Effective env = the workflow constants merged with the job env. Anything that names an
  // environment-only value would read as empty here, before the credential jobs.
  const effective = { ...workflow.env, ...preflight.env };
  for (const [key, value] of Object.entries(effective)) {
    for (const name of ENVIRONMENT_SCOPED) {
      assert.doesNotMatch(value, new RegExp(`\\b${name}\\b`),
        `preflight env ${key} must not resolve environment-scoped ${name}`);
    }
    assert.doesNotMatch(value, /\$\{\{\s*secrets\./, `preflight env ${key} must not read a secret`);
  }

  // The names the preflight does read are dispatch inputs or repository-scope values.
  const workflowVariables = Object.values(effective).flatMap((value) => [...value.matchAll(/\$\{\{\s*vars\.([A-Za-z0-9_]+)\s*\}\}/g)].map((match) => match[1]));
  for (const name of workflowVariables) {
    assert.ok(!ENVIRONMENT_SCOPED.includes(name), `preflight env must not read repository variable ${name}, which is environment-scoped`);
  }
});

test('the cleanup capability version is read from the deployment, never from a repository variable', () => {
  // #287: the value is the one `AnyWearRuntimeStack-beta` publishes. A workflow or a shipped
  // script that read it back from a repository variable would reintroduce exactly the stale copy
  // the issue removed, so the read is refused here.
  const readVariable = /\$\{\{\s*vars\.BETA_CLEANUP_STATE_MACHINE_VERSION_ARN\s*\}\}/;
  for (const file of files) {
    assert.doesNotMatch(read(file), readVariable, `${file} must not read the retired repository variable`);
    assert.doesNotMatch(read(file), /BETA_CLEANUP_STATE_MACHINE_VERSION_ARN:\s*\$\{\{/,
      `${file} must not declare the capability version from a workflow expression`);
  }
  const scripts = readdirSync(join(repositoryRoot, 'scripts'))
    .filter((name) => /\.mjs$/.test(name) && !/\.test\.mjs$/.test(name)).sort();
  assert.ok(scripts.includes('cleanup-capability.mjs'), 'the one resolver must exist');
  for (const name of scripts) {
    const text = readFileSync(join(repositoryRoot, 'scripts', name), 'utf8');
    assert.doesNotMatch(text, readVariable, `scripts/${name} must not read the retired repository variable`);
    assert.doesNotMatch(text, /actions\/variables|gh variable get/,
      `scripts/${name} must not reach the repository-variable API`);
  }
  // Only the resolver's own job step writes the name, and it writes the value it just read.
  // #370: the assignment is a named token inside the parsed `run` scalar, so a re-indent or a
  // renamed step cannot change the answer.
  for (const file of files) {
    for (const job of parsed(file).jobs) {
      for (const step of job.steps) {
        for (const match of (step.run ?? '').matchAll(/BETA_CLEANUP_STATE_MACHINE_VERSION_ARN=("?)([^\s"]*)\1/g)) {
          assert.equal(match[2], '$version_arn', `${file}:${job.id}/${step.name} must set the capability version only from the resolved value`);
        }
      }
    }
  }
});

test('the retired E2E_CLEANUP_SERVICE_SHA variable is removed', () => {
  const readVariable = /\$\{\{\s*vars\.E2E_CLEANUP_SERVICE_SHA\s*\}\}/;
  const declareVariable = /E2E_CLEANUP_SERVICE_SHA:\s*\$\{\{/;
  // The literal names appear here only as fixtures for the two detectors: a regression would
  // take one of these shapes, and both must be refused.
  assert.match('E2E_CLEANUP_SERVICE_SHA: ${{ vars.E2E_CLEANUP_SERVICE_SHA }}', readVariable);
  assert.match('E2E_CLEANUP_SERVICE_SHA: ${{ vars.OTHER }}', declareVariable);
  for (const file of files) {
    assert.doesNotMatch(read(file), readVariable, `${file} must not read the retired repository variable`);
    assert.doesNotMatch(read(file), declareVariable,
      `${file} must not declare the retired variable from a workflow expression`);
  }
  const scripts = readdirSync(join(repositoryRoot, 'scripts'))
    .filter((name) => /\.mjs$/.test(name) && !/\.test\.mjs$/.test(name)).sort();
  for (const name of scripts) {
    const text = readFileSync(join(repositoryRoot, 'scripts', name), 'utf8');
    assert.doesNotMatch(text, /E2E_CLEANUP_SERVICE_SHA/, `scripts/${name} must not contain the retired variable`);
    assert.doesNotMatch(text, /actions\/variables|gh variable get/,
      `scripts/${name} must not reach the repository-variable API`);
  }
  const cleanupOp = readFileSync(join(repositoryRoot, 'tests', 'support', 'service-cleanup-operation.ts'), 'utf8');
  assert.doesNotMatch(cleanupOp, /E2E_CLEANUP_SERVICE_SHA/, `tests/support/service-cleanup-operation.ts must not contain the retired variable`);
});

test('the test-control version is read from the Platform deployment, never a repository variable', () => {
  // #566: the value is `AnyWearPlatformStack-beta`'s `E2eTestControlVersionArn` output. A
  // workflow or shipped script that read it from a repository variable would reintroduce a
  // stale copy, so the read is refused here.
  const readVariable = /\$\{\{\s*vars\.E2E_TEST_CONTROL_VERSION_ARN\s*\}\}/;
  for (const file of files) {
    assert.doesNotMatch(read(file), readVariable, `${file} must not read a repository test-control version`);
    assert.doesNotMatch(read(file), /E2E_TEST_CONTROL_VERSION_ARN:\s*\$\{\{/,
      `${file} must not declare the test-control version from a workflow expression`);
  }
  const scripts = readdirSync(join(repositoryRoot, 'scripts'))
    .filter((name) => /\.mjs$/.test(name) && !/\.test\.mjs$/.test(name)).sort();
  assert.ok(scripts.includes('test-control-capability.mjs'), 'the Platform output resolver must exist');
  for (const name of scripts) {
    const text = readFileSync(join(repositoryRoot, 'scripts', name), 'utf8');
    assert.doesNotMatch(text, readVariable, `scripts/${name} must not read a repository test-control version`);
  }
  // Only the resolver's own job steps write the name, and each writes the resolved value.
  for (const file of files) {
    for (const job of parsed(file).jobs) {
      for (const step of job.steps) {
        for (const match of (step.run ?? '').matchAll(/E2E_TEST_CONTROL_VERSION_ARN=("?)([^\s"]*)\1/g)) {
          assert.equal(match[2], '$test_control_version_arn',
            `${file}:${job.id}/${step.name} must set the test-control version only from the resolved value`);
        }
      }
    }
  }
});

test('the retired machine-auth secret and headers are removed from workflows, scripts and helpers', () => {
  for (const file of files) {
    assert.doesNotMatch(read(file), /CLEANUP_MACHINE_AUTH_SECRET|E2E_MACHINE_CALLER_ID/,
      `${file} must not reference the retired machine auth`);
  }
  const scripts = readdirSync(join(repositoryRoot, 'scripts'))
    .filter((name) => /\.mjs$/.test(name) && !/\.test\.mjs$/.test(name)).sort();
  for (const name of scripts) {
    const text = readFileSync(join(repositoryRoot, 'scripts', name), 'utf8');
    assert.doesNotMatch(text, /CLEANUP_MACHINE_AUTH_SECRET|X-AnyWear-Machine-(Caller|Signature|Expires-At)/,
      `scripts/${name} must not reference the retired machine auth`);
  }
  for (const name of ['cleanup-operation.ts', 'account.ts', 'test-control.ts']) {
    const text = readFileSync(join(repositoryRoot, 'tests', 'support', name), 'utf8');
    assert.doesNotMatch(text, /X-AnyWear-Machine-(Caller|Signature|Expires-At)|CLEANUP_MACHINE_AUTH_SECRET/,
      `tests/support/${name} must not reference the retired machine auth`);
  }
});

test('preflight publishes the reviewed cleanup pair for full and smoke only, and reconcile proves it alone', () => {
  const preflight = jobOf(workflow, 'preflight');
  assert.equal(preflight.outputs.reviewed_service_commit, '${{ steps.live-identity.outputs.reviewed_service_commit }}');
  assert.equal(preflight.outputs.reviewed_service_image_digest, '${{ steps.live-identity.outputs.reviewed_service_image_digest }}');
  // #339/#369: the pair and the publish live in the live-identity step. The step is found by its
  // name in the parsed entry, so a re-indent or a neighbouring step cannot move the answer, and the
  // three facts are existence checks on the shell that step declares.
  const publish = stepNamed(preflight,
    'Verify the live deployed tuple, supported-Client floor and immutable Service release (full and smoke only)');
  assert.match(publish.run, /reviewed_service_commit=\$\(jq/);
  assert.match(publish.run, /reviewed_service_image_digest=\$\(jq/);
  assert.match(publish.run, />> "\$GITHUB_OUTPUT"/);
  // #370 item 7: the operation names the live-identity publication admits are exactly `full` and
  // `smoke`. The names are a value set read from the parsed run — the `"$OPERATION" == <name>`
  // comparisons the `$GITHUB_OUTPUT` block sits behind — so widening the branch to `reconcile`, or
  // dropping it, changes the set and fails. This is the silent half of the rule: a reconcile run
  // carries no reviewed pin, so a widened branch would compare a pair derived from the same live
  // deployment and pass, writing nothing and failing nothing.
  assert.deepEqual(publishedOperations(publish.run), ['full', 'smoke'],
    'the live-identity publication admits exactly the full and smoke operations');
  // The other half: no step of the parsed `reconcile` job publishes the reviewed pair at all, so a
  // publication moved into that job fails even though the operation set above stayed true.
  for (const step of jobOf(workflow, 'reconcile').steps) {
    assert.doesNotMatch(step.run ?? '', /reviewed_service_(?:commit|image_digest)/,
      `reconcile step ${step.name} must publish no reviewed tuple`);
  }
  // `reconcile` is outside the live-identity gate, so it gets its own credential-free proof
  // through the same reader; the step is a preflight step and needs the existing scoped token.
  const proof = stepNamed(preflight, 'Verify the reviewed cleanup source against the immutable Service release');
  assert.equal(proof.if, "steps.operation-scope.outputs.operation == 'reconcile'");
  assert.equal(proof.env.SERVICE_ARTIFACT_READ_TOKEN, '${{ steps.service-artifact-token.outputs.token }}');
  assert.equal(proof.run,
    'node scripts/cleanup-source.mjs verify --operation "$E2E_OPERATION" --service-url "$E2E_SERVICE_URL"');
});

test('every derive step compares the bound pair with the preflight pin before it writes the pair', () => {
  const steps = [
    ['reconcile', 'Load the Beta pool and the live cleanup identity'],
    ['full', 'Load Beta test identity configuration'],
    ['smoke', 'Load Beta test identity configuration'],
  ];
  for (const [name, header] of steps) {
    const step = stepNamed(jobOf(workflow, name), header);
    assert.equal(step.env.EXPECTED_SERVICE_COMMIT, '${{ needs.preflight.outputs.reviewed_service_commit }}',
      `${name} must read the pinned commit`);
    assert.equal(step.env.EXPECTED_SERVICE_IMAGE_DIGEST, '${{ needs.preflight.outputs.reviewed_service_image_digest }}',
      `${name} must read the pinned digest`);
    // #369: what the comparison decides — the derived pair equals the pin, a differing expectation
    // is refused, an absent pin is a no-op for a scheduled reconcile — is fixed behaviourally by
    // `scripts/cleanup-source.test.mjs`. What remains here is that the derive step still calls it.
    assert.match(step.run, /node scripts\/cleanup-source\.mjs gate/,
      `${name} must call the pair comparison`);
  }

  // #370 item 8: every parsed step whose `run` writes `E2E_CLEANUP_SERVICE_SOURCE_SHA` or
  // `E2E_CLEANUP_SERVICE_IMAGE_DIGEST` to `$GITHUB_ENV` also names `cleanup-source.mjs gate`, and
  // the writer set is exactly the three derive steps — so a new step that exports the pair
  // unjudged fails.
  //
  // Retired: the order *inside* one `run:` block, which is a position inside a shell scalar.
  // `bash -e` aborts the step when the gate refuses, so a reorder shows as a failed run either
  // way, and `scripts/cleanup-source.test.mjs` fixes the comparison's semantics behaviourally
  // (a matching pair passes, a differing expectation is refused, an absent pin is a documented
  // no-op for a scheduled reconcile).
  const pairNames = ['E2E_CLEANUP_SERVICE_SOURCE_SHA', 'E2E_CLEANUP_SERVICE_IMAGE_DIGEST'];
  const pairWriters = [];
  for (const job of workflow.jobs) {
    for (const step of job.steps) {
      const run = step.run ?? '';
      if (!pairNames.some((name) => run.includes(`echo "${name}=`))) continue;
      if (!run.includes('>> "$GITHUB_ENV"')) continue;
      pairWriters.push(`${job.id}:${step.name}`);
      assert.match(run, /cleanup-source\.mjs gate/,
        `${job.id}:${step.name} must compare the pair before it reaches the job environment`);
    }
  }
  assert.deepEqual(pairWriters, [
    'reconcile:Load the Beta pool and the live cleanup identity',
    'full:Load Beta test identity configuration',
    'smoke:Load Beta test identity configuration',
  ], 'the pair writers are exactly the three derive steps');
});

test('every job that invokes gh release verify declares attestations: read', () => {
  // Vacuous today: no step in this repository runs `gh release verify`. The pin is generic
  // so the first step that does must declare the attestation read scope.
  for (const file of files) {
    for (const candidate of parsed(file).jobs) {
      if (!stringsIn(candidate).some((value) => value.includes('gh release verify'))) continue;
      assert.equal(candidate.permissions.attestations, 'read',
        `${file}:${candidate.id} runs gh release verify and must declare permissions.attestations: read`);
    }
  }
});

test('every operation gate uses the preflight-validated operation output', () => {
  const preflight = jobOf(workflow, 'preflight');
  // The preflight publishes the operation it validated, and the output is wired to it.
  assert.equal(preflight.outputs.operation, '${{ steps.operation-scope.outputs.operation }}',
    'preflight must expose the validated operation as the operation output');
  const validation = stepNamed(preflight, 'Validate the dispatch operation, trigger and input scope');
  assert.equal(validation.id, 'operation-scope');
  assert.ok(validation.run.includes('echo "operation=$OPERATION" >> "$GITHUB_OUTPUT"'),
    'the operation validation step must publish the validated operation');

  for (const operation of ['full', 'smoke']) {
    const candidate = jobOf(workflow, operation);
    assert.ok(needsOf(candidate).includes('preflight'), `${operation} must need preflight`);
    assert.equal(candidate.if,
      `github.ref == 'refs/heads/main' && needs.preflight.outputs.operation == '${operation}'`,
      `${operation} must gate on the validated preflight output`);
    assert.doesNotMatch(candidate.if, /inputs\.operation/,
      `${operation} must not gate its job on the raw dispatch input`);
  }

  // #217: the reconcile job serves its own operation and runs before every gate suite, so its
  // gate names all three operations and still reads only the validated output.
  const reconcile = jobOf(workflow, 'reconcile');
  assert.deepEqual(needsOf(reconcile), ['preflight'], 'reconcile must need preflight');
  for (const operation of ['reconcile', 'full', 'smoke']) {
    assert.ok(reconcile.if.includes(`needs.preflight.outputs.operation == '${operation}'`),
      `reconcile must gate on the validated ${operation} operation`);
  }
  assert.doesNotMatch(reconcile.if, /inputs\.operation/, 'reconcile must not gate its job on the raw dispatch input');

  // #358: there is no `record` job. The gate's verdict is the run's own conclusion, so no job
  // may exist to validate or attach a ledger, and no job may gate on one.
  assert.equal(workflow.jobs.some((candidate) => candidate.id === 'record'), false,
    'the workflow must declare no record job: the qualification ledger is removed');
});
