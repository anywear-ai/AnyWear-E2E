import { expect, test, type APIResponse } from '@playwright/test';
import { CLIENT_VERSION_HEADER, CLIENT_VERSION_HEADERS } from './support/client-version.js';
import {
  AGENT_CHAT_SCHEMA_VERSION,
  CHAT_CLIENT_FLOOR,
  DURABLE_CHAT_PROTOCOL,
  SERVICE_SCHEMA_VERSION,
} from './support/agent-chat.js';

/**
 * The deployed Client-version and tuple rejection contract (#256, raised to 27 by
 * the revised no-Service-DDL #554 cutover).
 *
 * The Service refuses any request below its release floor with HTTP 400 and the
 * body code `CLIENT_VERSION_UNSUPPORTED`, and it admits a Client at the floor.
 * After the v8 cutover the same floor applies to the Agent's stateful `/chat/**`
 * routes. The sole preserved exemption is the #517 owner-scoped, bearer-only
 * `GET /chat/deletions` cleanup receipt read, which has no version floor and
 * returns no content; `/health` and the Agent's `/chat/health` remain public
 * infrastructure reads.
 *
 * There is no Service action surface any more: a floor-valid Client gets the
 * Service's ordinary 404 for every `/chat/actions/**` path (it is not a route),
 * an old Client 26 gets the global floor refusal, and the Service reports schema
 * 34 with no OpenAPI action path. Old Agent v7's internal version-26 Service
 * calls are refused by the same global floor.
 *
 * These probes create nothing: the bare Playwright `request` fixture issues
 * unauthenticated requests only, so no account, token, browser page or cleanup
 * exists. The live floor is read from the Service's own `/health` inside the test
 * body, never at module scope: `playwright test --list` loads every spec with no
 * E2E environment.
 */

const NON_EXEMPT_BUSINESS_ROUTE = '/users/me';
const EXEMPT_HEALTH_ROUTE = '/health';
const READINESS_ROUTE = '/readyz';
const OPENAPI_ROUTE = '/openapi.json';
const CHAT_HEALTH_ROUTE = '/chat/health';
const DELETION_RECEIPT_ROUTE = '/chat/deletions';

interface ServiceHealth {
  minimum_client_version?: unknown;
  minimum_schema_version?: unknown;
}

interface ServiceReadiness extends ServiceHealth {
  status?: unknown;
  schema_version?: unknown;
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
  test('refuses a Client below the live floor, admits one at it, keeps /health exempt and reports schema 34', async ({ request }) => {
    const origin = requireServiceOrigin();
    const probeUrl = serviceUrl(origin, NON_EXEMPT_BUSINESS_ROUTE);
    const healthUrl = serviceUrl(origin, EXEMPT_HEALTH_ROUTE);

    // The live floor is the Service's own statement, read here rather than at module scope.
    // A floor below 1 cannot derive a below-floor version, so the scenario fails closed with
    // a clear message instead of skipping a release gate.
    const health = await request.get(healthUrl);
    expect(health.status()).toBe(200);
    const healthBody = await health.json() as ServiceHealth;
    const observedFloor = healthBody.minimum_client_version;
    if (typeof observedFloor !== 'number' || !Number.isSafeInteger(observedFloor) || observedFloor < 1) {
      throw new Error(`The live Service minimum_client_version is ${JSON.stringify(observedFloor)}, but the rejection contract needs a floor of at least 1 to derive a below-floor request; deploy the Service floor this repository qualifies against`);
    }
    const floor = observedFloor;
    // The revised no-DDL cutover raises the single Service/Agent chat floor to 27. The rest
    // of the deployed suite presents the committed floor, so the live Service must enforce
    // exactly that version; the qualification preflight refuses a disagreement too.
    expect(floor, 'the reviewed no-Service-DDL floor is 27').toBe(27);
    expect(CLIENT_VERSION_HEADERS[CLIENT_VERSION_HEADER]).toBe(String(floor));
    expect(CHAT_CLIENT_FLOOR).toBe(floor);

    // The Service is at the pre-#554 schema boundary: no Service DDL was added.
    expect(healthBody.minimum_schema_version, 'the Service minimum schema is the no-DDL baseline 34')
      .toBe(SERVICE_SCHEMA_VERSION);
    const ready = await request.get(serviceUrl(origin, READINESS_ROUTE), {
      headers: { [CLIENT_VERSION_HEADER]: String(floor) },
    });
    expect(ready.status(), 'the Service readiness read answers its live schema boundary').toBe(200);
    const readyBody = await ready.json() as ServiceReadiness;
    expect(readyBody.status).toBe('ok');
    expect(readyBody.minimum_schema_version).toBe(SERVICE_SCHEMA_VERSION);
    expect(readyBody.schema_version, 'the live applied Service schema is 34, not the recovered 35').toBe(SERVICE_SCHEMA_VERSION);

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

    // Old Agent v7 binaries send Client version 26 to their internal Service calls. The
    // global Service floor refuses those before auth on the existing execution endpoints;
    // a floor-valid anonymous call reaches the bearer middleware (401).
    for (const path of ['/vto/generations', '/wardrobe/upload']) {
      await expectVersionRefusal(
        await request.post(serviceUrl(origin, path), {
          headers: {
            [CLIENT_VERSION_HEADER]: String(floor - 1),
            'Content-Type': 'application/json',
          },
          data: '{}',
        }),
        floor,
        floor - 1,
        `Service POST ${path} at old Agent v7 Client 26`,
      );
      const atFloor = await request.post(serviceUrl(origin, path), {
        headers: { [CLIENT_VERSION_HEADER]: String(floor), 'Content-Type': 'application/json' },
        data: '{}',
      });
      expect(atFloor.status(), `Service POST ${path} at the floor reaches bearer authentication`).toBe(401);
    }

    // The exempt health path keeps serving below the floor and states that same floor.
    const exempt = await request.get(healthUrl, {
      headers: { [CLIENT_VERSION_HEADER]: String(floor - 1) },
    });
    expect(exempt.status()).toBe(200);
    expect((await exempt.json() as ServiceHealth).minimum_client_version).toBe(floor);

    // The published Service contract has no action model or path: `/chat/actions/**`
    // was removed with the service_actions table and its routes.
    const openapi = await request.get(serviceUrl(origin, OPENAPI_ROUTE), {
      headers: { [CLIENT_VERSION_HEADER]: String(floor) },
    });
    expect(openapi.status(), 'the Service OpenAPI document is readable at the floor').toBe(200);
    const document = await openapi.json() as { paths?: Record<string, unknown> };
    const paths = Object.keys(document.paths ?? {});
    expect(paths.some((path) => path.startsWith('/chat/actions')),
      'the published Service contract has no /chat/actions path').toBe(false);
    expect(paths.some((path) => path === '/vto/generations'), 'the existing VTO endpoint is still published').toBe(true);
    expect(paths.some((path) => path === '/wardrobe/upload'), 'the existing wardrobe upload endpoint is still published').toBe(true);
    expect(paths).toContain('/wardrobe/adds/{add_id}');
    expect(paths).toContain('/wardrobe/adds/{add_id}/cancel');
    expect(paths).toContain('/vto/generations/{generation_id}/cancel');
  });

  test('removes the Service action routes while the Agent deletion receipt read and chat health stay exempt', async ({ request }) => {
    const origin = requireServiceOrigin();
    const health = await request.get(serviceUrl(origin, EXEMPT_HEALTH_ROUTE));
    expect(health.status()).toBe(200);
    const floor = (await health.json() as ServiceHealth).minimum_client_version;
    if (typeof floor !== 'number' || !Number.isSafeInteger(floor) || floor < 1) {
      throw new Error(`The live Service minimum_client_version is ${JSON.stringify(floor)}; the chat floor probes need a positive integer`);
    }
    expect(floor, 'the reviewed no-Service-DDL floor is 27').toBe(27);
    expect(CLIENT_VERSION_HEADERS[CLIENT_VERSION_HEADER]).toBe(String(floor));
    const oldVersion = floor - 1;

    // The Agent floor gate is proved with a valid owner bearer in `tests/agent-chat.spec.ts`
    // (the Agent authenticates before its chat handlers; an anonymous probe answers 401 and
    // proves nothing about the version gate). The Service floor gate runs before its routes,
    // so these anonymous probes observe the typed refusal itself.

    // The removed Service action routes are gone: an old Client still meets the global
    // floor refusal, and a floor-valid Client meets the Service's ordinary route-not-found.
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
      const oldResponse = await request.fetch(serviceUrl(origin, path), {
        method,
        headers: {
          [CLIENT_VERSION_HEADER]: String(oldVersion),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        data: method === 'POST' ? '{}' : undefined,
      });
      await expectVersionRefusal(oldResponse, floor, oldVersion, `Service ${method} ${path} at Client 26`);

      const atFloor = await request.fetch(serviceUrl(origin, path), {
        method,
        headers: {
          [CLIENT_VERSION_HEADER]: String(floor),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        data: method === 'POST' ? '{}' : undefined,
      });
      expect(atFloor.status(), `Service ${method} ${path} is no longer a route at the floor`).toBe(404);
      const missing = await atFloor.json() as Record<string, unknown>;
      expect(missing.code, `Service ${method} ${path} answers the ordinary route-not-found envelope`).toBe('ROUTE_NOT_FOUND');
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
    // v8 durable-message protocol, schema 8 and the same floor.
    const chatHealth = await request.get(serviceUrl(origin, CHAT_HEALTH_ROUTE), {
      headers: { [CLIENT_VERSION_HEADER]: String(oldVersion) },
    });
    expect(chatHealth.status()).toBe(200);
    const chatHealthBody = await chatHealth.json() as Record<string, unknown>;
    expect(chatHealthBody.chat_protocol).toBe(DURABLE_CHAT_PROTOCOL);
    expect(chatHealthBody.chat_protocol).toBe('durable-messages-v2');
    expect(chatHealthBody.minimum_client_version).toBe(floor);
    expect(chatHealthBody.schema_version).toBe(AGENT_CHAT_SCHEMA_VERSION);
    expect(chatHealthBody.schema_version).toBe(8);
  });
});
