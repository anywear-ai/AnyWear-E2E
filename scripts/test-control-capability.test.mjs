import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  PLATFORM_STACK_NAME,
  TEST_CONTROL_OUTPUT_KEY,
  TEST_CONTROL_REFUSAL_REASONS,
  TEST_CONTROL_VERSION_ENV,
  TestControlCapabilityRefusal,
  appendResolutionSummary,
  assertTestControlVersion,
  gateVersionArn,
  readVersionPublication,
  resolveVersionArn,
  runCapabilityCli,
  selectTestControlVersionPublication,
} from './test-control-capability.mjs';
import { TEST_CONTROL_VERSION_ARN } from '../tests/support/test-control.ts';

// #566: the resolver's unit surface. Every fixture constructs a version ARN as a test
// input; no shipped source, workflow or document carries one.
const ACCOUNT = '650880818323';
const versionArn = (version) => `arn:aws:lambda:ap-east-1:${ACCOUNT}:function:beta-anywear-e2e-test-control:${version}`;
const stack = ({ name = PLATFORM_STACK_NAME, status = 'UPDATE_COMPLETE', outputs } = {}) => ({
  StackName: name,
  StackId: `arn:aws:cloudformation:ap-east-1:${ACCOUNT}:stack/${name}/8f1e0c60`,
  StackStatus: status,
  Outputs: outputs ?? [{ OutputKey: TEST_CONTROL_OUTPUT_KEY, OutputValue: versionArn(2) }],
});
const describeStacks = (...rows) => ({ Stacks: rows });
const capabilityIo = (value) => ({
  calls: [],
  async aws(args) {
    this.calls.push(args);
    return typeof value === 'function' ? value(args) : value;
  },
});

async function assertRefusal(promise, { reason, values = [], includes = [] }) {
  const refusal = await promise.then(
    () => assert.fail(`a refusal was expected (${reason})`),
    (error) => error,
  );
  assert.ok(refusal instanceof TestControlCapabilityRefusal, `expected a typed refusal, received ${refusal?.name}`);
  assert.ok(TEST_CONTROL_REFUSAL_REASONS.includes(refusal.reason), `refusal reason ${refusal.reason} is outside the closed vocabulary`);
  assert.equal(refusal.reason, reason);
  assert.ok(refusal.message.includes(`(${reason})`), 'the refusal names its reason');
  assert.ok(refusal.message.includes(`stack=${PLATFORM_STACK_NAME}`), 'the refusal names the stack');
  assert.ok(refusal.message.includes(`grammar=${TEST_CONTROL_VERSION_ARN.source}`), 'the refusal names the grammar it applied');
  for (const value of values) assert.ok(refusal.message.includes(JSON.stringify(value)), `the refusal names the value ${value}`);
  for (const text of includes) assert.ok(refusal.message.includes(text), `the refusal names ${text}`);
  return refusal;
}

test('the version ARN is read from the fixed Platform stack output key only', () => {
  assert.deepEqual(selectTestControlVersionPublication([stack()]), {
    versionArn: versionArn(2),
    stackName: PLATFORM_STACK_NAME,
    outputKey: TEST_CONTROL_OUTPUT_KEY,
  });
  // A version-shaped value under another output key is not the published interface.
  assert.throws(() => selectTestControlVersionPublication([stack({ outputs: [
    { OutputKey: 'SomethingElse', OutputValue: versionArn(2) },
  ] })]), (error) => error instanceof TestControlCapabilityRefusal && error.reason === 'absent');
  // No version-ARN literal is carried by this test's shipped reader.
  assert.equal(TEST_CONTROL_VERSION_ARN.test(versionArn(1)), true);
  assert.equal(TEST_CONTROL_VERSION_ARN.test(versionArn(0)), false);
});

test('every pin refusal is fail-closed: unset, malformed, latest and drift', async () => {
  for (const value of [undefined, '']) {
    await assertRefusal(gateVersionArn(value, capabilityIo(describeStacks(stack()))), {
      reason: 'unset', includes: ['value=<absent>'],
    });
  }
  for (const malformedValue of [
    `arn:aws:lambda:ap-east-1:${ACCOUNT}:function:beta-anywear-e2e-test-control:0`,
    `arn:aws:lambda:ap-east-1:${ACCOUNT}:function:beta-anywear-e2e-test-control:07`,
    `arn:aws:lambda:ap-east-1:${ACCOUNT}:function:beta-anywear-e2e-test-control:live`,
    `arn:aws:lambda:ap-east-1:${ACCOUNT}:function:beta-anywear-e2e-test-control`,
    `arn:aws:lambda:us-east-1:${ACCOUNT}:function:beta-anywear-e2e-test-control:2`,
    `arn:aws:lambda:ap-east-1:123456789012:function:beta-anywear-e2e-test-control:2`,
    `arn:aws:lambda:ap-east-1:${ACCOUNT}:function:other-function:2`,
    `arn:aws:lambda:ap-east-1:${ACCOUNT}:function:beta-anywear-e2e-test-control:$LATEST`,
  ]) {
    const reason = malformedValue.endsWith('$LATEST') ? 'latest' : 'malformed';
    await assertRefusal(gateVersionArn(malformedValue, capabilityIo(describeStacks(stack()))), {
      reason, values: [malformedValue],
    });
  }
  // `$LATEST` is its own refusal even when a caller passes it as a published value.
  await assertRefusal(readVersionPublication(capabilityIo(describeStacks(stack({ outputs: [
    { OutputKey: TEST_CONTROL_OUTPUT_KEY, OutputValue: `arn:aws:lambda:ap-east-1:${ACCOUNT}:function:beta-anywear-e2e-test-control:$LATEST` },
  ] })))), {
    reason: 'latest', values: [`arn:aws:lambda:ap-east-1:${ACCOUNT}:function:beta-anywear-e2e-test-control:$LATEST`],
  });
  // drift: both the pinned and the currently published value are named.
  await assertRefusal(gateVersionArn(versionArn(7), capabilityIo(describeStacks(stack()))), {
    reason: 'drift', values: [versionArn(7), versionArn(2)],
  });
  // The pin is validated before any AWS read.
  const io = capabilityIo(describeStacks(stack()));
  await assertRefusal(gateVersionArn('', io), { reason: 'unset' });
  assert.deepEqual(io.calls, []);
});

test('publication refusals cover absent, in-flight, ambiguous and malformed', async () => {
  await assertRefusal(readVersionPublication(capabilityIo(describeStacks())), {
    reason: 'absent', includes: ['value=<absent>'],
  });
  await assertRefusal(readVersionPublication(capabilityIo(describeStacks(stack({ name: 'AnyWearRuntimeStack-beta' })))), {
    reason: 'absent', includes: ['observed stacks: AnyWearRuntimeStack-beta'],
  });
  await assertRefusal(readVersionPublication(capabilityIo(describeStacks(stack({ outputs: [
    { OutputKey: 'StateMachineArn', OutputValue: 'not-a-version-arn' },
  ] })))), {
    reason: 'absent', includes: ['value=<absent>', `observed output keys: StateMachineArn`],
  });
  for (const status of ['UPDATE_IN_PROGRESS', 'CREATE_IN_PROGRESS', 'UPDATE_ROLLBACK_COMPLETE', 'DELETE_COMPLETE']) {
    await assertRefusal(readVersionPublication(capabilityIo(describeStacks(stack({ status })))), {
      reason: 'in-flight', includes: [status, 'value=<absent>'],
    });
  }
  await assertRefusal(readVersionPublication(capabilityIo(describeStacks(stack({ outputs: [
    { OutputKey: TEST_CONTROL_OUTPUT_KEY, OutputValue: versionArn(2) },
    { OutputKey: TEST_CONTROL_OUTPUT_KEY, OutputValue: versionArn(3) },
  ] })))), { reason: 'ambiguous', values: [versionArn(2), versionArn(3)] });
  await assertRefusal(readVersionPublication(capabilityIo(describeStacks(stack(), stack()))), { reason: 'ambiguous' });
  await assertRefusal(readVersionPublication(capabilityIo(describeStacks(stack({ outputs: [
    { OutputKey: TEST_CONTROL_OUTPUT_KEY, OutputValue: versionArn(0) },
  ] })))), { reason: 'malformed', values: [versionArn(0)] });
});

test('the CLI resolve prints only the ARN and gate names the drift on stderr', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'anywear-test-control-capability-'));
  const summaryPath = join(directory, 'step-summary.md');
  try {
    const stdout = [];
    const stderr = [];
    const exit = await runCapabilityCli(['resolve'], {
      environment: { GITHUB_STEP_SUMMARY: summaryPath },
      io: capabilityIo(describeStacks(stack())),
      write: (text) => stdout.push(text),
      writeError: (text) => stderr.push(text),
    });
    assert.equal(exit, 0);
    assert.deepEqual(stderr, []);
    assert.deepEqual(stdout, [`${versionArn(2)}\n`]);
    const summary = await readFile(summaryPath, 'utf8');
    assert.ok(summary.includes(versionArn(2)));
    assert.ok(summary.includes(PLATFORM_STACK_NAME));
    assert.ok(summary.includes(TEST_CONTROL_OUTPUT_KEY));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  assert.equal(appendResolutionSummary({
    versionArn: versionArn(2), stackName: PLATFORM_STACK_NAME, outputKey: TEST_CONTROL_OUTPUT_KEY,
  }, {}), false);

  const driftStdout = [];
  const driftStderr = [];
  const refused = await runCapabilityCli(['gate'], {
    environment: { [TEST_CONTROL_VERSION_ENV]: versionArn(7) },
    io: capabilityIo(describeStacks(stack())),
    write: (text) => driftStdout.push(text),
    writeError: (text) => driftStderr.push(text),
  });
  assert.equal(refused, 1);
  assert.deepEqual(driftStdout, []);
  assert.ok(driftStderr.join('').includes(versionArn(7)));
  assert.ok(driftStderr.join('').includes(versionArn(2)));
  assert.ok(driftStderr.join('').includes('(drift)'));

  const acceptedStdout = [];
  assert.equal(await runCapabilityCli(['gate'], {
    environment: { [TEST_CONTROL_VERSION_ENV]: versionArn(2) },
    io: capabilityIo(describeStacks(stack())),
    write: (text) => acceptedStdout.push(text),
    writeError: () => {},
  }), 0);
  assert.ok(acceptedStdout.join('').includes(versionArn(2)));

  // resolve and gate read the Platform stack by its exact name.
  const io = capabilityIo(describeStacks(stack()));
  assert.equal(await resolveVersionArn(io), versionArn(2));
  assert.deepEqual(io.calls[0], ['cloudformation', 'describe-stacks', '--stack-name', PLATFORM_STACK_NAME]);
});

test('the pinned grammar rejects $LATEST and never falls back', () => {
  assert.equal(assertTestControlVersion(versionArn(3)), versionArn(3));
  for (const [value, reason] of [
    [undefined, 'unset'],
    ['', 'unset'],
    [`arn:aws:lambda:ap-east-1:${ACCOUNT}:function:beta-anywear-e2e-test-control:$LATEST`, 'latest'],
    [versionArn(0), 'malformed'],
  ]) {
    assert.throws(() => assertTestControlVersion(value), (error) => (
      error instanceof TestControlCapabilityRefusal && error.reason === reason
    ));
  }
});
