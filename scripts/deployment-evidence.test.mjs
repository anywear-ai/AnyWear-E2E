import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OBSERVATION_KEYS,
  OBSERVED_AGENT_KEYS,
  PRE_CHANGE_OBSERVATION_KEYS,
  SERVICE_RELEASE_ASSET_NAMES,
  assertStableObservation,
  collectDeploymentEvidence,
  serviceArtifactsTag,
  validateObservation,
} from './deployment-evidence.mjs';
import { readMinimumSupportedClient } from './minimum-supported-client.mjs';

// #358: the gate's deployment-evidence core, moved out of the deleted qualification ledger.
// These cases hold the two things the gate still reads from the live system - the Client and
// Service identities, and the committed Client floor - plus the before/after stability check
// and the frozen Service release identity. Nothing here executes a deployed scenario, reads
// AWS or writes a record.
//
// #416: the qualification pair adds the agent as a live member. These cases hold the agent
// read, both mismatch directions, the two exact observation member sets, and the pair's
// before/after stability.

const floor = readMinimumSupportedClient();
const sha = (letter) => letter.repeat(40);
const image = `sha256:${'c'.repeat(64)}`;
const agentImage = `sha256:${'d'.repeat(64)}`;
const AGENT_URL = 'https://agent123.cloudfront.net';

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status });

function liveFetcher({ client, service, agent }) {
  return async (url) => {
    if (url.pathname === '/build-metadata.json') return jsonResponse(client);
    if (url.pathname === '/chat/health') {
      if (agent === undefined) throw new Error(`the gate must not read ${url} when the dispatch names no agent`);
      return jsonResponse(agent);
    }
    return jsonResponse(service);
  };
}

const liveClient = (overrides = {}) => ({
  component: 'AnyWear-Client',
  schema_version: 3,
  source_commit: sha('a'),
  client_version: floor.version,
  built_at: '2026-10-07T00:00:00.000Z',
  ...overrides,
});
const liveService = (overrides = {}) => ({
  status: 'ok',
  service_commit: sha('b'),
  image_digest: image,
  minimum_client_version: floor.version,
  ...overrides,
});
const liveAgent = (overrides = {}) => ({
  status: 'ok',
  agent_commit: sha('c'),
  agent_image_digest: agentImage,
  ...overrides,
});
const collect = (client = liveClient(), service = liveService(), expected = {}, minimumSupportedClient = floor) =>
  collectDeploymentEvidence({
    clientUrl: 'https://client123.cloudfront.net',
    serviceUrl: 'https://api123.cloudfront.net',
    runId: '123',
    minimumSupportedClient,
  }, expected, liveFetcher({ client, service }));

// #416: the same live read with the agent triple the dispatch supplies. The default expectation
// is the live agent's own identity, so a case only states the member it moves.
const pairExpectation = (agent = liveAgent()) => ({
  service_commit: sha('b'),
  agent_commit: agent.agent_commit,
  agent_image_digest: agent.agent_image_digest,
});
const collectPair = ({
  client = liveClient(), service = liveService(), agent = liveAgent(), expected = pairExpectation(agent), fetcher,
} = {}) => collectDeploymentEvidence({
  clientUrl: 'https://client123.cloudfront.net',
  serviceUrl: 'https://api123.cloudfront.net',
  agentUrl: AGENT_URL,
  runId: '123',
  minimumSupportedClient: floor,
}, expected, fetcher ?? liveFetcher({ client, service, agent }));

// One observation of the live tuple, in the shape `collect-deployment-evidence.mjs` writes.
// It carries no `platform` member: #358 removed the full-resource snapshot with the ledger.
// #416: `agent` is present only when the run named the pair; the default is the pre-change set.
const agentIdentity = (overrides = {}) => ({
  url: AGENT_URL,
  agent_commit: sha('c'),
  agent_image_digest: agentImage,
  ...overrides,
});
function observation({
  collectedAt = '2026-10-08T00:00:00.000Z', clientSha = sha('a'), serviceSha = sha('b'), digest = image, agent = null,
} = {}) {
  return {
    collected_at: collectedAt,
    client: { url: 'https://client123.cloudfront.net', source_commit: clientSha, built_at: '2026-10-07T00:00:00.000Z' },
    service: { url: 'https://api123.cloudfront.net', service_commit: serviceSha, image_digest: digest },
    ...(agent ? { agent } : {}),
    authenticated: true,
  };
}

test('collects only the live identities and the committed floor', async () => {
  const collected = await collect(liveClient({ client_version: floor.version + 4 }));
  assert.deepEqual(collected.client, {
    url: 'https://client123.cloudfront.net',
    source_commit: sha('a'),
    built_at: '2026-10-07T00:00:00.000Z',
  });
  assert.deepEqual(collected.service, {
    url: 'https://api123.cloudfront.net',
    service_commit: sha('b'),
    image_digest: image,
  });
  assert.equal(collected.client_version, floor.version + 4);
  assert.equal(collected.minimum_client_version, floor.version);
  // #416: a dispatch that names no agent reads none and states no `agent` member.
  assert.equal(Object.hasOwn(collected, 'agent'), false, 'a pre-change read must not invent an agent member');
  await assert.doesNotReject(collect(liveClient(), liveService(), {
    service_commit: sha('b'),
    client_commit: sha('a'),
  }));
});

test('collects the agent member when the dispatch names the pair and the live identity matches', async () => {
  const collected = await collectPair();
  assert.deepEqual(collected.agent, {
    url: AGENT_URL,
    agent_commit: sha('c'),
    agent_image_digest: agentImage,
  });
  // The pair is one read: the Service revision the agent serves is stated beside it.
  assert.equal(collected.service.service_commit, sha('b'));
  assert.deepEqual(Object.keys(collected.agent), [...OBSERVED_AGENT_KEYS]);
});

test('refuses a live identity that differs from the dispatch expectation and names both values', async () => {
  const expectedService = sha('f');
  await assert.rejects(collect(liveClient(), liveService(), { service_commit: expectedService }),
    new RegExp(`Deployed Service service_commit mismatch[^\\n]*expected ${expectedService} \\(dispatch input\\), observed ${sha('b')} \\(live\\)`));
  const expectedClient = sha('f');
  await assert.rejects(collect(liveClient(), liveService(), { client_commit: expectedClient }),
    new RegExp(`Deployed Client source_commit mismatch[^\\n]*expected ${expectedClient} \\(dispatch input\\), observed ${sha('a')} \\(live\\)`));
});

// #416 §5: the agent side has both refusal directions, each naming the expected value, the live
// value and the Service revision the agent serves.
test('refuses a live agent identity that differs from the dispatch expectation in both directions', async () => {
  const expectedCommit = sha('f');
  const expectedDigest = `sha256:${'f'.repeat(64)}`;
  await assert.rejects(collectPair({
    expected: { service_commit: sha('b'), agent_commit: expectedCommit, agent_image_digest: agentImage },
  }), {
    message: `Deployed agent agent_commit mismatch at ${AGENT_URL}/chat/health: expected ${expectedCommit} (dispatch input), observed ${sha('c')} (live); the Service revision is ${sha('b')}`,
  });
  await assert.rejects(collectPair({
    expected: { service_commit: sha('b'), agent_commit: sha('c'), agent_image_digest: expectedDigest },
  }), {
    message: `Deployed agent agent_image_digest mismatch at ${AGENT_URL}/chat/health: expected ${expectedDigest} (dispatch input), observed ${agentImage} (live) for Service ${sha('b')} + agent ${sha('c')}`,
  });
});

// #416: an unreadable agent, a non-`ok` body and a malformed identity all refuse; none of them
// degrades to "no agent".
test('refuses an agent endpoint that cannot be read or does not state a valid identity', async () => {
  const failingFetcher = (status) => async (url) => {
    if (url.pathname === '/chat/health') return new Response('{"error":"unavailable"}', { status });
    return liveFetcher({ client: liveClient(), service: liveService(), agent: liveAgent() })(url);
  };
  await assert.rejects(collectPair({ fetcher: failingFetcher(503) }), {
    message: `Agent chat health returned HTTP 503 from ${AGENT_URL}/chat/health`,
  });
  await assert.rejects(collectPair({ agent: liveAgent({ status: 'degraded' }) }), {
    message: `Deployed agent /chat/health status is "degraded", expected "ok" (${AGENT_URL}/chat/health)`,
  });
  await assert.rejects(collectPair({ agent: liveAgent({ agent_commit: 'main' }) }),
    /Deployed agent agent_commit is malformed/);
  await assert.rejects(collectPair({ agent: liveAgent({ agent_image_digest: 'sha256:abc' }) }),
    /Deployed agent agent_image_digest is malformed/);
});

// #416: the three values are one dispatch member. A partial triple is refused before any live
// read instead of being read as an agent-free run.
test('refuses a partial agent triple instead of reading it as no agent', async () => {
  const input = {
    clientUrl: 'https://client123.cloudfront.net',
    serviceUrl: 'https://api123.cloudfront.net',
    runId: '123',
    minimumSupportedClient: floor,
  };
  const noReads = async () => { throw new Error('a partial agent triple must be refused before any live read'); };
  await assert.rejects(collectDeploymentEvidence({ ...input, agentUrl: AGENT_URL }, {}, noReads), {
    message: 'Agent identity requires agent_url, expected_agent_commit and expected_agent_image_digest together; missing expected_agent_commit, expected_agent_image_digest',
  });
  await assert.rejects(collectDeploymentEvidence(
    { ...input, agentUrl: AGENT_URL },
    { service_commit: sha('b'), agent_commit: sha('c') },
    noReads,
  ), {
    message: 'Agent identity requires agent_url, expected_agent_commit and expected_agent_image_digest together; missing expected_agent_image_digest',
  });
  await assert.rejects(collectDeploymentEvidence(
    input,
    { service_commit: sha('b'), agent_commit: sha('c'), agent_image_digest: agentImage },
    noReads,
  ), {
    message: 'Agent identity requires agent_url, expected_agent_commit and expected_agent_image_digest together; missing agent_url',
  });
});

test('refuses a live floor that disagrees with the committed file and tells the operator to sync it', async () => {
  const observed = floor.version + 1;
  await assert.rejects(collect(liveClient(), liveService({ minimum_client_version: observed })),
    new RegExp(`Deployed Service minimum_client_version ${observed} differs from minimum-supported-client\\.json version ${floor.version}[^\\n]*sync minimum-supported-client\\.json`));
  await assert.rejects(collect(liveClient({ client_version: 0 }), liveService({ minimum_client_version: 1 }), {}, { version: 1 }),
    /Deployed Client client_version 0 is below minimum-supported-client\.json version 1/);
  await assert.rejects(collect(liveClient({ schema_version: 2 })),
    /schema_version is 2, expected 3/);
  await assert.rejects(collect(liveClient({ component: 'Other' })),
    /Client build metadata component is "Other", expected "AnyWear-Client"/);
  await assert.rejects(collect(liveClient(), liveService({ status: 'down' })),
    /Deployed Service \/health status is "down", expected "ok"/);
  await assert.rejects(collect(liveClient(), liveService({ minimum_client_version: '0' })),
    /minimum_client_version must be a non-negative safe integer/);
  const { minimum_client_version: ignored, ...withoutFloor } = liveService();
  void ignored;
  await assert.rejects(collect(liveClient(), withoutFloor), /minimum_client_version must be a non-negative safe integer/);
});

test('refuses a floor file that still names a Client commit', async () => {
  // #256: the committed manifest states the reviewed floor version only. A leftover `sha`
  // from the deleted oldest-Client leg is refused by the exact-key check, never read as a
  // no-op that would leave a stale reference in the live path.
  await assert.rejects(collect(liveClient(), liveService(), {}, { version: floor.version, sha: sha('a') }),
    /minimum-supported-client\.json\.sha is unknown/);
});

// #416: the observation has exactly two accepted member sets - the pair set (with `agent`) and
// the pre-change set (without it). A set that is neither is refused with both, not read as the
// nearest set.
test('accepts exactly the pair or the pre-change observation member sets', () => {
  assert.deepEqual([...OBSERVATION_KEYS], ['collected_at', 'client', 'service', 'agent', 'authenticated']);
  assert.deepEqual([...PRE_CHANGE_OBSERVATION_KEYS], ['collected_at', 'client', 'service', 'authenticated']);
  assert.deepEqual([...OBSERVED_AGENT_KEYS], ['url', 'agent_commit', 'agent_image_digest']);
  for (const members of [OBSERVATION_KEYS, PRE_CHANGE_OBSERVATION_KEYS, OBSERVED_AGENT_KEYS]) {
    assert.equal(Object.isFrozen(members), true, 'the member sets are frozen contracts');
  }
  assert.doesNotThrow(() => validateObservation(observation({ agent: agentIdentity() }), 'observation'));
  assert.doesNotThrow(() => validateObservation(observation(), 'observation'));

  const pair = () => observation({ agent: agentIdentity() });
  const withoutService = pair();
  delete withoutService.service;
  const withoutAuthenticated = pair();
  delete withoutAuthenticated.authenticated;
  const extraMember = pair();
  extraMember.schema_version = 1;
  const replacedAgent = pair();
  delete replacedAgent.agent;
  replacedAgent.revisions = { agent: sha('c') };
  const refused = {
    'a pair set missing a sibling': withoutService,
    'a pair set missing authenticated': withoutAuthenticated,
    'a pair set with an extra member': extraMember,
    'a five-member set that is not the pair set': replacedAgent,
    'the pre-change set with an extra member': { ...observation(), schema_version: 1 },
  };
  for (const [label, candidate] of Object.entries(refused)) {
    assert.throws(() => validateObservation(candidate, 'observation'), {
      message: `observation members ${JSON.stringify(Object.keys(candidate))} match neither the pair set ${JSON.stringify([...OBSERVATION_KEYS])} nor the pre-change set ${JSON.stringify([...PRE_CHANGE_OBSERVATION_KEYS])}`,
    }, label);
  }
});

test('requires a stable observation and refuses each changed identity by name', () => {
  const before = observation({ agent: agentIdentity() });
  const after = observation({ collectedAt: '2026-10-08T00:10:00.000Z', agent: agentIdentity() });
  assert.doesNotThrow(() => assertStableObservation(before, structuredClone(after)));
  // The pre-change pair keeps its own stable case: neither side carries an agent member.
  assert.doesNotThrow(() => assertStableObservation(observation(),
    observation({ collectedAt: '2026-10-08T00:10:00.000Z' })));
  for (const [label, mutate, pattern] of [
    ['client source', (o) => { o.client.source_commit = sha('f'); }, /Deployed Client identity mismatch/],
    ['service commit', (o) => { o.service.service_commit = sha('e'); }, /Deployed Service identity mismatch/],
    ['service image', (o) => { o.service.image_digest = `sha256:${'f'.repeat(64)}`; }, /Deployed Service identity mismatch/],
    ['agent commit', (o) => { o.agent.agent_commit = sha('f'); }, /Deployed agent identity mismatch/],
    ['agent image', (o) => { o.agent.agent_image_digest = `sha256:${'f'.repeat(64)}`; }, /Deployed agent identity mismatch/],
  ]) {
    const changed = structuredClone(after);
    mutate(changed);
    assert.throws(() => assertStableObservation(before, changed), pattern, label);
  }
  // A changed agent identity names both values, like the Client and Service comparisons.
  const changedAgent = structuredClone(after);
  changedAgent.agent.agent_commit = sha('f');
  assert.throws(() => assertStableObservation(before, changedAgent), (error) => {
    assert.match(error.message, /Deployed agent identity mismatch at <root>\.agent_commit/);
    assert.match(error.message, new RegExp(`expected "${sha('f')}"`));
    assert.match(error.message, new RegExp(`observed "${sha('c')}"`));
    return true;
  });
});

// #416: a pair that gains or loses its `agent` member between the two reads is the same
// mismatch as a changed identity, and it is refused rather than compared as an absent member.
test('refuses a before/after pair that gains or loses the agent member', () => {
  const pair = observation({ agent: agentIdentity() });
  const preChange = observation();
  for (const [label, before, after, shape] of [
    ['gained', preChange, pair, /^Deployed agent identity mismatch at <root>: expected \{"url".*\}, observed undefined$/],
    ['lost', pair, preChange, /^Deployed agent identity mismatch at <root>: expected undefined, observed \{"url".*\}$/],
  ]) {
    assert.throws(() => assertStableObservation(structuredClone(before), structuredClone(after)), (error) => {
      assert.match(error.message, shape, label);
      assert.match(error.message, new RegExp(sha('c')), label);
      return true;
    }, label);
  }
});

test('refuses an observation that is unauthenticated or wrongly shaped', () => {
  for (const [label, mutate, pattern] of [
    ['authenticated false', (o) => { o.authenticated = false; }, /must state authenticated: true/],
    ['authenticated string', (o) => { o.authenticated = 'true'; }, /must state authenticated: true/],
    ['unknown member', (o) => { o.schema_version = 1; }, /match neither the pair set/],
    ['retired platform member', (o) => { o.platform = { stacks: [] }; }, /match neither the pair set/],
    ['bad collected_at', (o) => { o.collected_at = 'yesterday'; }, /collected_at must be an ISO timestamp/],
    ['bad built_at', (o) => { o.client.built_at = 'sometime'; }, /client\.built_at must be an ISO timestamp/],
    ['plain-http url', (o) => { o.client.url = 'http://client123.cloudfront.net'; }, /client\.url must use HTTPS/],
    ['malformed image digest', (o) => { o.service.image_digest = 'sha256:abc'; }, /malformed/],
    ['missing service commit', (o) => { delete o.service.service_commit; }, /observation service\.service_commit is required/],
    ['plain-http agent url', (o) => { o.agent.url = 'http://agent123.cloudfront.net'; }, /agent\.url must use HTTPS/],
    ['malformed agent commit', (o) => { o.agent.agent_commit = 'main'; }, /observation agent\.agent_commit is malformed/],
    ['malformed agent digest', (o) => { o.agent.agent_image_digest = 'sha256:abc'; }, /observation agent\.agent_image_digest is malformed/],
    ['unknown agent member', (o) => { o.agent.agent_version = 1; }, /observation agent\.agent_version is unknown/],
  ]) {
    const candidate = observation({ agent: agentIdentity() });
    mutate(candidate);
    assert.throws(() => validateObservation(candidate, 'observation'), pattern, label);
  }
  assert.equal(validateObservation(observation(), 'observation').authenticated, true);
});

test('freezes the four Service release asset names and derives the release tag from the commit', () => {
  // #193: the gate accepts exactly the four released assets. The Service publishes these
  // names, the release read verifies each digest, and an extra legacy asset is ignored.
  assert.deepEqual([...SERVICE_RELEASE_ASSET_NAMES], [
    'pre-sign-up.zip',
    'post-confirmation.zip',
    'runtime-policy.json',
    'service-schema.json',
  ]);
  assert.equal(serviceArtifactsTag(sha('b')), `service-artifacts-${sha('b')}`);
  assert.throws(() => serviceArtifactsTag('main'), /malformed/);
});
