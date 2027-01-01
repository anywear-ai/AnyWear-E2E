import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as account from '../tests/support/account.ts';
import * as betaAddress from '../tests/support/beta-address.ts';
import * as testControl from '../tests/support/test-control.ts';
import {
  SCOPED_WORKER_EMAIL_PATTERN,
  STABLE_WORKER_EMAIL_PATTERN,
  WORKER_POOL_ADDRESSES,
  WORKER_POOL_SIZE,
  isBetaWorkerEmailForScope,
  isCapturedBetaWorkerEmail,
  scopedWorkerEmailPattern,
  workerPoolAddress,
} from '../tests/support/beta-address.ts';
import { leaseableWorkerAddresses, workerSlotOffset } from '../scripts/worker-slots.mjs';
import { jobOf, readWorkflow, stepNamed } from '../tests/support/workflow-structure.mjs';

const environment = ['E2E_STAGE', 'E2E_WORKERS', 'E2E_WORKER_SLOT_OFFSET', 'E2E_ACCOUNT_RUN_SCOPE'];
const originalEnvironment = new Map(environment.map((name) => [name, process.env[name]]));

const runScope = '123456789-1-0123456789abcdef';
const stable = (slot) => `e2e-beta-worker-${slot}-chromium@anywear.local`;
const scoped = (slot, suffix) => `e2e-beta-${runScope}-${slot}-${suffix}@anywear.local`;

function restoreEnvironment() {
  for (const name of environment) {
    const originalValue = originalEnvironment.get(name);
    if (originalValue === undefined) delete process.env[name];
    else process.env[name] = originalValue;
  }
}

function configureBetaAttempt(workers = '2') {
  process.env.E2E_STAGE = 'beta';
  process.env.E2E_WORKERS = workers;
  delete process.env.E2E_WORKER_SLOT_OFFSET;
}

test('the pool is exactly the eight stable allowlist rows the Service retires', () => {
  assert.equal(WORKER_POOL_SIZE, 8);
  assert.deepEqual(WORKER_POOL_ADDRESSES, Array.from({ length: 8 }, (_, slot) => stable(slot)));
  for (let slot = 0; slot < 8; slot += 1) {
    assert.equal(workerPoolAddress(slot), stable(slot));
    assert.equal(STABLE_WORKER_EMAIL_PATTERN.test(stable(slot)), true);
  }
  // No ninth row, no foreign browser, no similar-looking address family.
  for (const address of [
    stable(8),
    'e2e-beta-worker-2-firefox@anywear.local',
    'e2e-test-worker-2-chromium@anywear.local',
    'e2e-beta-worker-2-chromium@example.com',
    'e2e-beta-worker-02-chromium@anywear.local',
  ]) assert.equal(isCapturedBetaWorkerEmail(address), false, address);
  for (const slot of [-1, 8, 1.5, '0']) assert.throws(() => workerPoolAddress(slot), /pool slot|integer/, String(slot));
});

test('a slot is the parallel index offset inside the pool, and nothing wraps past slot seven', () => {
  configureBetaAttempt();
  assert.equal(account.createWorkerAccount({ parallelIndex: 0 }, 'chromium').email, stable(0));
  assert.equal(account.createWorkerAccount({ parallelIndex: 1 }, 'chromium').email, stable(1));
  process.env.E2E_WORKER_SLOT_OFFSET = '2';
  assert.equal(account.createWorkerAccount({ parallelIndex: 0 }, 'chromium').email, stable(2));
  assert.equal(account.createWorkerAccount({ parallelIndex: 1 }, 'chromium').email, stable(3));
  process.env.E2E_WORKER_SLOT_OFFSET = '6';
  assert.equal(account.createWorkerAccount({ parallelIndex: 1 }, 'chromium').email, stable(7));
  // An offset that would leave the pool refuses before any address is built.
  for (const workers of ['2', '3']) {
    process.env.E2E_WORKER_SLOT_OFFSET = '7';
    process.env.E2E_WORKERS = workers;
    assert.throws(() => account.createWorkerAccount({ parallelIndex: 0 }, 'chromium'), /SLOT_OFFSET|slot/i);
  }
  restoreEnvironment();
});

test('an invalid offset or parallel index fails clearly instead of wrapping into an unlisted address', () => {
  configureBetaAttempt();
  for (const raw of ['', '-1', '7', '8', '1.5', '02', '1e0', ' 0', 'invalid']) {
    process.env.E2E_WORKER_SLOT_OFFSET = raw;
    assert.throws(() => account.createWorkerAccount({ parallelIndex: 0 }, 'chromium'), /SLOT_OFFSET/, JSON.stringify(raw));
  }
  process.env.E2E_WORKERS = '2';
  for (const parallelIndex of [-1, 0.5, 2, '0']) {
    assert.throws(() => account.createWorkerAccount({ parallelIndex }, 'chromium'), /parallelIndex/, String(parallelIndex));
  }
  // Every pool row is chromium; another project has no listed address to borrow.
  for (const browserName of ['firefox', 'webkit', '', undefined]) {
    assert.throws(() => account.createWorkerAccount({ parallelIndex: 0 }, browserName), /chromium-only/, String(browserName));
  }
  restoreEnvironment();
});

test('the leaseable addresses are exactly the slots this run can occupy', () => {
  assert.deepEqual(leaseableWorkerAddresses({}, 2), [stable(0), stable(1)]);
  assert.deepEqual(leaseableWorkerAddresses({ E2E_WORKER_SLOT_OFFSET: '2' }, 2), [stable(2), stable(3)]);
  assert.deepEqual(leaseableWorkerAddresses({ E2E_WORKER_SLOT_OFFSET: '7' }, 1), [stable(7)]);
  for (const [raw, workers] of [['7', 2], ['8', 1], ['1.5', 1], ['02', 1]]) {
    assert.throws(() => leaseableWorkerAddresses({ E2E_WORKER_SLOT_OFFSET: raw }, workers), /SLOT_OFFSET|slot/i);
  }
  for (const workers of [0, 9, 1.5]) assert.throws(() => leaseableWorkerAddresses({}, workers), /SLOT_OFFSET|slot/i);
});

test('every attempt leases a stable pool address, and the generation distinguishes attempts', () => {
  configureBetaAttempt();
  const first = account.createWorkerAccount({ parallelIndex: 0 }, 'chromium');
  const retry = account.createWorkerAccount({ parallelIndex: 0 }, 'chromium');
  // The address no longer randomizes per attempt: the pool row is what Beta lists.
  assert.equal(first.email, retry.email);
  assert.equal(first.email, stable(0));
  assert.notEqual(first.leaseGeneration, retry.leaseGeneration);
  // The address does not depend on the stage name or a browser suffix.
  process.env.E2E_STAGE = 'prod';
  assert.equal(account.createWorkerAccount({ parallelIndex: 0 }, 'chromium').email, stable(0));
  restoreEnvironment();
});

test('the historical scoped family stays deletable and scope-bound for old manifests', () => {
  // The Service's cleanup parser still accepts the run-scoped family #129 introduced, and
  // a historical cleanup still has to delete identities a pre-#213 manifest names. No attempt
  // address is built from it any more, so it is accepted only as a captured artifact.
  assert.match(scoped(0, 'a1b2c3d4'), SCOPED_WORKER_EMAIL_PATTERN);
  assert.equal(isBetaWorkerEmailForScope(scoped(0, 'a1b2c3d4'), runScope), true);
  assert.equal(isBetaWorkerEmailForScope(scoped(0, 'a1b2c3d4'), '123456790-1-0123456789abcdef'), false);
  assert.equal(isBetaWorkerEmailForScope(scoped(0, 'a1b2c3d4').toUpperCase(), runScope), false);
  assert.equal(isBetaWorkerEmailForScope(`e2e-beta-${runScope}-0-a1b2c3d4e@anywear.local`, runScope), false);
  assert.equal(isBetaWorkerEmailForScope(`e2e-beta-${runScope}-8-a1b2c3d4@anywear.local`, runScope), false);
  assert.match(scoped(0, 'a1b2c3d4'), scopedWorkerEmailPattern(runScope));
  // The stable row is scope-free and always admitted for cleanup.
  assert.equal(isBetaWorkerEmailForScope(stable(0), runScope), true);
  assert.equal(isBetaWorkerEmailForScope(stable(0), 'a-foreign-scope'), true);
});

test('the pool replaced the synthetic address minting entirely', () => {
  assert.deepEqual(Object.keys(account).filter((name) => /createTestAccount|registerAndLogin|deleteTestAccount/.test(name)), []);
  assert.deepEqual(Object.keys(betaAddress).filter((name) => /betaWorkerAddress|MAX_ADDRESS_LOCAL_PART_LENGTH/.test(name)), []);
  configureBetaAttempt();
  const accountAddress = account.createWorkerAccount({ parallelIndex: 0 }, 'chromium').email;
  assert.equal(scopedWorkerEmailPattern(runScope).test(accountAddress), false);
  assert.equal(SCOPED_WORKER_EMAIL_PATTERN.test(accountAddress), false);
  restoreEnvironment();
});

test('the attempt reserves its lease before provisioning and the bootstrap marker is gone', async () => {
  // #369: the order is driven through the helper the fixture calls, not measured off two file
  // offsets. Two recorders stand in for the legs, and the order they were called in is the
  // assertion, so a helper that swapped them fails here whatever its text looks like.
  const recorded = [];
  const leased = { email: stable(0), password: 'fixture-password', leaseGeneration: 'fixture-generation' };
  await account.leaseAndProvisionWorker(leased, {
    reserveTestAccount: async () => { recorded.push('reserve'); },
    provisionConfirmedTestAccount: async () => { recorded.push('provision'); },
  });
  assert.deepEqual(recorded, ['reserve', 'provision'],
    'the lease must be taken before any Cognito identity is created');
  const source = await readFile(new URL('../tests/support/account.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /custom:e2e_bootstrap/, 'the retired bootstrap marker must not be written');
  assert.match(source, /Name: 'email_verified', Value: 'true'/, 'a created identity is still verified');
  assert.match(source, /new AdminCreateUserCommand\(/);
  assert.match(source, /new AdminConfirmSignUpCommand\(/);
  assert.doesNotMatch(source, /registerAndLogin|deleteTestAccount|createTestAccount/);
});

test('the confirmed account row is provisioned out of band before the lease is marked in use', async () => {
  // Issue #230: an identity created with `AdminCreateUser` never fires the
  // PostConfirmation trigger, so the harness invokes the one provision-only
  // Beta test-support function for its exact subject/email, before sign-in.
  // #566: the HTTP entry point and the machine-authenticated call are retired.
  const source = await readFile(new URL('../tests/support/account.ts', import.meta.url), 'utf8');
  assert.match(source, /invokeProvision\(\{ subject, email: account\.email \}\)/, 'the row is created by the provision-only function');
  assert.doesNotMatch(source, /identity-operations|machineAuthHeaders|CLEANUP_MACHINE_AUTH_SECRET/,
    'the retired HTTP provisioning surface and machine secret are gone');
  // #369: the order is behaviour. The three legs are injected and recorded, so the assertion reads
  // the order the function actually calls them in rather than three offsets into its text.
  const recorded = [];
  const confirmed = { email: stable(0), password: 'fixture-password', leaseGeneration: 'fixture-generation' };
  await account.provisionConfirmedTestAccount(confirmed, {
    confirm: async (candidate) => { recorded.push('confirm'); candidate.subject = 'fixture-subject'; },
    provision: async () => { recorded.push('provision'); },
    markInUse: async () => { recorded.push('markInUse'); },
  });
  assert.deepEqual(recorded, ['confirm', 'provision', 'markInUse'],
    'the row must exist before the lease is marked in use');
});

const TEST_CONTROL_VERSION = (version) => `arn:aws:lambda:ap-east-1:650880818323:function:beta-anywear-e2e-test-control:${version}`;
const PROVISION_SUBJECT = '10000000-0000-4000-8000-000000000001';
const PROVISION_EMAIL = 'e2e-beta-worker-0-chromium@anywear.local';
const provisionEnvironment = (version = 2) => ({ E2E_TEST_CONTROL_VERSION_ARN: TEST_CONTROL_VERSION(version) });
const provisionJson = (value) => Buffer.from(JSON.stringify(value), 'utf8');

function fakeInvoker(...results) {
  const queue = [...results];
  return {
    calls: [],
    async invoke(input) {
      this.calls.push(input);
      const next = queue.length > 1 ? queue.shift() : queue[0];
      if (next instanceof Error) throw next;
      return next;
    },
    destroyed: 0,
    destroy() { this.destroyed += 1; },
  };
}

test('the provision adapter invokes only the pinned version ARN with the strict provision event', async () => {
  for (const outcome of ['provisioned', 'already_provisioned']) {
    const invoker = fakeInvoker({ StatusCode: 200, Payload: provisionJson({ outcome, subject: PROVISION_SUBJECT }) });
    const result = await testControl.invokeProvision(
      { subject: PROVISION_SUBJECT, email: PROVISION_EMAIL },
      { environment: provisionEnvironment(), invoker },
    );
    assert.deepEqual(result, { outcome, subject: PROVISION_SUBJECT });
    assert.equal(invoker.calls.length, 1);
    const call = invoker.calls[0];
    assert.equal(call.FunctionName, TEST_CONTROL_VERSION(2));
    assert.equal(call.InvocationType, 'RequestResponse');
    const event = JSON.parse(Buffer.from(call.Payload).toString('utf8'));
    assert.deepEqual(event, { action: 'provision', subject: PROVISION_SUBJECT, email: PROVISION_EMAIL });
    assert.deepEqual(Object.keys(event).sort(), ['action', 'email', 'subject']);
    assert.equal(invoker.destroyed, 0, 'an injected invoker stays owned by its caller');
  }
  // No acknowledgement action or other operation exists on the adapter surface.
  assert.deepEqual(Object.keys(testControl).filter((name) => /register|bind|acknowledge|readState/i.test(name)), []);
  const source = await readFile(new URL('../tests/support/test-control.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /cleanup-operations|identity-operations|operation:register|operation:acknowledge|machineAuthHeaders/);
});

test('typed conflict and validation failures are terminal and keep only the stable code', async () => {
  for (const [outcome, code] of [['conflict', 'ROW_OWNERSHIP_CONFLICT'], ['validation_failed', 'SYNTHETIC_ADDRESS_REQUIRED']]) {
    const invoker = fakeInvoker({ StatusCode: 200, Payload: provisionJson({ outcome, code }) });
    const error = await testControl.invokeProvision(
      { subject: PROVISION_SUBJECT, email: PROVISION_EMAIL },
      { environment: provisionEnvironment(), invoker },
    ).then(() => assert.fail('a typed failure must not succeed'), (thrown) => thrown);
    assert.ok(error instanceof testControl.ProvisioningError);
    assert.equal(error.reason, outcome);
    assert.equal(error.outcome, outcome);
    assert.equal(error.code, code);
    assert.match(error.message, new RegExp(code));
    assert.equal(invoker.calls.length, 1, 'a typed failure is not retried');
  }
});

test('malformed, extra-field and unknown-outcome payloads are all refused', async () => {
  const malformedPayloads = [
    undefined,
    '',
    'not json',
    '{}',
    JSON.stringify({ outcome: 'provisioned' }),
    JSON.stringify({ outcome: 'provisioned', subject: PROVISION_SUBJECT, row_id: 'row-1' }),
    JSON.stringify({ outcome: 'provisioned', subject: PROVISION_SUBJECT, code: 'ROW_CONFLICT' }),
    JSON.stringify({ outcome: 'already_provisioned', subject: PROVISION_SUBJECT, extra: true }),
    JSON.stringify({ outcome: 'provisioned', subject: null }),
    JSON.stringify({ outcome: 'weird', subject: PROVISION_SUBJECT }),
    JSON.stringify({ outcome: 'conflict', code: 'lower_case' }),
    JSON.stringify({ outcome: 'conflict', code: 'NOT A TOKEN' }),
    JSON.stringify({ outcome: 'validation_failed', code: 'BAD', extra: 1 }),
    JSON.stringify({ outcome: 'conflict', subject: PROVISION_SUBJECT }),
    JSON.stringify({ outcome: 'provisioned', subject: PROVISION_SUBJECT, code: 'X' }),
  ];
  for (const payload of malformedPayloads) {
    const invoker = fakeInvoker({ StatusCode: 200, Payload: payload });
    const error = await testControl.invokeProvision(
      { subject: PROVISION_SUBJECT, email: PROVISION_EMAIL },
      { environment: provisionEnvironment(), invoker },
    ).then(() => assert.fail(`payload ${String(payload)} must be refused`), (thrown) => thrown);
    assert.ok(error instanceof testControl.ProvisioningError, String(payload));
    assert.equal(error.reason, 'invalid_response', String(payload));
    assert.equal(invoker.calls.length, 1, 'a malformed payload is not retried');
  }
});

test('a success naming another subject is refused', async () => {
  const invoker = fakeInvoker({ StatusCode: 200, Payload: provisionJson({
    outcome: 'provisioned', subject: '20000000-0000-4000-8000-000000000002',
  }) });
  const error = await testControl.invokeProvision(
    { subject: PROVISION_SUBJECT, email: PROVISION_EMAIL },
    { environment: provisionEnvironment(), invoker },
  ).then(() => assert.fail('a subject mismatch must be refused'), (thrown) => thrown);
  assert.equal(error.reason, 'subject_mismatch');
  assert.equal(invoker.calls.length, 1);
});

test('a non-empty FunctionError is failure even when the transport reports 200', async () => {
  for (const FunctionError of ['Handled', 'Unhandled', ' ']) {
    const invoker = fakeInvoker({
      StatusCode: 200,
      FunctionError,
      Payload: provisionJson({ outcome: 'provisioned', subject: PROVISION_SUBJECT }),
    });
    const error = await testControl.invokeProvision(
      { subject: PROVISION_SUBJECT, email: PROVISION_EMAIL },
      { environment: provisionEnvironment(), invoker },
    ).then(() => assert.fail('a function error must not succeed'), (thrown) => thrown);
    assert.equal(error.reason, 'function_error', JSON.stringify(FunctionError));
    assert.equal(invoker.calls.length, 1);
  }
});

test('a transport status other than 200 is failure and retry is bounded', async () => {
  for (const StatusCode of [201, 202, 204, 400, 403, 404]) {
    const invoker = fakeInvoker({ StatusCode, Payload: provisionJson({ outcome: 'provisioned', subject: PROVISION_SUBJECT }) });
    const error = await testControl.invokeProvision(
      { subject: PROVISION_SUBJECT, email: PROVISION_EMAIL },
      { environment: provisionEnvironment(), invoker },
    ).then(() => assert.fail('a non-200 status must not succeed'), (thrown) => thrown);
    assert.equal(error.reason, 'non_200', String(StatusCode));
    assert.equal(error.status, StatusCode);
    assert.equal(invoker.calls.length, 1);
  }
  // A retryable 5xx is retried to the bound and then still fails.
  const retrying = fakeInvoker({ StatusCode: 503, Payload: undefined });
  const failed = await testControl.invokeProvision(
    { subject: PROVISION_SUBJECT, email: PROVISION_EMAIL },
    { environment: provisionEnvironment(), invoker: retrying, maxAttempts: 2, sleep: async () => {} },
  ).then(() => assert.fail('a persistent 5xx must fail'), (thrown) => thrown);
  assert.equal(failed.reason, 'non_200');
  assert.equal(retrying.calls.length, 2);
  // A throttled call that succeeds within the budget is the ordinary idempotent retry.
  const recovered = fakeInvoker(
    { StatusCode: 429 },
    { StatusCode: 200, Payload: provisionJson({ outcome: 'already_provisioned', subject: PROVISION_SUBJECT }) },
  );
  assert.deepEqual(await testControl.invokeProvision(
    { subject: PROVISION_SUBJECT, email: PROVISION_EMAIL },
    { environment: provisionEnvironment(), invoker: recovered, maxAttempts: 2, sleep: async () => {} },
  ), { outcome: 'already_provisioned', subject: PROVISION_SUBJECT });
  assert.equal(recovered.calls.length, 2);
});

test('a transport throw retries within the bound and never leaks the raw error', async () => {
  const invoker = fakeInvoker(
    new Error('socket hang up: SECRET-CANARY'),
    { StatusCode: 200, Payload: provisionJson({ outcome: 'provisioned', subject: PROVISION_SUBJECT }) },
  );
  assert.deepEqual(await testControl.invokeProvision(
    { subject: PROVISION_SUBJECT, email: PROVISION_EMAIL },
    { environment: provisionEnvironment(), invoker, maxAttempts: 2, sleep: async () => {} },
  ), { outcome: 'provisioned', subject: PROVISION_SUBJECT });
  assert.equal(invoker.calls.length, 2);

  const exhausted = fakeInvoker(new Error('socket hang up: SECRET-CANARY'));
  const error = await testControl.invokeProvision(
    { subject: PROVISION_SUBJECT, email: PROVISION_EMAIL },
    { environment: provisionEnvironment(), invoker: exhausted, maxAttempts: 2, sleep: async () => {} },
  ).then(() => assert.fail('a persistent transport failure must fail'), (thrown) => thrown);
  assert.equal(error.reason, 'transport_error');
  assert.doesNotMatch(error.message, /SECRET-CANARY/);
  assert.equal(exhausted.calls.length, 2);
});

test('the adapter refuses a missing, malformed or $LATEST version before any invocation', async () => {
  for (const [value, reason] of [
    [undefined, 'test_control_version_unset'],
    ['', 'test_control_version_unset'],
    ['arn:aws:lambda:ap-east-1:650880818323:function:beta-anywear-e2e-test-control:0', 'test_control_version_malformed'],
    ['arn:aws:lambda:ap-east-1:650880818323:function:beta-anywear-e2e-test-control', 'test_control_version_malformed'],
    ['arn:aws:lambda:ap-east-1:650880818323:function:beta-anywear-e2e-test-control:$LATEST', 'test_control_version_latest'],
  ]) {
    const invoker = fakeInvoker({ StatusCode: 200, Payload: provisionJson({ outcome: 'provisioned', subject: PROVISION_SUBJECT }) });
    const environment = value === undefined ? {} : { E2E_TEST_CONTROL_VERSION_ARN: value };
    const error = await testControl.invokeProvision(
      { subject: PROVISION_SUBJECT, email: PROVISION_EMAIL },
      { environment, invoker },
    ).then(() => assert.fail('an unusable version must be refused'), (thrown) => thrown);
    assert.equal(error.reason, reason, String(value));
    assert.equal(invoker.calls.length, 0, 'nothing is invoked without a usable pinned version');
  }
});

test('workerSlotOffset is the single offset validation', () => {
  assert.equal(workerSlotOffset({}, 2), 0);
  assert.equal(workerSlotOffset({ E2E_WORKER_SLOT_OFFSET: '6' }, 2), 6);
  for (const [raw, workers] of [['', 1], ['-1', 1], ['7', 2], ['8', 1], ['1e0', 1]]) {
    assert.throws(() => workerSlotOffset({ E2E_WORKER_SLOT_OFFSET: raw }, workers), /SLOT_OFFSET/);
  }
});

test('the test jobs resolve, pin and gate the Platform test-control version, and the machine secret is gone', async () => {
  const workflow = readWorkflow('beta-e2e.yml');
  for (const name of ['full', 'smoke']) {
    const job = jobOf(workflow, name);
    const identity = stepNamed(job, 'Load Beta test identity configuration');
    assert.match(identity.run, /test_control_version_arn=\$\(node scripts\/test-control-capability\.mjs resolve\)/,
      `${name} must resolve the Platform output with a command substitution that carries the refusal`);
    assert.match(identity.run, /echo "E2E_TEST_CONTROL_VERSION_ARN=\$test_control_version_arn"/,
      `${name} must pass the resolved value to the suite`);
    const runs = job.steps.map((step) => step.run ?? '');
    assert.equal(runs.filter((run) => run.includes('test-control-capability.mjs resolve')).length, 1,
      `${name} must resolve the test-control version exactly once in its job`);
    assert.equal(runs.filter((run) => run.includes('E2E_TEST_CONTROL_VERSION_ARN=')).length, 1,
      `${name} must write the pin exactly once`);
  }
  // The gate re-reads the Platform publication and refuses drift in the suite step, beside
  // the cleanup-capability gate; reconcile does not provision accounts and reads no such pin.
  for (const [name, suiteStep] of [
    ['full', 'Run the release-gating business regression suite'],
    ['smoke', 'Run deployed Beta smoke tests'],
  ]) {
    const gated = jobOf(workflow, name).steps
      .filter((step) => /\btest-control-capability\.mjs gate\b/.test(step.run ?? ''))
      .map((step) => step.name);
    assert.deepEqual(gated, [suiteStep], `${name}: the test-control gate belongs to the suite step only`);
  }
  assert.doesNotMatch(JSON.stringify(jobOf(workflow, 'reconcile')), /test-control-capability|E2E_TEST_CONTROL_VERSION_ARN/,
    'reconcile provisions no account and reads no provision version');
  const source = await readFile(new URL('../.github/workflows/beta-e2e.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /CLEANUP_MACHINE_AUTH_SECRET|E2E_MACHINE_CALLER_ID|identity-operations|cleanup-operations/,
    'the retired machine secret and HTTP test-control surface are gone from the entry');
});
