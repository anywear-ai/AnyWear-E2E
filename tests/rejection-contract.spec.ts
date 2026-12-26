import { expect, test, type APIResponse } from '@playwright/test';
import { CLIENT_VERSION_HEADER, CLIENT_VERSION_HEADERS } from './support/client-version.js';

/**
 * The deployed Client-version rejection contract (#256, raised to 26 by #554).
 *
 * The Service refuses any request below its release floor with HTTP 400 and the body code
 * `CLIENT_VERSION_UNSUPPORTED`, and it admits a Client at the floor. After the clean-room
 * Option S cutover the same floor applies to the Agent's stateful `/chat/**` routes and
 * the Service's `/chat/actions/**` routes. The sole preserved exemption is the #517
 * owner-scoped, bearer-only `GET /chat/deletions` cleanup receipt read, which has no
 * version floor and returns no content; `/health` and the Agent's `/chat/health` remain
 * public infrastructure reads.
 *
 * These probes create nothing: the bare Playwright `request` fixture issues unauthenticated
 * requests only, so no account, token, browser page or cleanup exists. The live floor is
 * read from the Service's own `/health` inside the test body, never at module scope:
 * `playwright test --list` loads every spec with no E2E environment.
 */

const NON_EXEMPT_BUSINESS_ROUTE = '/users/me';
const EXEMPT_HEALTH_ROUTE = '/health';
const CHAT_HEALTH_ROUTE = '/chat/health';
const DELETION_RECEIPT_ROUTE = '/chat/deletions';

interface ServiceHealth {
  minimum_client_version?: unknown;
}

function requireServiceOrigin(): string {
  const value = process.env.E2E_SERVICE_URL;
  if (!value) throw new Error('Missing required E2E environment variable: E2E_SERVICE_URL');
  return value;
}

function serviceUrl(origin: string, path: string): string {
  return new URL(path, origin).toString();
}

/**
 * Read the floor and received version from either the Service's `details` envelope or
 * the Agent's flat `CLIENT_VERSION_UNSUPPORTED` body (the contract publishes the latter;
 * the shared Service error envelope nests the same two values).
 */
async function unsupportedBodyOf(response: APIResponse): Promise<{
  readonly error: unknown;
  readonly minimumClientVersion: unknown;
  readonly receivedClientVersion: unknown;
}> {
  const body = await response.json() as Record<string, unknown>;
  const details = typeof body.details === 'object' && body.details !== null
    ? body.details as Record<string, unknown>
    : body;
  return {
    error: body.error,
    minimumClientVersion: details.minimum_client_version,
    receivedClientVersion: details.received_client_version,
  };
}

async function expectVersionRefusal(
  response: APIResponse,
  floor: number,
  received: number | null,
  label: string,
): Promise<void> {
  expect(response.status(), `${label}: a below-floor request is refused`).toBe(400);
  const body = await unsupportedBodyOf(response);
  expect(body.error, `${label}: typed refusal code`).toBe('CLIENT_VERSION_UNSUPPORTED');
  expect(body.minimumClientVersion, `${label}: refusal names the floor`).toBe(floor);
  expect(body.receivedClientVersion, `${label}: refusal names the received version`).toBe(received);
}

const UNKNOWN_ID = '11111111-2222-4333-8444-555555555555';

test.describe('Client version rejection contract @regression', () => {
  test('refuses a Client below the live floor, admits one at it, and keeps /health exempt', async ({ request }) => {
    const origin = requireServiceOrigin();
    const probeUrl = serviceUrl(origin, NON_EXEMPT_BUSINESS_ROUTE);
    const healthUrl = serviceUrl(origin, EXEMPT_HEALTH_ROUTE);

    // The live floor is the Service's own statement, read here rather than at module scope.
    // A floor below 1 cannot derive a below-floor version, so the scenario fails closed with
    // a clear message instead of skipping a release gate.
    const health = await request.get(healthUrl);
    expect(health.status()).toBe(200);
    const observedFloor = (await health.json() as ServiceHealth).minimum_client_version;
    if (typeof observedFloor !== 'number' || !Number.isSafeInteger(observedFloor) || observedFloor < 1) {
      throw new Error(`The live Service minimum_client_version is ${JSON.stringify(observedFloor)}, but the rejection contract needs a floor of at least 1 to derive a below-floor request; deploy the Service floor this repository qualifies against`);
    }
    const floor = observedFloor;
    // The Option S cutover raises the single Service/Agent chat floor to 26. The rest of
    // the deployed suite presents the committed floor, so the live Service must enforce
    // exactly that version; the qualification preflight refuses a disagreement too.
    expect(floor, 'the reviewed clean-room Option S floor is 26').toBe(26);
    expect(CLIENT_VERSION_HEADERS[CLIENT_VERSION_HEADER]).toBe(String(floor));

    // Below the floor: refused with the typed code and the floor it observed.
    await expectVersionRefusal(
      await request.get(probeUrl, { headers: { [CLIENT_VERSION_HEADER]: String(floor - 1) } }),
      floor,
      floor - 1,
      'Service GET /users/me below floor',
    );

    // No header at all: the same refusal, with no received version to report.
    await expectVersionRefusal(
      await request.get(probeUrl),
      floor,
      null,
      'Service GET /users/me headerless',
    );

    // A malformed header is not a canonical version, so it reads as absent.
    await expectVersionRefusal(
      await request.get(probeUrl, { headers: { [CLIENT_VERSION_HEADER]: 'abc' } }),
      floor,
      null,
      'Service GET /users/me malformed header',
    );

    // At the floor the request is admitted and reaches the authenticated route, which
    // answers exactly 401 for the missing token. A 400 here is the gate refusing a Client
    // at the floor, which is why the assertion is an exact status rather than a body code.
    const admitted = await request.get(probeUrl, {
      headers: { [CLIENT_VERSION_HEADER]: String(floor) },
    });
    expect(admitted.status()).toBe(401);

    // The exempt health path keeps serving below the floor and states that same floor.
    const exempt = await request.get(healthUrl, {
      headers: { [CLIENT_VERSION_HEADER]: String(floor - 1) },
    });
    expect(exempt.status()).toBe(200);
    expect((await exempt.json() as ServiceHealth).minimum_client_version).toBe(floor);
  });

  test('refuses old Clients on Service action routes while the Agent deletion receipt read and chat health stay exempt', async ({ request }) => {
    const origin = requireServiceOrigin();
    const health = await request.get(serviceUrl(origin, EXEMPT_HEALTH_ROUTE));
    expect(health.status()).toBe(200);
    const floor = (await health.json() as ServiceHealth).minimum_client_version;
    if (typeof floor !== 'number' || !Number.isSafeInteger(floor) || floor < 1) {
      throw new Error(`The live Service minimum_client_version is ${JSON.stringify(floor)}; the chat floor probes need a positive integer`);
    }
    expect(floor, 'the reviewed clean-room Option S floor is 26').toBe(26);
    expect(CLIENT_VERSION_HEADERS[CLIENT_VERSION_HEADER]).toBe(String(floor));
    const oldVersion = floor - 1;

    // The Agent floor gate is proved with a valid owner bearer in `tests/agent-chat.spec.ts`
    // (the Agent authenticates before its chat handlers; an anonymous probe answers 401 and
    // proves nothing about the version gate). The Service floor gate runs before its routes,
    // so these anonymous probes observe the typed refusal itself.

    // The Service-owned action routes carry the same floor: an old Client cannot register,
    // activate, decide, cancel, retire, read or list an action before authentication.
    const serviceActionRoutes: readonly [string, string][] = [
      ['POST', '/chat/actions'],
      ['GET', `/chat/actions/${UNKNOWN_ID}`],
      ['POST', `/chat/actions/${UNKNOWN_ID}/activate`],
      ['POST', `/chat/actions/${UNKNOWN_ID}/decision`],
      ['POST', `/chat/actions/${UNKNOWN_ID}/cancel`],
      ['POST', '/chat/actions/retire-conversation'],
      ['POST', '/chat/actions/open-summaries'],
    ];
    for (const [method, path] of serviceActionRoutes) {
      const response = await request.fetch(serviceUrl(origin, path), {
        method,
        headers: {
          [CLIENT_VERSION_HEADER]: String(oldVersion),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        data: method === 'POST' ? '{}' : undefined,
      });
      await expectVersionRefusal(response, floor, oldVersion, `Service ${method} ${path} at Client 25`);
    }

    // The sole exemption: `GET /chat/deletions` is an owner-scoped, bearer-only cleanup
    // receipt read with no version floor. Below-floor, headerless and at-floor callers all
    // reach the bearer middleware and answer exactly 401 without a token; none is a 400.
    for (const [label, headers] of [
      ['below floor', { [CLIENT_VERSION_HEADER]: String(oldVersion) }],
      ['headerless', {}],
      ['at floor', { [CLIENT_VERSION_HEADER]: String(floor) }],
    ] as const) {
      const response = await request.get(serviceUrl(origin, DELETION_RECEIPT_ROUTE), { headers });
      expect(response.status(), `GET /chat/deletions ${label} is not version-gated`).toBe(401);
      const body = await response.json() as Record<string, unknown>;
      expect(body.error, `GET /chat/deletions ${label} never answers CLIENT_VERSION_UNSUPPORTED`)
        .not.toBe('CLIENT_VERSION_UNSUPPORTED');
    }

    // `/chat/health` stays a public infrastructure read below the floor and reports the
    // durable-message protocol and the same floor.
    const chatHealth = await request.get(serviceUrl(origin, CHAT_HEALTH_ROUTE), {
      headers: { [CLIENT_VERSION_HEADER]: String(oldVersion) },
    });
    expect(chatHealth.status()).toBe(200);
    const chatHealthBody = await chatHealth.json() as Record<string, unknown>;
    expect(chatHealthBody.chat_protocol).toBe('durable-messages-v1');
    expect(chatHealthBody.minimum_client_version).toBe(floor);
  });
});
