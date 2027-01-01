import { expect, test, type APIResponse } from '@playwright/test';
import { CLIENT_VERSION_HEADER, CLIENT_VERSION_HEADERS } from './support/client-version.js';

/**
 * The deployed Client-version rejection contract after the #559 checkpoint-memory
 * cutover (ADR-0059): Service global compiled floor 27, Agent chat floor 28.
 *
 * The Service refuses any request below its global floor 27 with HTTP 400 and the body
 * code `CLIENT_VERSION_UNSUPPORTED`, and it admits a Client at that floor. The Agent
 * enforces `max(sealed, live, 28)` on stateful `/chat/**`: old Client 26 and pre-floor
 * 27 are refused before any read/write with the flat typed 400 and the chat floor 28.
 * The preserved exemptions are the public health/readiness reads (`/health`, `/healthz`,
 * `/readyz`, `/chat/health`, `/chat/readyz`) and the owner-scoped, bearer-only
 * `GET /chat/deletions` cleanup receipt read, which has no version floor.
 *
 * The delivered Service has no `/chat/actions/**` surface because #559 removed it and
 * #566 did not restore it. That Service-side removal is Service/Infra-owned evidence and
 * is not probed by this E2E suite (the shared edge sends `/chat/*` to the Agent). The
 * authenticated Agent stateful-route floor refusal is proved in `tests/agent-chat.spec.ts`
 * with a valid owner bearer.
 *
 * These probes create nothing: the bare Playwright `request` fixture issues
 * unauthenticated requests only, so no account, token, browser page or cleanup exists.
 * The live floor is read from the Service's own `/health` inside the test body, never
 * at module scope: `playwright test --list` loads every spec with no E2E environment.
 */

const NON_EXEMPT_BUSINESS_ROUTE = '/users/me';
const EXEMPT_HEALTH_ROUTE = '/health';
const CHAT_HEALTH_ROUTE = '/chat/health';
const DELETION_RECEIPT_ROUTE = '/chat/deletions';

const SERVICE_GLOBAL_FLOOR = 27;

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
 * the Agent's flat `CLIENT_VERSION_UNSUPPORTED` body.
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

test.describe('Client version rejection contract @regression', () => {
  test('refuses a Client below the live Service floor 27, admits one at it, and keeps /health exempt', async ({ request }) => {
    const origin = requireServiceOrigin();
    const probeUrl = serviceUrl(origin, NON_EXEMPT_BUSINESS_ROUTE);
    const healthUrl = serviceUrl(origin, EXEMPT_HEALTH_ROUTE);

    const health = await request.get(healthUrl);
    expect(health.status()).toBe(200);
    const observedFloor = (await health.json() as ServiceHealth).minimum_client_version;
    if (typeof observedFloor !== 'number' || !Number.isSafeInteger(observedFloor) || observedFloor < 1) {
      throw new Error(`The live Service minimum_client_version is ${JSON.stringify(observedFloor)}, but the rejection contract needs a floor of at least 1 to derive a below-floor request`);
    }
    const floor = observedFloor;
    // The current qualification tuple's Service global compiled floor is 27, unchanged
    // since #559. The rest of the deployed suite presents the committed floor, so the
    // live Service must enforce exactly that version.
    expect(floor, 'the reviewed #559 Service global compiled floor is 27').toBe(SERVICE_GLOBAL_FLOOR);
    expect(CLIENT_VERSION_HEADERS[CLIENT_VERSION_HEADER]).toBe(String(floor));

    await expectVersionRefusal(
      await request.get(probeUrl, { headers: { [CLIENT_VERSION_HEADER]: String(floor - 1) } }),
      floor,
      floor - 1,
      'Service GET /users/me at old Client 26',
    );
    await expectVersionRefusal(await request.get(probeUrl), floor, null, 'Service GET /users/me headerless');
    await expectVersionRefusal(
      await request.get(probeUrl, { headers: { [CLIENT_VERSION_HEADER]: 'abc' } }),
      floor,
      null,
      'Service GET /users/me malformed header',
    );

    // At the floor the request is admitted and reaches the authenticated route, which
    // answers exactly 401 for the missing token.
    const admitted = await request.get(probeUrl, { headers: { [CLIENT_VERSION_HEADER]: String(floor) } });
    expect(admitted.status()).toBe(401);

    // The exempt health path keeps serving below the floor and states that same floor.
    const exempt = await request.get(healthUrl, { headers: { [CLIENT_VERSION_HEADER]: String(floor - 1) } });
    expect(exempt.status()).toBe(200);
    expect((await exempt.json() as ServiceHealth).minimum_client_version).toBe(floor);
  });

  test('keeps Agent chat health public at the Service floor 27 while the deletion receipt read stays bearer-only', async ({ request }) => {
    const origin = requireServiceOrigin();
    const health = await request.get(serviceUrl(origin, EXEMPT_HEALTH_ROUTE));
    expect(health.status()).toBe(200);
    const floor = (await health.json() as ServiceHealth).minimum_client_version;
    if (typeof floor !== 'number' || !Number.isSafeInteger(floor) || floor < 1) {
      throw new Error(`The live Service minimum_client_version is ${JSON.stringify(floor)}; the chat floor probes need a positive integer`);
    }
    expect(floor, 'the reviewed #559 Service global compiled floor is 27').toBe(SERVICE_GLOBAL_FLOOR);
    expect(CLIENT_VERSION_HEADERS[CLIENT_VERSION_HEADER]).toBe(String(floor));

    // Agent /chat/health is a public infrastructure read without a version floor. It
    // states the checkpoint-memory protocol, Agent schema 8 and the EXISTING health
    // contract field minimum_client_version = the Service global compiled floor 27.
    // The Agent chat floor 28 is advertised by the authenticated /chat/capabilities
    // gate, never by this health field (proved with a valid owner bearer in
    // tests/agent-chat.spec.ts).
    const healthHeaders: readonly Record<string, string>[] = [
      {}, { [CLIENT_VERSION_HEADER]: '26' }, { [CLIENT_VERSION_HEADER]: '28' },
    ];
    for (const headers of healthHeaders) {
      const chatHealth = await request.get(serviceUrl(origin, CHAT_HEALTH_ROUTE), { headers });
      expect(chatHealth.status(), 'GET /chat/health is exempt from the chat floor').toBe(200);
      const body = await chatHealth.json() as Record<string, unknown>;
      expect(body.chat_protocol).toBe('durable-checkpoint-v1');
      expect(body.schema_version).toBe(8);
      expect(body.minimum_client_version, 'chat health keeps the Service global floor 27, not the chat floor 28')
        .toBe(SERVICE_GLOBAL_FLOOR);
    }

    // The sole exemption: `GET /chat/deletions` is an owner-scoped, bearer-only cleanup
    // receipt read with no version floor. Below-floor, headerless and at-floor callers
    // all reach the bearer middleware and answer exactly 401 without a token.
    for (const [label, headers] of [
      ['below Service floor', { [CLIENT_VERSION_HEADER]: '26' }],
      ['pre-chat-floor', { [CLIENT_VERSION_HEADER]: '27' }],
      ['headerless', {}],
      ['at chat floor', { [CLIENT_VERSION_HEADER]: '28' }],
    ] as const) {
      const response = await request.get(serviceUrl(origin, DELETION_RECEIPT_ROUTE), { headers });
      expect(response.status(), `GET /chat/deletions ${label} is not version-gated`).toBe(401);
      const body = await response.json() as Record<string, unknown>;
      expect(body.error, `GET /chat/deletions ${label} never answers CLIENT_VERSION_UNSUPPORTED`)
        .not.toBe('CLIENT_VERSION_UNSUPPORTED');
    }
  });
});
