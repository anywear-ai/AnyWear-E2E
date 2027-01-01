import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { parseStrictJson } from '../../scripts/evidence-contract.mjs';
import { isCapturedBetaWorkerEmail } from './beta-address.ts';

/**
 * The provision-only test-support contract for Beta synthetic test accounts (#566).
 *
 * One strict Lambda event, one strict success or typed-failure JSON result, and no
 * other action. This adapter invokes only the currently qualified published function
 * version ARN and never `$LATEST`; it creates, confirms and deletes no identity, and it
 * has no register, bind, acknowledge or read call. The action is ordinarily idempotent,
 * so a bounded retry covers only a transport or retryable-status failure.
 */

/** The deployment's env var naming the immutable, published function-version ARN. */
export const TEST_CONTROL_VERSION_ENV = 'E2E_TEST_CONTROL_VERSION_ARN';
/** The one deployed Beta provisioning function. */
export const TEST_CONTROL_FUNCTION_NAME = 'beta-anywear-e2e-test-control';
/**
 * The one version-ARN grammar: the reviewed account, Region and function name plus a
 * positive published version. `$LATEST`, an unqualified function ARN and every other
 * function fail this grammar.
 */
export const TEST_CONTROL_VERSION_ARN = /^arn:aws:lambda:ap-east-1:650880818323:function:beta-anywear-e2e-test-control:([1-9][0-9]*)$/;
export const TEST_CONTROL_PROVISION_ACTION = 'provision';

export const PROVISION_SUCCESS_OUTCOMES = ['provisioned', 'already_provisioned'] as const;
export const PROVISION_FAILURE_OUTCOMES = ['conflict', 'validation_failed'] as const;
export type ProvisionSuccessOutcome = typeof PROVISION_SUCCESS_OUTCOMES[number];
export type ProvisionFailureOutcome = typeof PROVISION_FAILURE_OUTCOMES[number];

const CAPTURED_SUBJECT = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const FAILURE_CODE = /^[A-Z][A-Z0-9_]*$/;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export type ProvisioningFailureReason =
  | 'test_control_version_unset'
  | 'test_control_version_malformed'
  | 'test_control_version_latest'
  | 'invalid_request'
  | 'transport_error'
  | 'function_error'
  | 'non_200'
  | 'invalid_response'
  | 'subject_mismatch'
  | 'conflict'
  | 'validation_failed';

/**
 * One sanitized provisioning failure. It names only the closed reason, the typed
 * outcome/code and an HTTP status where applicable; no response body, transport
 * message or credential is copied into a test result.
 */
export class ProvisioningError extends Error {
  readonly reason: ProvisioningFailureReason;
  readonly outcome?: ProvisionFailureOutcome;
  readonly code?: string;
  readonly status?: number;

  constructor(reason: ProvisioningFailureReason, message: string, details: {
    outcome?: ProvisionFailureOutcome;
    code?: string;
    status?: number;
    cause?: unknown;
  } = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = 'ProvisioningError';
    this.reason = reason;
    if (details.outcome !== undefined) this.outcome = details.outcome;
    if (details.code !== undefined) this.code = details.code;
    if (details.status !== undefined) this.status = details.status;
  }
}

/** The request contract: exactly one action, exact subject and exact email. */
export interface ProvisionRequest {
  action: typeof TEST_CONTROL_PROVISION_ACTION;
  subject: string;
  email: string;
}

/** The success contract: the typed outcome plus the exact subject that was provisioned. */
export interface ProvisionSuccess {
  outcome: ProvisionSuccessOutcome;
  subject: string;
}

/**
 * Validate the pinned version ARN. An absent env value, a malformed ARN and any
 * `$LATEST` spelling are distinct refusals; no fallback value exists.
 */
export function assertTestControlVersionArn(value: string | undefined): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ProvisioningError('test_control_version_unset',
      `${TEST_CONTROL_VERSION_ENV} is required and names the published ${TEST_CONTROL_FUNCTION_NAME} version ARN`);
  }
  if (/:\$LATEST$/.test(value) || /:\s*\$LATEST$/.test(value)) {
    throw new ProvisioningError('test_control_version_latest',
      `${TEST_CONTROL_VERSION_ENV} must name an immutable published version, never $LATEST`);
  }
  if (!TEST_CONTROL_VERSION_ARN.test(value)) {
    throw new ProvisioningError('test_control_version_malformed',
      `${TEST_CONTROL_VERSION_ENV} does not match the published ${TEST_CONTROL_FUNCTION_NAME} version-ARN grammar`);
  }
  return value;
}

function requireExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string,
  reason: ProvisioningFailureReason,
): void {
  const keys = Object.keys(value).sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new ProvisioningError(reason, `${label} has an unknown or missing member`);
  }
}

/** Validate an event against the strict provision-only request contract. */
export function assertProvisionRequest(value: unknown): ProvisionRequest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProvisioningError('invalid_request', 'Provision request must be a JSON object');
  }
  const request = value as Record<string, unknown>;
  requireExactKeys(request, ['action', 'email', 'subject'], 'Provision request', 'invalid_request');
  if (request.action !== TEST_CONTROL_PROVISION_ACTION) {
    throw new ProvisioningError('invalid_request', 'Provision request must carry the provision action only');
  }
  if (typeof request.subject !== 'string' || !CAPTURED_SUBJECT.test(request.subject)) {
    throw new ProvisioningError('invalid_request', 'Provision request subject is not a captured Cognito subject');
  }
  if (typeof request.email !== 'string' || !isCapturedBetaWorkerEmail(request.email)) {
    throw new ProvisioningError('invalid_request', 'Provision request email is outside the captured Beta test-address families');
  }
  return request as unknown as ProvisionRequest;
}

/** Build and validate the one strict provision event. */
export function provisionRequest(subject: string, email: string): ProvisionRequest {
  return assertProvisionRequest({
    action: TEST_CONTROL_PROVISION_ACTION,
    subject,
    email,
  });
}

/**
 * Parse the Lambda result strictly.
 *
 * Success is exactly `{outcome: provisioned|already_provisioned, subject}` with the
 * subject equal to the request. The typed failures are exactly
 * `{outcome: conflict|validation_failed, code}` with an upper-snake token. Anything
 * else — malformed JSON, extra fields, an unknown outcome, a mismatched subject, a
 * success outcome carrying a code — is refused, and a non-success outcome never
 * returns a success.
 */
export function parseProvisionResponse(payload: Uint8Array | string | undefined, expectedSubject: string): ProvisionSuccess {
  if (payload === undefined || payload === null || payload.length === 0) {
    throw new ProvisioningError('invalid_response', 'Provision response has no payload');
  }
  let value: unknown;
  try {
    value = parseStrictJson(typeof payload === 'string' ? payload : Buffer.from(payload));
  } catch (error) {
    throw new ProvisioningError('invalid_response', 'Provision response is not strict JSON', { cause: error });
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProvisioningError('invalid_response', 'Provision response must be a JSON object');
  }
  const response = value as Record<string, unknown>;
  const keys = Object.keys(response).sort();
  const outcome = response.outcome;
  if (typeof outcome !== 'string') {
    throw new ProvisioningError('invalid_response', 'Provision response has no typed outcome');
  }
  if ((PROVISION_FAILURE_OUTCOMES as readonly string[]).includes(outcome)) {
    if (keys.join(',') !== 'code,outcome') {
      throw new ProvisioningError('invalid_response', 'Provision failure response has an unknown or missing member');
    }
    if (typeof response.code !== 'string' || response.code.length > 128 || !FAILURE_CODE.test(response.code)) {
      throw new ProvisioningError('invalid_response', 'Provision failure response has no stable upper-snake code');
    }
    throw new ProvisioningError(outcome as ProvisionFailureOutcome,
      `Provisioning refused (${outcome}): ${response.code}`,
      { outcome: outcome as ProvisionFailureOutcome, code: response.code });
  }
  if (!(PROVISION_SUCCESS_OUTCOMES as readonly string[]).includes(outcome)) {
    throw new ProvisioningError('invalid_response', 'Provision response outcome is outside the contract');
  }
  if (keys.join(',') !== 'outcome,subject') {
    throw new ProvisioningError('invalid_response', 'Provision success response has an unknown or missing member');
  }
  if (typeof response.subject !== 'string' || !CAPTURED_SUBJECT.test(response.subject)) {
    throw new ProvisioningError('invalid_response', 'Provision success response has no captured subject');
  }
  if (response.subject !== expectedSubject) {
    throw new ProvisioningError('subject_mismatch', 'Provision success response names a different subject');
  }
  return { outcome: outcome as ProvisionSuccessOutcome, subject: response.subject };
}

/** The subset of the Lambda Invoke response the adapter reads. */
export interface TestControlInvokeResult {
  StatusCode?: number;
  FunctionError?: string;
  Payload?: Uint8Array | string;
}

export interface TestControlInvokeInput {
  FunctionName: string;
  InvocationType: 'RequestResponse';
  Payload: Uint8Array;
}

/** The injectable Lambda invocation seam; tests supply a fake without AWS. */
export interface TestControlInvoker {
  invoke(input: TestControlInvokeInput): Promise<TestControlInvokeResult>;
  destroy?(): void;
}

/** The live invoker: one Lambda client for the single provision invocation path. */
export function lambdaInvoker(environment: NodeJS.ProcessEnv = process.env): TestControlInvoker {
  const client = new LambdaClient({ region: environment.AWS_REGION ?? 'ap-east-1' });
  return {
    async invoke(input) {
      const output = await client.send(new InvokeCommand(input));
      return { StatusCode: output.StatusCode, FunctionError: output.FunctionError, Payload: output.Payload };
    },
    destroy() { client.destroy(); },
  };
}

export interface InvokeProvisionOptions {
  environment?: NodeJS.ProcessEnv;
  invoker?: TestControlInvoker;
  /** The bounded idempotent retry budget; two retries after the first attempt by default. */
  maxAttempts?: number;
  sleep?: (milliseconds: number) => Promise<void>;
}

/**
 * Invoke the qualified provisioning function version for one exact subject/email.
 *
 * The function name is never derived from the environment: only the validated
 * version ARN is passed to Lambda. A thrown transport error or a retryable HTTP
 * status is retried up to `maxAttempts`; a non-empty FunctionError, a non-200
 * status, a malformed payload and a typed failure are terminal.
 */
export async function invokeProvision(
  request: Pick<ProvisionRequest, 'subject' | 'email'>,
  { environment = process.env, invoker, maxAttempts = 3, sleep = async (milliseconds) => {
    await new Promise((resolve) => setTimeout(resolve, milliseconds));
  } }: InvokeProvisionOptions = {},
): Promise<ProvisionSuccess> {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
    throw new ProvisioningError('invalid_request', 'Provision retry budget must be between 1 and 5');
  }
  const versionArn = assertTestControlVersionArn(environment[TEST_CONTROL_VERSION_ENV]);
  const event = provisionRequest(request.subject, request.email);
  const payload = Buffer.from(JSON.stringify(event), 'utf8');
  const owned = invoker === undefined;
  const client = invoker ?? lambdaInvoker(environment);
  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let output: TestControlInvokeResult;
      try {
        output = await client.invoke({
          FunctionName: versionArn,
          InvocationType: 'RequestResponse',
          Payload: payload,
        });
      } catch (error) {
        if (attempt < maxAttempts) {
          await sleep(attempt * 250);
          continue;
        }
        throw new ProvisioningError('transport_error',
          `Provisioning invocation failed after ${attempt} attempt(s): ${error instanceof Error ? error.name : 'unknown error'}`,
          { cause: error });
      }
      // A non-empty function-error marker is failure even when the transport reports 200.
      if (typeof output.FunctionError === 'string' && output.FunctionError.length > 0) {
        throw new ProvisioningError('function_error', 'Provisioning function reported a function error');
      }
      if (output.StatusCode !== 200) {
        if (typeof output.StatusCode === 'number' && RETRYABLE_STATUS.has(output.StatusCode) && attempt < maxAttempts) {
          await sleep(attempt * 250);
          continue;
        }
        throw new ProvisioningError('non_200',
          `Provisioning invocation answered HTTP ${String(output.StatusCode ?? 'none')}`,
          typeof output.StatusCode === 'number' ? { status: output.StatusCode } : {});
      }
      return parseProvisionResponse(output.Payload, request.subject);
    }
    // The loop either returns or throws; this is unreachable but keeps the return contract explicit.
    throw new ProvisioningError('transport_error', 'Provisioning invocation ended without a result');
  } finally {
    if (owned) client.destroy?.();
  }
}
