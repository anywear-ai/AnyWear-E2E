import {
  assertEqual, exactKeys, parseStrictJson, requireCommit, requireHttpsUrl, requireImageDigest, requireMatch,
  requireString,
} from './evidence-contract.mjs';
import { assertLiveClientFloor, readMinimumSupportedClient } from './minimum-supported-client.mjs';

// AnyWear #180/#358: one observation of the live deployed tuple, and the Service release
// identity the gate verifies against it. This module carries only what the gate still reads:
// the live identities (Client `build-metadata.json`, Service `/health`, and — since #416 — the
// agent's `/chat/health` when the dispatch names one), the committed Client floor comparison,
// the before/after stability check, and the immutable `service-artifacts-<service sha>` release
// tag plus its four expected asset names.
//
// #358 removed the qualification ledger, and with it this observation's `platform` member:
// the full-resource hash snapshot behind `platform` existed to seal a record, and the
// platform is now observed by the live identity re-read on both sides of the suite plus the
// writer/starter mutex. Nothing here reads a committed file that describes the deployment;
// `minimum-supported-client.json` is the only committed input on the live path.
//
// #416: the qualification pair is `{Service revision, agent revision}`. An observation that
// names the pair carries the `agent` member; a pre-change or explicitly agent-free run keeps
// the four-member shape. Both member sets are exact, and a set that is neither is refused with
// both sets rather than read as the nearest one.
export const OBSERVATION_KEYS = Object.freeze(['collected_at', 'client', 'service', 'agent', 'authenticated']);
export const PRE_CHANGE_OBSERVATION_KEYS = Object.freeze(['collected_at', 'client', 'service', 'authenticated']);
export const OBSERVED_CLIENT_KEYS = Object.freeze(['url', 'source_commit', 'built_at']);
export const OBSERVED_SERVICE_KEYS = Object.freeze(['url', 'service_commit', 'image_digest']);
// The agent endpoint's own field names are kept verbatim: `agent_commit` and
// `agent_image_digest` are what `GET <agent_url>/chat/health` reports, and `url` is the
// endpoint the gate read.
export const OBSERVED_AGENT_KEYS = Object.freeze(['url', 'agent_commit', 'agent_image_digest']);
const AGENT_IMAGE_DIGEST = /^sha256:[0-9a-f]{64}$/;
// #193: the Service release publishes exactly these four assets. The set is frozen here
// (and in the Service and Infra slices) so the gate cannot accept a release that renamed,
// dropped or added a consumed name; an extra legacy asset is ignored, which is what keeps
// a pre-change five-asset release gated during the transition.
export const SERVICE_RELEASE_ASSET_NAMES = Object.freeze([
  'pre-sign-up.zip',
  'post-confirmation.zip',
  'runtime-policy.json',
  'service-schema.json',
]);
export const SERVICE_ARTIFACTS_PREFIX = 'service-artifacts-';

function requireNonNegativeSafeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
  return value;
}

function requireTimestamp(value, label) {
  if (!Number.isFinite(Date.parse(requireString(value, label)))) throw new Error(`${label} must be an ISO timestamp`);
  return value;
}

async function fetchJson(fetcher, url, label) {
  let response;
  try {
    response = await fetcher(url, {
      headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new Error(`${label} could not be read from ${url} (${error.message})`, { cause: error });
  }
  if (!response.ok) throw new Error(`${label} returned HTTP ${response.status} from ${url}`);
  return parseStrictJson(Buffer.from(await response.arrayBuffer()));
}

// Read only the live identities the gate is allowed to trust: the Client's
// `build-metadata.json` (schema 3: component, source_commit, client_version, built_at), the
// Service's `/health` (status ok, service_commit, image_digest, minimum_client_version) and,
// when the dispatch names the pair, the agent's `/chat/health` (status ok, agent_commit,
// agent_image_digest). Nothing here reads a repository file that describes the deployment.
//
// `expected` carries the dispatch expectation; a null member means "not supplied" and
// that member is not compared. A mismatch throws with both values and labels which is
// which, because the operator's next action depends on it. The supported-Client floor
// is compared against the committed `minimum-supported-client.json`; a disagreement is
// a refusal that tells the operator to sync that file, never an automatic choice of the
// oldest version.
//
// #416: `input.agentUrl`, `expected.agent_commit` and `expected.agent_image_digest` are one
// member of the dispatch, so they are supplied whole or not at all. A partial triple is
// refused here instead of being read as "no agent": a gate that silently dropped half the pair
// would name a Service revision and call it qualified.
export async function collectDeploymentEvidence(input, expected = {}, fetcher = fetch) {
  const clientUrl = requireHttpsUrl(input.clientUrl, 'E2E_CLIENT_URL');
  const serviceUrl = requireHttpsUrl(input.serviceUrl, 'E2E_SERVICE_URL');
  const agentUrl = input.agentUrl ? requireHttpsUrl(input.agentUrl, 'AGENT_URL') : null;
  const expectedAgentCommit = expected?.agent_commit ?? null;
  const expectedAgentImageDigest = expected?.agent_image_digest ?? null;
  const agentValues = [
    ['agent_url', agentUrl],
    ['expected_agent_commit', expectedAgentCommit],
    ['expected_agent_image_digest', expectedAgentImageDigest],
  ];
  const suppliedAgentValues = agentValues.filter(([, value]) => value !== null);
  if (suppliedAgentValues.length > 0 && suppliedAgentValues.length < agentValues.length) {
    const missing = agentValues.filter(([, value]) => value === null).map(([name]) => name);
    throw new Error(`Agent identity requires agent_url, expected_agent_commit and expected_agent_image_digest together; missing ${missing.join(', ')}`);
  }
  const namesAgent = suppliedAgentValues.length === agentValues.length;
  const cacheBuster = encodeURIComponent(input.runId ?? Date.now().toString());
  const clientMetadataUrl = new URL('/build-metadata.json', `${clientUrl}/`);
  clientMetadataUrl.searchParams.set('gate', cacheBuster);

  const reads = [
    fetchJson(fetcher, clientMetadataUrl, 'Client build metadata'),
    fetchJson(fetcher, new URL('/health', `${serviceUrl}/`), 'Service health'),
  ];
  if (namesAgent) reads.push(fetchJson(fetcher, new URL('/chat/health', `${agentUrl}/`), 'Agent chat health'));
  const [clientMetadata, serviceHealth, agentHealth] = await Promise.all(reads);

  if (clientMetadata.component !== 'AnyWear-Client') {
    throw new Error(`Client build metadata component is ${JSON.stringify(clientMetadata.component)}, expected "AnyWear-Client" (${clientUrl}/build-metadata.json)`);
  }
  if (clientMetadata.schema_version !== 3) {
    throw new Error(`Deployed Client build metadata schema_version is ${JSON.stringify(clientMetadata.schema_version)}, expected 3`);
  }
  const clientCommit = requireCommit(clientMetadata.source_commit, 'Deployed Client source_commit');
  const clientVersion = requireNonNegativeSafeInteger(clientMetadata.client_version, 'Deployed Client client_version');
  const builtAt = requireTimestamp(clientMetadata.built_at, 'Deployed Client built_at');
  if (serviceHealth.status !== 'ok') {
    throw new Error(`Deployed Service /health status is ${JSON.stringify(serviceHealth.status)}, expected "ok" (${serviceUrl}/health)`);
  }
  const serviceCommit = requireCommit(serviceHealth.service_commit, 'Deployed Service service_commit');
  const serviceImageDigest = requireImageDigest(serviceHealth.image_digest);
  const minimumClientVersion = requireNonNegativeSafeInteger(serviceHealth.minimum_client_version, 'Deployed Service minimum_client_version');

  const expectedService = expected?.service_commit ?? null;
  const expectedClient = expected?.client_commit ?? null;
  if (expectedService !== null && requireCommit(expectedService, 'Expected Service commit') !== serviceCommit) {
    throw new Error(`Deployed Service service_commit mismatch at ${serviceUrl}/health: expected ${expectedService} (dispatch input), observed ${serviceCommit} (live)`);
  }
  if (expectedClient !== null && requireCommit(expectedClient, 'Expected Client commit') !== clientCommit) {
    throw new Error(`Deployed Client source_commit mismatch at ${clientUrl}/build-metadata.json: expected ${expectedClient} (dispatch input), observed ${clientCommit} (live)`);
  }

  // #416: the pair's agent half. The read is the same shape as the other two, and the two
  // expectations are compared one at a time so the refusal names which value moved and keeps
  // the Service revision it serves in the message.
  let agent = null;
  if (namesAgent) {
    if (agentHealth.status !== 'ok') {
      throw new Error(`Deployed agent /chat/health status is ${JSON.stringify(agentHealth.status)}, expected "ok" (${agentUrl}/chat/health)`);
    }
    const agentCommit = requireCommit(agentHealth.agent_commit, 'Deployed agent agent_commit');
    const agentImageDigest = requireMatch(agentHealth.agent_image_digest, AGENT_IMAGE_DIGEST, 'Deployed agent agent_image_digest');
    if (requireCommit(expectedAgentCommit, 'Expected agent commit') !== agentCommit) {
      throw new Error(`Deployed agent agent_commit mismatch at ${agentUrl}/chat/health: expected ${expectedAgentCommit} (dispatch input), observed ${agentCommit} (live); the Service revision is ${serviceCommit}`);
    }
    if (requireMatch(expectedAgentImageDigest, AGENT_IMAGE_DIGEST, 'Expected agent image digest') !== agentImageDigest) {
      throw new Error(`Deployed agent agent_image_digest mismatch at ${agentUrl}/chat/health: expected ${expectedAgentImageDigest} (dispatch input), observed ${agentImageDigest} (live) for Service ${serviceCommit} + agent ${agentCommit}`);
    }
    agent = { url: agentUrl, agent_commit: agentCommit, agent_image_digest: agentImageDigest };
  }

  const floor = input.minimumSupportedClient ?? readMinimumSupportedClient();
  assertLiveClientFloor({ clientVersion, minimumClientVersion }, floor);

  return {
    client: { url: clientUrl, source_commit: clientCommit, built_at: builtAt },
    service: { url: serviceUrl, service_commit: serviceCommit, image_digest: serviceImageDigest },
    ...(agent ? { agent } : {}),
    client_version: clientVersion,
    minimum_client_version: minimumClientVersion,
  };
}

export const serviceArtifactsTag = (serviceSha) => `${SERVICE_ARTIFACTS_PREFIX}${requireCommit(serviceSha, 'Service commit')}`;

// One observation, exactly the shape the run writes and the stability check re-reads.
// `authenticated: true` is a literal assertion that the observation was taken with the
// verified Beta principal; a run cannot claim an unauthenticated observation.
//
// #416: an observation is either the pair set (with `agent`) or the pre-change set (without
// it). A set that matches neither is refused with both, because the alternative — reading the
// nearest set — is how a half-named pair would pass as a service-only run.
function observationMemberSet(observation, label) {
  if (!observation || typeof observation !== 'object' || Array.isArray(observation)) {
    throw new Error(`${label} must be an object`);
  }
  const members = Object.keys(observation);
  const matches = (keys) => members.length === keys.length && keys.every((key) => Object.hasOwn(observation, key));
  if (matches(OBSERVATION_KEYS)) return OBSERVATION_KEYS;
  if (matches(PRE_CHANGE_OBSERVATION_KEYS)) return PRE_CHANGE_OBSERVATION_KEYS;
  throw new Error(`${label} members ${JSON.stringify(members)} match neither the pair set ${JSON.stringify([...OBSERVATION_KEYS])} nor the pre-change set ${JSON.stringify([...PRE_CHANGE_OBSERVATION_KEYS])}`);
}

export function validateObservation(observation, label = 'observation') {
  const members = observationMemberSet(observation, label);
  requireTimestamp(observation.collected_at, `${label}.collected_at`);
  exactKeys(observation.client, [...OBSERVED_CLIENT_KEYS], `${label} client`);
  requireHttpsUrl(observation.client.url, `${label} client.url`);
  requireCommit(observation.client.source_commit, `${label} client.source_commit`);
  requireTimestamp(observation.client.built_at, `${label} client.built_at`);
  exactKeys(observation.service, [...OBSERVED_SERVICE_KEYS], `${label} service`);
  requireHttpsUrl(observation.service.url, `${label} service.url`);
  requireCommit(observation.service.service_commit, `${label} service.service_commit`);
  requireImageDigest(observation.service.image_digest);
  if (members === OBSERVATION_KEYS) {
    exactKeys(observation.agent, [...OBSERVED_AGENT_KEYS], `${label} agent`);
    requireHttpsUrl(observation.agent.url, `${label} agent.url`);
    requireCommit(observation.agent.agent_commit, `${label} agent.agent_commit`);
    requireMatch(observation.agent.agent_image_digest, AGENT_IMAGE_DIGEST, `${label} agent.agent_image_digest`);
  }

  if (observation.authenticated !== true) {
    throw new Error(`${label} must state authenticated: true; the observation is taken with the verified Beta principal`);
  }
  return observation;
}

// The observed identity must be equal before and after the suite: the Client the run is
// testing and the Service it is testing against, plus — #416 — the agent revision the pair
// names. A deployment that replaces any of them during the suite is a first-class mismatch,
// and the gate's own re-read is what makes the run red instead of attributing a platform
// replacement to the product. A pair that gains or loses its `agent` member between the two
// reads is the same mismatch.
export function assertStableObservation(before, after) {
  validateObservation(before, 'initial observation');
  validateObservation(after, 'final observation');
  assertEqual(before.client, after.client, 'Deployed Client identity');
  assertEqual(before.service, after.service, 'Deployed Service identity');
  assertEqual(before.agent, after.agent, 'Deployed agent identity');
  return true;
}
