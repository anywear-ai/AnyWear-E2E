import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  cleanupSelectorObligations,
  clearSelectorEntries,
  markServiceCleanupCleared,
  mergeServiceCleanupSelector,
  parseServiceCleanupSelector,
  readServiceCleanupSelector,
  recordServiceCleanupPending,
  selectorCleanupBatches,
  selectorCleanupInputs,
  SERVICE_CLEANUP_SELECTOR_FILE,
  writeServiceCleanupSelector,
} from '../tests/support/service-cleanup-selector.ts';
import { manifestIdentities, reconcileAccounts, reconcileWindow } from './reconcile-accounts.mjs';

// Issue #566: the exact captured-subject Service-cleanup selector. This is a new
// E2E-local record, not an acknowledgement protocol: it names exact captured
// {runScope, sub, email} subjects, stays pending until the existing exact-owner bulk
// job returns a verified result, and is cleared only then. The seven regression
// scenarios below are the reviewed selector contract.

const NOW = Date.parse('2026-10-23T00:00:00.000Z');
const DAY = 24 * 60 * 60_000;
const HEAD_SHA = 'a'.repeat(40);
const E2E_REPOSITORY_ID = 1317091305;
const runIdentity = { runId: 900, attempt: 1 };
const stable = (slot = 0) => `e2e-beta-worker-${slot}-chromium@anywear.local`;
const scoped = (slot, suffix, runScope = '123456789-1-0123456789abcdef') =>
  `e2e-beta-${runScope}-${slot}-${suffix}@anywear.local`;
const subject = (n = 1) => `10000000-0000-4000-8000-00000000000${n}`;
const runScopeFor = (runId, attempt) => `${runId}-${attempt}-0123456789abcdef`;

function account(overrides = {}) {
  return {
    email: stable(0),
    mode: 'worker',
    status: 'deleted',
    subject: subject(1),
    createdAt: new Date(NOW - 2 * DAY).toISOString(),
    updatedAt: new Date(NOW - 2 * DAY + 60_000).toISOString(),
    ...overrides,
  };
}

function manifest(accounts, runId = 123, attempt = 1) {
  return {
    version: 1,
    runScope: runScopeFor(runId, attempt),
    config: { maxActiveAccounts: 2, maxNewAccountsPerRun: 6 },
    accounts,
  };
}

function selector(entries, runScope = runScopeFor(123, 1)) {
  return {
    version: 1,
    entries: entries.map((entry) => ({
      runScope: entry.runScope ?? runScope,
      sub: entry.sub ?? subject(1),
      email: entry.email ?? stable(0),
      state: entry.state ?? 'pending',
    })),
  };
}

function lifecycleArtifact({ id = 1, runId = 123, attempt = 1, manifestValue, selectorValue, createdAt = new Date(NOW - 2 * DAY).toISOString() }) {
  const entries = [
    { name: 'account-budget.json', size: 200, directory: false, symlink: false,
      bytes: Buffer.from(JSON.stringify(manifestValue ?? manifest([], runId, attempt))) },
    { name: SERVICE_CLEANUP_SELECTOR_FILE, size: 200, directory: false, symlink: false,
      bytes: Buffer.from(JSON.stringify(selectorValue ?? selector([], runScopeFor(runId, attempt)))) },
  ];
  return {
    entry: {
      id,
      name: `beta-account-lifecycle-${runId}-${attempt}`,
      expired: false,
      created_at: createdAt,
      digest: `sha256:${'b'.repeat(64)}`,
      workflow_run: {
        id: runId, head_branch: 'main', head_sha: HEAD_SHA,
        repository_id: E2E_REPOSITORY_ID, head_repository_id: E2E_REPOSITORY_ID,
      },
    },
    entries,
    run: { path: '.github/workflows/beta-e2e.yml', event: 'workflow_dispatch', head_branch: 'main', head_sha: HEAD_SHA },
  };
}

function reconcileArtifact({ id = 2, runId = 900, attempt = 2, selectorValue, createdAt = new Date(NOW - DAY).toISOString() }) {
  const entries = [
    { name: 'account-reconcile.json', size: 200, directory: false, symlink: false },
    { name: 'deployment-evidence.json', size: 200, directory: false, symlink: false },
    { name: SERVICE_CLEANUP_SELECTOR_FILE, size: 200, directory: false, symlink: false,
      bytes: Buffer.from(JSON.stringify(selectorValue)) },
  ];
  return {
    entry: {
      id,
      name: `beta-account-reconcile-${runId}-${attempt}`,
      expired: false,
      created_at: createdAt,
      digest: `sha256:${'c'.repeat(64)}`,
      workflow_run: {
        id: runId, head_branch: 'main', head_sha: HEAD_SHA,
        repository_id: E2E_REPOSITORY_ID, head_repository_id: E2E_REPOSITORY_ID,
      },
    },
    entries,
    run: { path: '.github/workflows/beta-e2e.yml', event: 'workflow_dispatch', head_branch: 'main', head_sha: HEAD_SHA },
  };
}

function harness({
  artifacts = [],
  cleanup = async () => ({ proof_status: 'verified', committed_result: { objects: 0, objectsMissing: 0 } }),
} = {}) {
  const byId = new Map(artifacts.map((artifact) => [artifact.entry.id, artifact]));
  const calls = [];
  return {
    calls,
    serviceCalls: () => calls.filter((call) => call.service),
    cognitoCalls: () => calls.filter((call) => call.get || call.delete || call.getUsername),
    io: {
      async listArtifacts() { return artifacts.map((artifact) => artifact.entry); },
      async readArtifact(artifact) {
        calls.push({ artifact: artifact.id });
        return byId.get(artifact.id).entries;
      },
      async getWorkflowRun(runId) {
        calls.push({ run: runId });
        return [...byId.values()].find((artifact) => artifact.entry.workflow_run.id === runId)?.run;
      },
      async lookupCreateUserEvents() { calls.push({ cloudtrail: true }); return []; },
      async getUser(email) { calls.push({ get: email }); throw userNotFound(); },
      async getUserByUsername(username) { calls.push({ getUsername: username }); throw userNotFound(); },
      async deleteUser(username) { calls.push({ delete: username }); },
      async runServiceCleanup(inputs, environment, options) {
        calls.push({ service: inputs, environment, options });
        return cleanup(inputs, environment, options);
      },
    },
  };
}

function userNotFound() {
  return Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' });
}

async function runReconcile(artifacts, cleanup) {
  const harnessed = harness({ artifacts, ...(cleanup ? { cleanup } : {}) });
  const logs = [];
  const outcome = await reconcileAccounts({
    io: harnessed.io,
    now: NOW,
    runIdentity,
    window: reconcileWindow(NOW),
    environment: {},
    log: (line) => logs.push(line),
  });
  return { ...outcome, harnessed, logs };
}

function exactUsers(inputs) {
  return JSON.parse(inputs.cleanup_json).users;
}

async function withSelectorFile(fn) {
  const directory = await mkdtemp(path.join(tmpdir(), 'issue-566-selector-'));
  const filePath = path.join(directory, SERVICE_CLEANUP_SELECTOR_FILE);
  try {
    return await fn(filePath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('the selector record is strict, exact and idempotent on capture', async () => {
  await withSelectorFile(async (filePath) => {
    const first = await recordServiceCleanupPending({ runScope: runScopeFor(123, 1), sub: subject(1), email: stable(0) }, { filePath });
    assert.deepEqual(first, selector([{ sub: subject(1), email: stable(0), state: 'pending' }], runScopeFor(123, 1)));
    // Recording the same exact subject again does not duplicate or reopen it.
    const again = await recordServiceCleanupPending({ runScope: runScopeFor(123, 1), sub: subject(1), email: stable(0) }, { filePath });
    assert.deepEqual(again, first);
    // A cleared subject is never reopened by another capture.
    await markServiceCleanupCleared(runScopeFor(123, 1), [{ sub: subject(1), email: stable(0) }], { filePath });
    const reopened = await recordServiceCleanupPending({ runScope: runScopeFor(123, 1), sub: subject(1), email: stable(0) }, { filePath });
    assert.equal(reopened.entries[0].state, 'cleared');
    // The same subject under another captured identity refuses instead of overwriting.
    await assert.rejects(recordServiceCleanupPending({
      runScope: runScopeFor(123, 1), sub: subject(1), email: stable(1),
    }, { filePath }), /different captured identity/);
    // The same address with a new subject is a distinct exact obligation.
    const reused = await recordServiceCleanupPending({ runScope: runScopeFor(123, 1), sub: subject(2), email: stable(0) }, { filePath });
    assert.equal(reused.entries.length, 2);
    assert.equal(reused.entries.find((entry) => entry.sub === subject(2)).state, 'pending');
    assert.equal(reused.entries.find((entry) => entry.sub === subject(1)).state, 'cleared');
  });
});

test('the selector parser rejects unknown, malformed, duplicate and over-bound records', () => {
  const valid = selector([{ sub: subject(1), email: stable(0) }]);
  assert.deepEqual(parseServiceCleanupSelector(valid), valid);
  for (const invalid of [
    null,
    {},
    { version: 2, entries: [] },
    { version: 1, entries: [], extra: true },
    { version: 1, entries: 'not-an-array' },
    { version: 1, entries: [{ ...valid.entries[0], extra: true }] },
    { version: 1, entries: [{ ...valid.entries[0], runScope: 'bad-scope' }] },
    { version: 1, entries: [{ ...valid.entries[0], sub: '10000000-0000-4000-8000-00000000000A' }] },
    { version: 1, entries: [{ ...valid.entries[0], email: 'someone@example.com' }] },
    { version: 1, entries: [{ ...valid.entries[0], state: 'open' }] },
    { version: 1, entries: [valid.entries[0], { ...valid.entries[0], email: stable(1) }] },
  ]) {
    assert.throws(() => parseServiceCleanupSelector(invalid), JSON.stringify(invalid));
  }
  // A per-run record holds at most fifty entries; the reconcile cumulative state is bounded higher.
  const fiftyOne = Array.from({ length: 51 }, (_, index) => ({
    runScope: runScopeFor(123, 1),
    sub: `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    email: stable(index % 8),
    state: 'pending',
  }));
  assert.throws(() => parseServiceCleanupSelector({ version: 1, entries: fiftyOne }), /unbounded/);
  assert.equal(parseServiceCleanupSelector({ version: 1, entries: fiftyOne }, { maxEntries: 5000 }).entries.length, 51);
});

test('selector batching dedupes subjects, keeps each request within eight unique emails, and uses exact inputs', () => {
  const entries = [
    ...Array.from({ length: 10 }, (_, index) => ({
      runScope: runScopeFor(123, 1),
      sub: `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      email: scoped(index % 8, String(index + 1).padStart(8, '0')),
      state: 'pending',
    })),
    // Same address, a second subject: must land in another batch, never the same request.
    { runScope: runScopeFor(123, 1), sub: `20000000-0000-4000-8000-000000000001`, email: scoped(0, '00000001'), state: 'pending' },
    { runScope: runScopeFor(123, 1), sub: subject(2), email: stable(1), state: 'cleared' },
  ];
  const record = { version: 1, entries };
  const batches = selectorCleanupBatches(record, { maxUsers: 8 });
  assert.ok(batches.some((batch) => batch.users.length === 8));
  assert.ok(batches.every((batch) => batch.users.length <= 8));
  for (const batch of batches) {
    assert.equal(new Set(batch.users.map((user) => user.sub)).size, batch.users.length);
    assert.equal(new Set(batch.users.map((user) => user.email)).size, batch.users.length);
    const inputs = selectorCleanupInputs(batch);
    assert.equal(inputs.action, 'cleanup');
    assert.equal(inputs.emails, '[]');
    assert.deepEqual(JSON.parse(inputs.cleanup_json), { runScope: batch.runScope, users: batch.users });
  }
  const all = batches.flatMap((batch) => batch.users.map((user) => `${user.sub}|${user.email}`));
  assert.equal(all.length, 11, 'every pending subject is cleaned exactly once');
  assert.equal(all.includes(`${subject(2)}|${stable(1)}`), false, 'a cleared entry is never sent');

  // Two subjects on one reused address are separated into different requests.
  const sameAddress = selectorCleanupBatches(selector([
    { sub: subject(1), email: stable(0) },
    { sub: subject(2), email: stable(0) },
  ]));
  assert.equal(sameAddress.length, 2);
  assert.deepEqual(sameAddress.map((batch) => batch.users.length), [1, 1]);
});

test('cleared states win in the merge and a subject cannot change captured identity', () => {
  const merged = mergeServiceCleanupSelector({
    captures: [{ runScope: runScopeFor(123, 1), sub: subject(1), email: stable(0) }],
    selectors: [
      selector([{ sub: subject(1), email: stable(0), state: 'pending' }]),
      selector([{ sub: subject(1), email: stable(0), state: 'cleared' }]),
    ],
  });
  assert.equal(merged.entries[0].state, 'cleared');
  assert.throws(() => mergeServiceCleanupSelector({
    captures: [{ runScope: runScopeFor(123, 1), sub: subject(1), email: stable(0) }],
    selectors: [selector([{ sub: subject(1), email: stable(1), state: 'pending' }])],
  }), /different captured identity/);
});

test('release before suite-end cleanup: a released/deleted subject still owes exact Service cleanup', async () => {
  // The account was released by its own teardown (status deleted) and no suite-end
  // cleanup ran. The selector entry is still pending and reconcile revisits it.
  const accountRecord = account({ status: 'deleted', subject: subject(1), email: stable(0) });
  const artifact = lifecycleArtifact({
    manifestValue: manifest([accountRecord]),
    selectorValue: selector([{ sub: subject(1), email: stable(0), state: 'pending' }]),
  });
  const outcome = await runReconcile([artifact]);
  assert.equal(outcome.identitySet.identities.length, 0, 'the deleted account stays out of the identity set');
  assert.equal(manifestIdentities([{ manifest: manifest([accountRecord]), artifact: { runId: 123, attempt: 1 } }]).length, 0,
    'the existing deleted-email reconcile filter is unchanged');
  assert.equal(outcome.selector.entries[0].state, 'cleared');
  assert.equal(outcome.harnessed.cognitoCalls().length, 0, 'the selector never reads or deletes an identity');
  const calls = outcome.harnessed.serviceCalls();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].service.action, 'cleanup');
  assert.deepEqual(exactUsers(calls[0].service), [{ sub: subject(1), email: stable(0) }]);
  assert.equal(JSON.parse(calls[0].service.cleanup_json).runScope, runScopeFor(123, 1));
});

test('skipped cleanup: a pending entry survives the skipped suite-end step and reconcile clears it', async () => {
  const pending = selector([{ sub: subject(1), email: stable(0), state: 'pending' }]);
  let markCalled = 0;
  const skipped = await cleanupSelectorObligations(pending, {
    runServiceCleanup: async () => false,
    markCleared: async () => { markCalled += 1; return 1; },
  });
  assert.deepEqual(skipped, { cleared: 0, remaining: 1, dispatched: false });
  assert.equal(markCalled, 0, 'a skipped dispatch clears nothing');

  const artifact = lifecycleArtifact({
    manifestValue: manifest([account({ status: 'deleted', subject: subject(1), email: stable(0) })]),
    selectorValue: pending,
  });
  const outcome = await runReconcile([artifact]);
  assert.equal(outcome.selector.entries[0].state, 'cleared');
  assert.equal(outcome.harnessed.serviceCalls().length, 1);
});

test('failed bulk job then successful reconcile: the obligation stays pending until the verified pass', async () => {
  const artifact = lifecycleArtifact({
    manifestValue: manifest([account({ status: 'deleted', subject: subject(1), email: stable(0) })]),
    selectorValue: selector([{ sub: subject(1), email: stable(0), state: 'pending' }]),
  });
  const failed = await runReconcile([artifact], async () => ({ proof_status: 'refused', committed_result: { objects: 1, objectsMissing: 0 } }));
  assert.equal(failed.selector.entries[0].state, 'pending');
  assert.equal(failed.harnessed.serviceCalls().length, 1);
  const noObjects = await runReconcile([artifact], async () => ({ proof_status: 'verified', committed_result: {} }));
  assert.equal(noObjects.selector.entries[0].state, 'pending', 'a verified result without object proof clears nothing');
  const recovered = await runReconcile([artifact]);
  assert.equal(recovered.selector.entries[0].state, 'cleared');
  assert.deepEqual(recovered.selector, selector([{ sub: subject(1), email: stable(0), state: 'cleared' }]));
});

test('email reuse with a different subject never clears or substitutes the other subject', () => {
  const record = selector([
    { sub: subject(1), email: stable(0), state: 'pending' },
    { sub: subject(2), email: stable(0), state: 'pending' },
  ]);
  const cleared = clearSelectorEntries(record, runScopeFor(123, 1), [{ sub: subject(1), email: stable(0) }]);
  assert.equal(cleared.cleared, 1);
  assert.equal(cleared.selector.entries.find((entry) => entry.sub === subject(1)).state, 'cleared');
  assert.equal(cleared.selector.entries.find((entry) => entry.sub === subject(2)).state, 'pending');
  // A mismatched email never clears the subject it names.
  const mismatch = clearSelectorEntries(record, runScopeFor(123, 1), [{ sub: subject(1), email: stable(1) }]);
  assert.equal(mismatch.cleared, 0);
  assert.deepEqual(mismatch.selector, record);
  // The two subjects on one address are separate requests and the second keeps its own state.
  const batches = selectorCleanupBatches(record);
  assert.equal(batches.length, 2);
  assert.deepEqual(batches.map((batch) => batch.users[0].sub), [subject(1), subject(2)]);
});

test('missing user rows: an exact selector subject is cleaned without a manifest account or live identity', async () => {
  // No manifest account names this subject and no live Cognito identity exists: the
  // Service-side user row may already be gone too. The selector still sends its exact
  // captured {runScope, sub, email} request to the existing bulk job.
  const artifact = lifecycleArtifact({
    manifestValue: manifest([]),
    selectorValue: selector([{ sub: subject(3), email: stable(2), state: 'pending' }]),
  });
  const outcome = await runReconcile([artifact]);
  assert.equal(outcome.identitySet.identities.length, 0);
  assert.equal(outcome.harnessed.cognitoCalls().length, 0);
  const calls = outcome.harnessed.serviceCalls();
  assert.equal(calls.length, 1);
  assert.deepEqual(exactUsers(calls[0].service), [{ sub: subject(3), email: stable(2) }]);
  assert.equal(outcome.selector.entries[0].state, 'cleared');
});

test('repeated reconciliation: a prior recorded clear is not cleaned again', async () => {
  const artifact = lifecycleArtifact({
    manifestValue: manifest([account({ status: 'deleted', subject: subject(1), email: stable(0) })]),
    selectorValue: selector([{ sub: subject(1), email: stable(0), state: 'pending' }]),
  });
  const first = await runReconcile([artifact]);
  assert.equal(first.selector.entries[0].state, 'cleared');
  const priorState = reconcileArtifact({ selectorValue: first.selector });
  const second = await runReconcile([artifact, priorState]);
  assert.equal(second.selector.entries[0].state, 'cleared');
  assert.equal(second.harnessed.serviceCalls().length, 0, 'the persisted cleared obligation is not sent again');
  assert.equal(second.harnessed.cognitoCalls().length, 0);
});

test('clearing happens only after the bulk job success is recorded', async () => {
  await withSelectorFile(async (filePath) => {
    await recordServiceCleanupPending({ runScope: runScopeFor(123, 1), sub: subject(1), email: stable(0) }, { filePath });
    const pending = await readServiceCleanupSelector(filePath);
    const order = [];
    const cleared = await cleanupSelectorObligations(pending, {
      runServiceCleanup: async () => { order.push('cleanup'); return true; },
      markCleared: async (runScope, users) => {
        order.push('clear');
        return await markServiceCleanupCleared(runScope, users, { filePath });
      },
    });
    assert.deepEqual(order, ['cleanup', 'clear']);
    assert.equal(cleared.cleared, 1);
    assert.equal(cleared.remaining, 0);
    assert.equal((await readServiceCleanupSelector(filePath)).entries[0].state, 'cleared');

    // A failed cleanup rejects before the clear and leaves the obligation pending.
    await recordServiceCleanupPending({ runScope: runScopeFor(123, 1), sub: subject(2), email: stable(1) }, { filePath });
    await assert.rejects(cleanupSelectorObligations(await readServiceCleanupSelector(filePath), {
      runServiceCleanup: async () => { throw new Error('bulk cleanup refused'); },
      markCleared: async () => { throw new Error('must not be reached'); },
    }), /bulk cleanup refused/);
    assert.equal((await readServiceCleanupSelector(filePath)).entries.find((entry) => entry.sub === subject(2)).state, 'pending');
  });
});

test('the selector state round-trips through its file and is written only by the exact record', async () => {
  await withSelectorFile(async (filePath) => {
    assert.deepEqual(await readServiceCleanupSelector(filePath), { version: 1, entries: [] });
    const record = selector([
      { sub: subject(1), email: stable(0), state: 'pending' },
      { sub: subject(2), email: stable(1), state: 'cleared' },
    ]);
    await writeServiceCleanupSelector(record, filePath);
    assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), record);
    assert.deepEqual(await readServiceCleanupSelector(filePath), record);
    // Clearing a subject from another run scope changes nothing.
    assert.equal(await markServiceCleanupCleared(runScopeFor(123, 2), [{ sub: subject(1), email: stable(0) }], { filePath }), 0);
    assert.equal((await readServiceCleanupSelector(filePath)).entries[0].state, 'pending');
  });
});

test('suite-end and reconcile both invoke the existing verified cleanup and never delete identities', async () => {
  const workerSource = await readFile(new URL('./cleanup-worker-accounts.mjs', import.meta.url), 'utf8');
  assert.match(workerSource, /cleanupSelectorObligations\(/);
  assert.match(workerSource, /markServiceCleanupCleared\(manifest\.runScope, clearedByIdentityRequest/);
  const reconcileSource = await readFile(new URL('./reconcile-accounts.mjs', import.meta.url), 'utf8');
  assert.match(reconcileSource, /selectorCleanupBatches\(selector\)/);
  assert.match(reconcileSource, /clearSelectorEntries\(selector, batch\.runScope, batch\.users\)/);
  assert.match(reconcileSource, /runServiceCleanup\(selectorCleanupInputs\(batch\)/);
  const workflow = await readFile(new URL('../.github/workflows/beta-e2e.yml', import.meta.url), 'utf8');
  assert.match(workflow, /test-results\/service-cleanup-selector\.json/);
  assert.match(workflow, /reconcile\/service-cleanup-selector\.json/);
});
