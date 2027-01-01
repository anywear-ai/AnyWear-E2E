import { appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { TEST_CONTROL_VERSION_ARN } from '../tests/support/test-control.ts';
import { parseStrictJson } from './evidence-contract.mjs';
import { CREDENTIAL_REGION, TERMINAL_STACK_STATUSES } from './platform-entrypoints.mjs';

// #566: the one reader of the provision-only test-control function version ARN.
//
// `AnyWear-Infra` publishes the immutable published version of
// `beta-anywear-e2e-test-control` as the `E2eTestControlVersionArn` output of
// `AnyWearPlatformStack-beta`. The protected E2E workflow reads that publication once per
// credentialed job, passes it to the test jobs as `E2E_TEST_CONTROL_VERSION_ARN`, and
// re-reads before the suite to refuse drift. The generated ARN grammar lives in
// `tests/support/test-control.ts` and is the only copy.
//
// The read rules mirror the R1 cleanup-capability reader:
//   - describe `AnyWearPlatformStack-beta` with the qualification role's DescribeStacks grant;
//   - require a terminal success stack status, because a stack mid-update cannot state what
//     version it publishes;
//   - require exactly one `E2eTestControlVersionArn` output whose value matches the reviewed
//     version-ARN grammar; absent, malformed, `$LATEST`, ambiguous or in-flight refuses.
export const TEST_CONTROL_VERSION_ENV = 'E2E_TEST_CONTROL_VERSION_ARN';
export const PLATFORM_STACK_NAME = 'AnyWearPlatformStack-beta';
export const TEST_CONTROL_OUTPUT_KEY = 'E2eTestControlVersionArn';
export const TEST_CONTROL_REFUSAL_REASONS = Object.freeze([
  'unset', 'malformed', 'latest', 'absent', 'in-flight', 'ambiguous', 'drift',
]);

const READ_TIMEOUT_MS = 60_000;
const READ_MAX_BYTES = 1024 * 1024;
const ABSENT = '<absent>';

function shownValue(value) {
  const values = Array.isArray(value) ? value : [value];
  const present = values.filter((entry) => typeof entry === 'string' && entry.length > 0);
  return present.length === 0 ? ABSENT : present.map((entry) => JSON.stringify(entry)).join(', ');
}

/** The refusal a value or a publication raises, naming the reason and the value. */
export class TestControlCapabilityRefusal extends Error {
  constructor(reason, { value, detail, cause } = {}) {
    if (!TEST_CONTROL_REFUSAL_REASONS.includes(reason)) {
      throw new Error(`Unknown test-control capability refusal reason: ${reason}`);
    }
    super(`Test-control capability version refused (${reason}): value=${shownValue(value)}; stack=${PLATFORM_STACK_NAME}; `
      + `grammar=${TEST_CONTROL_VERSION_ARN.source}${detail ? `; ${detail}` : ''}`,
    cause === undefined ? undefined : { cause });
    this.name = 'TestControlCapabilityRefusal';
    this.code = 'E2E_TEST_CONTROL_CAPABILITY_REFUSED';
    this.reason = reason;
    this.stack = PLATFORM_STACK_NAME;
    this.grammar = TEST_CONTROL_VERSION_ARN.source;
    if (value !== undefined) this.value = value;
  }
}

const MISSING_STACK = /Stack with id (\S+) does not exist/;

/** The live seam: bounded `aws cloudformation describe-stacks`, injectable for tests. */
export function liveCapabilityIo({ execute = execFileSync, environment = process.env } = {}) {
  return {
    aws(args, region = CREDENTIAL_REGION) {
      let stdout;
      try {
        stdout = execute('aws', [...args, '--region', region, '--output', 'json', '--no-cli-pager'], {
          encoding: 'utf8', timeout: READ_TIMEOUT_MS, maxBuffer: READ_MAX_BYTES,
          stdio: ['ignore', 'pipe', 'pipe'], env: environment,
        });
      } catch (error) {
        const detail = (error.stderr?.toString?.() || error.message || String(error))
          .trim().split('\n').slice(0, 4).join(' ');
        const missing = MISSING_STACK.exec(detail);
        if (missing && args[0] === 'cloudformation' && args[1] === 'describe-stacks'
          && missing[1] === PLATFORM_STACK_NAME) {
          throw new TestControlCapabilityRefusal('absent', {
            detail: `the deployment reports ${JSON.stringify(missing[1])} does not exist (${detail})`,
            cause: error,
          });
        }
        throw new Error(`AWS read failed for ${args.join(' ')}: ${detail}`, { cause: error });
      }
      return stdout.trim() ? parseStrictJson(stdout) : {};
    },
  };
}

/**
 * Validate one pinned value. The pin is checked before any AWS read, so an unusable
 * local value refuses even when the publication cannot be reached.
 */
export function assertTestControlVersion(value) {
  const pinned = typeof value === 'string' ? value : '';
  if (pinned === '') throw new TestControlCapabilityRefusal('unset', { value: pinned });
  if (/:\$LATEST$/.test(pinned)) throw new TestControlCapabilityRefusal('latest', { value: pinned });
  if (!TEST_CONTROL_VERSION_ARN.test(pinned)) throw new TestControlCapabilityRefusal('malformed', { value: pinned });
  return pinned;
}

/**
 * Select the one published version ARN from the Platform stack's outputs.
 *
 * The output key is fixed by the cross-repository interface, so this reader selects
 * that key and validates its value; an output under another key is not accepted.
 */
export function selectTestControlVersionPublication(stacks) {
  const rows = Array.isArray(stacks) ? stacks : [];
  const named = rows.filter((row) => row?.StackName === PLATFORM_STACK_NAME);
  if (named.length === 0) {
    throw new TestControlCapabilityRefusal('absent', {
      detail: rows.length === 0
        ? 'the deployment publishes no such stack'
        : `observed stacks: ${rows.map((row) => row?.StackName ?? '<unnamed>').join(', ')}`,
    });
  }
  if (named.length > 1) {
    throw new TestControlCapabilityRefusal('ambiguous', {
      value: named.map((row) => row.StackId ?? row.StackName),
      detail: `describe-stacks returned ${named.length} rows for the one publisher`,
    });
  }
  const stack = named[0];
  if (!TERMINAL_STACK_STATUSES.includes(stack.StackStatus)) {
    throw new TestControlCapabilityRefusal('in-flight', {
      detail: `stack status ${JSON.stringify(stack.StackStatus ?? null)} is not one of ${TERMINAL_STACK_STATUSES.join(', ')}`,
    });
  }
  const outputs = Array.isArray(stack.Outputs) ? stack.Outputs : [];
  const matches = outputs.filter((output) => output?.OutputKey === TEST_CONTROL_OUTPUT_KEY);
  if (matches.length > 1) {
    throw new TestControlCapabilityRefusal('ambiguous', {
      value: matches.map((output) => output.OutputValue),
      detail: `the stack published ${matches.length} outputs named ${TEST_CONTROL_OUTPUT_KEY}`,
    });
  }
  if (matches.length === 0) {
    const observed = outputs.map((output) => output?.OutputKey).filter((key) => typeof key === 'string');
    throw new TestControlCapabilityRefusal('absent', {
      detail: observed.length === 0
        ? 'the stack declares no outputs'
        : `the stack published no ${TEST_CONTROL_OUTPUT_KEY} output (observed output keys: ${observed.join(', ')})`,
    });
  }
  const versionArn = matches[0].OutputValue;
  if (typeof versionArn !== 'string' || versionArn.length === 0) {
    throw new TestControlCapabilityRefusal('absent', {
      detail: `the ${TEST_CONTROL_OUTPUT_KEY} output has no value`,
    });
  }
  if (/:\$LATEST$/.test(versionArn)) {
    throw new TestControlCapabilityRefusal('latest', { value: versionArn });
  }
  if (!TEST_CONTROL_VERSION_ARN.test(versionArn)) {
    throw new TestControlCapabilityRefusal('malformed', { value: versionArn });
  }
  return { versionArn, stackName: PLATFORM_STACK_NAME, outputKey: TEST_CONTROL_OUTPUT_KEY };
}

/** Read the Platform stack and select its published test-control version ARN. */
export async function readVersionPublication(io) {
  const response = await io.aws(['cloudformation', 'describe-stacks', '--stack-name', PLATFORM_STACK_NAME]);
  const stacks = response?.Stacks;
  if (!Array.isArray(stacks)) {
    throw new Error(`CloudFormation describe-stacks for ${PLATFORM_STACK_NAME} returned no readable stack list`);
  }
  return selectTestControlVersionPublication(stacks);
}

export async function resolveVersionArn(io) {
  return (await readVersionPublication(io)).versionArn;
}

/** Compare the pinned value with the publication read now; a changed value is drift. */
export async function gateVersionArn(pinned, io) {
  const value = assertTestControlVersion(pinned);
  const publication = await readVersionPublication(io);
  if (publication.versionArn !== value) {
    throw new TestControlCapabilityRefusal('drift', {
      value,
      detail: `the stack publishes ${JSON.stringify(publication.versionArn)} now`,
    });
  }
  return publication;
}

/** Append the resolved value and its source output to the run step summary. */
export function appendResolutionSummary(publication, environment = process.env) {
  const path = environment.GITHUB_STEP_SUMMARY;
  if (typeof path !== 'string' || path.length === 0) return false;
  appendFileSync(path, [
    '### Resolved E2E test-control version',
    '',
    `- Version ARN: \`${publication.versionArn}\``,
    `- Read from: \`${publication.stackName}\` output \`${publication.outputKey}\``,
    '',
  ].join('\n'));
  return true;
}

/** The command surface, injectable so the CLI contract itself is unit-tested. */
export async function runCapabilityCli(argv, {
  environment = process.env, io, write = (text) => process.stdout.write(text),
  writeError = (text) => process.stderr.write(text),
} = {}) {
  const [command] = argv;
  const capabilityIo = io ?? liveCapabilityIo({ environment });
  try {
    if (command === 'resolve') {
      const publication = await readVersionPublication(capabilityIo);
      appendResolutionSummary(publication, environment);
      write(`${publication.versionArn}\n`);
      return 0;
    }
    if (command === 'gate') {
      const publication = await gateVersionArn(environment[TEST_CONTROL_VERSION_ENV], capabilityIo);
      write(`Pinned test-control version ${publication.versionArn} is the one ${publication.stackName} publishes.\n`);
      return 0;
    }
    throw new Error('Usage: node scripts/test-control-capability.mjs <resolve|gate>');
  } catch (error) {
    writeError(`${error instanceof Error ? error.message : 'Test-control capability resolution failed'}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCapabilityCli(process.argv.slice(2));
}
