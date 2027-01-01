import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  DirectTeardown,
  RESOURCE_KINDS,
  SCHEMA_DELETE_ORDER,
  deleteRouteFor,
  retainsScope,
  schemaDeleteOrder,
  structuralOwnerKind,
} from '../tests/support/cleanup-operation.ts';
import { readAttemptBusinessCleanup } from '../tests/support/attempt-cleanup-registry.ts';
import { releaseWorkerLease } from '../tests/support/worker-cleanup.ts';
import {
  markAccountInUse,
  recordAccountSubject,
  releaseWorkerAccount,
  reserveAccount,
  retainAccount,
} from '../tests/support/account-budget.ts';

// Issue #566: ordinary owner DELETE/read-back and manifest accounting. The retired
// acknowledgement harness carried these assertions with server-operation setup; this suite
// drives the ordinary teardown alone, with no register, bind or acknowledge call.

const runScope = `123456789-1-${'a'.repeat(16)}`;
const email = 'e2e-beta-worker-0-chromium@anywear.local';
const subject = '10000000-0000-4000-8000-000000000001';
const serviceUrl = 'https://service.example.test';

function teardownOf({ deleteIo, readIo, archiveIo, testInfo = {} } = {}) {
  return new DirectTeardown({
    runScope,
    testScope: 'ordinary-teardown.spec.ts::scenario',
    retryIndex: 0,
    leaseId: 'lease-1',
    leaseGeneration: 1,
    expectedUsername: email,
    expectedEmail: email,
    serviceUrl,
    request: {},
    testInfo,
    ...(deleteIo ? { deleteIo } : {}),
    ...(readIo ? { readIo } : {}),
    ...(archiveIo ? { archiveIo } : {}),
  });
}

function recordingIo({ deletes = {}, reads = {}, archiveStatus = 204, readThrows } = {}) {
  const calls = [];
  return {
    calls,
    deleteIo: async (url) => {
      calls.push({ delete: url });
      const pathName = new URL(url).pathname;
      const status = deletes[pathName] ?? 204;
      if (status instanceof Error) throw status;
      return status;
    },
    archiveIo: async (url) => {
      calls.push({ archive: url });
      return archiveStatus;
    },
    readIo: async (url) => {
      calls.push({ read: url });
      if (readThrows) throw readThrows;
      const pathName = new URL(url).pathname;
      const value = reads[pathName] ?? { status: 404 };
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

test('ordinary teardown deletes captured refs in schema order and proves absence through owner read-back', async () => {
  const testInfo = {};
  const io = recordingIo({
    reads: {
      '/vto/base-photos': { status: 200, body: { photos: [] } },
    },
  });
  const teardown = teardownOf({ ...io, testInfo });
  teardown.capture('base_photo', 'photo-1');
  teardown.capture('wardrobe_item', 'item-1');
  teardown.capture('agent_conversation', 'conversation-1');
  teardown.capture('outfit_generation', 'generation-1');
  teardown.capture('outfit', 'outfit-1');

  const result = await teardown.finalize('passed', 'Bearer owner-token');
  assert.equal(result.product_result, 'passed');
  assert.equal(result.teardown_result, 'passed');
  assert.equal(result.scope_state, 'released');
  assert.equal(result.retention_reason, undefined);
  assert.equal(retainsScope(result.teardown_result), false);
  assert.deepEqual(result.evidence.map((entry) => [entry.ref.kind, entry.disposition]), [
    ['agent_conversation', 'removed'],
    ['outfit_generation', 'removed'],
    ['outfit', 'removed'],
    ['wardrobe_item', 'removed'],
    ['base_photo', 'removed'],
  ]);
  assert.deepEqual(io.calls.map((call) => Object.keys(call)[0] + ':' + (call.delete ?? call.archive ?? call.read)
    .replace(serviceUrl, '')), [
    'delete:/chat/threads/conversation-1',
    'delete:/vto/generations/generation-1',
    'delete:/outfits/outfit-1',
    'archive:/wardrobe/items/item-1/archive',
    'delete:/wardrobe/items/item-1',
    'delete:/vto/base-photos/photo-1',
    'read:/chat/threads/conversation-1',
    'read:/vto/generations/generation-1',
    'read:/outfits/outfit-1',
    'read:/wardrobe/items/item-1',
    'read:/vto/base-photos',
  ]);
  // The ordinary routes carry no retired machine-control path, and the archive precedes the
  // item's delete as the Storage Box flow requires.
  assert.equal(io.calls.some((call) => JSON.stringify(call).includes('cleanup-operations')), false);
  const declaration = readAttemptBusinessCleanup(testInfo);
  assert.deepEqual(declaration, { email, state: 'closed', teardownResult: 'passed' });
});

test('an already-absent resource counts as success', async () => {
  const testInfo = {};
  const io = recordingIo({
    deletes: { '/outfits/outfit-1': 404 },
    reads: { '/outfits/outfit-1': { status: 404 } },
  });
  const teardown = teardownOf({ ...io, testInfo });
  teardown.capture('outfit', 'outfit-1');
  const result = await teardown.finalize('passed', 'Bearer owner-token');
  assert.equal(result.teardown_result, 'passed');
  assert.equal(result.scope_state, 'released');
  assert.equal(result.evidence[0].disposition, 'already_absent');
  assert.equal(result.evidence[0].delete_status, 404);
  assert.equal(result.evidence[0].readback, 'absent');
  assert.deepEqual(readAttemptBusinessCleanup(testInfo), { email, state: 'closed', teardownResult: 'passed' });
});

test('a 5xx delete whose target is provably gone is absent_unattributed and passes', async () => {
  const io = recordingIo({ deletes: { '/outfits/outfit-1': 500 } });
  const teardown = teardownOf(io);
  teardown.capture('outfit', 'outfit-1');
  const result = await teardown.finalize('passed', 'Bearer owner-token');
  assert.equal(result.teardown_result, 'passed');
  assert.equal(result.evidence[0].disposition, 'absent_unattributed');
  assert.equal(result.evidence[0].delete_status, 500);
  assert.equal(result.evidence[0].readback, 'absent');
});

test('a resource that is still readable withholds the pass, and a mixed set is partial', async () => {
  const testInfo = {};
  const io = recordingIo({
    reads: {
      '/wardrobe/items/item-1': { status: 200, body: { id: 'item-1' } },
      '/wardrobe/items/item-2': { status: 404 },
    },
  });
  const teardown = teardownOf({ ...io, testInfo });
  teardown.capture('wardrobe_item', 'item-1');
  teardown.capture('wardrobe_item', 'item-2');
  const result = await teardown.finalize('failed', 'Bearer owner-token');
  assert.equal(result.product_result, 'failed', 'teardown never rewrites the product result');
  assert.equal(result.teardown_result, 'partial');
  assert.equal(result.scope_state, 'retained');
  assert.equal(retainsScope(result.teardown_result), true);
  assert.match(result.retention_reason, /^teardown partial; references 2: removed 1, already_absent 0, absent_unattributed 0, present 1, unverified 0; failing: wardrobe_item:item-1\(present\)$/);
  assert.deepEqual(readAttemptBusinessCleanup(testInfo), {
    email, state: 'closed', teardownResult: 'partial', reason: result.retention_reason,
  });

  // Every withholding reference fails the teardown, still without rewriting the product result.
  const allPresent = recordingIo({ reads: { '/outfits/outfit-1': { status: 200 } } });
  const failed = teardownOf(allPresent);
  failed.capture('outfit', 'outfit-1');
  const failedResult = await failed.finalize('passed', 'Bearer owner-token');
  assert.equal(failedResult.product_result, 'passed');
  assert.equal(failedResult.teardown_result, 'failed');
  assert.equal(failedResult.scope_state, 'retained');
  assert.match(failedResult.retention_reason, /outfit:outfit-1\(present\)/);
});

test('a read-back that throws is unverified and retains the scope', async () => {
  const io = recordingIo({ readThrows: new Error('read-back unavailable') });
  const teardown = teardownOf(io);
  teardown.capture('outfit', 'outfit-1');
  const result = await teardown.finalize('passed', 'Bearer owner-token');
  assert.equal(result.teardown_result, 'failed');
  assert.equal(result.scope_state, 'retained');
  assert.equal(result.evidence[0].disposition, 'unverified');
  assert.equal(result.evidence[0].readback, 'error');
  assert.match(result.retention_reason, /unverified 1/);
});

test('captured references without a bearer token retain with no request', async () => {
  const io = recordingIo();
  const teardown = teardownOf(io);
  teardown.capture('outfit', 'outfit-1');
  const result = await teardown.finalize('passed', undefined);
  assert.equal(result.teardown_result, 'failed');
  assert.equal(result.scope_state, 'retained');
  assert.equal(result.retention_reason, 'no_authorization');
  assert.equal(result.evidence[0].disposition, 'unverified');
  assert.equal(result.evidence[0].reason, 'no_authorization');
  assert.deepEqual(io.calls, []);
});

test('a captured object key with no ordinary route fails closed without a request', async () => {
  const io = recordingIo();
  const teardown = teardownOf(io);
  teardown.capture('object_key', 'wearable-items/object-1');
  const result = await teardown.finalize('passed', 'Bearer owner-token');
  assert.equal(result.teardown_result, 'failed');
  assert.equal(result.scope_state, 'retained');
  assert.equal(result.evidence[0].disposition, 'unverified');
  assert.equal(result.evidence[0].readback, 'error');
  assert.deepEqual(io.calls, []);
});

test('an attempt that captured nothing passes with no request', async () => {
  const testInfo = {};
  const io = recordingIo();
  const teardown = teardownOf({ ...io, testInfo });
  const result = await teardown.finalize('skipped', undefined);
  assert.equal(result.product_result, 'skipped');
  assert.equal(result.teardown_result, 'passed');
  assert.equal(result.scope_state, 'released');
  assert.deepEqual(result.evidence, []);
  assert.deepEqual(io.calls, []);
  assert.deepEqual(readAttemptBusinessCleanup(testInfo), { email, state: 'closed', teardownResult: 'passed' });
});

test('an Agent conversation is captured and owner-DELETEd with its absence read back', async () => {
  const testInfo = {};
  const io = recordingIo({
    deletes: { '/chat/threads/conversation-1': 200 },
    reads: { '/chat/threads/conversation-1': { status: 404 } },
  });
  const teardown = teardownOf({ ...io, testInfo });
  teardown.capture('agent_conversation', 'conversation-1');
  const result = await teardown.finalize('passed', 'Bearer owner-token');
  assert.equal(result.teardown_result, 'passed');
  assert.equal(result.scope_state, 'released');
  assert.equal(result.evidence[0].ref.kind, 'agent_conversation');
  assert.equal(result.evidence[0].ref.id, 'conversation-1');
  assert.equal(result.evidence[0].disposition, 'removed');
  assert.deepEqual(io.calls, [
    { delete: `${serviceUrl}/chat/threads/conversation-1` },
    { read: `${serviceUrl}/chat/threads/conversation-1` },
  ]);
});

test('finalize is idempotent per attempt and deletes and reads each ref only once', async () => {
  const io = recordingIo();
  const teardown = teardownOf(io);
  teardown.capture('outfit', 'outfit-1');
  const first = await teardown.finalize('passed', 'Bearer owner-token');
  const second = await teardown.finalize('passed', 'Bearer owner-token');
  const third = await teardown.finalize('failed', 'Bearer owner-token');
  assert.equal(first, second);
  assert.equal(first, third);
  assert.equal(io.calls.filter((call) => call.delete).length, 1);
  assert.equal(io.calls.filter((call) => call.read).length, 1);
});

test('capture rejects malformed references and collapses duplicates', () => {
  const teardown = teardownOf();
  teardown.capture('outfit', 'outfit-1');
  teardown.capture('outfit', 'outfit-1');
  assert.equal(teardown.captured.length, 1);
  assert.throws(() => teardown.capture('unknown_kind', 'x'), /kind is invalid/);
  assert.throws(() => teardown.capture('outfit', ''), /id is malformed/);
  assert.equal(teardown.captured.length, 1);
  assert.deepEqual(RESOURCE_KINDS, [
    'agent_conversation', 'wardrobe_item', 'outfit', 'outfit_generation', 'base_photo', 'object_key',
  ]);
});

test('the delete routes and schema order cover every kind and keep the parent ordering', () => {
  assert.equal(deleteRouteFor({ kind: 'agent_conversation', id: 'c' }), '/chat/threads/c');
  assert.equal(deleteRouteFor({ kind: 'wardrobe_item', id: 'w' }), '/wardrobe/items/w');
  assert.equal(deleteRouteFor({ kind: 'outfit', id: 'o' }), '/outfits/o');
  assert.equal(deleteRouteFor({ kind: 'outfit_generation', id: 'g' }), '/vto/generations/g');
  assert.equal(deleteRouteFor({ kind: 'base_photo', id: 'p' }), '/vto/base-photos/p');
  assert.equal(deleteRouteFor({ kind: 'object_key', id: 'k' }), undefined);
  assert.equal(new Set(SCHEMA_DELETE_ORDER).size, RESOURCE_KINDS.length);
  assert.deepEqual(SCHEMA_DELETE_ORDER, [
    'agent_conversation', 'outfit_generation', 'outfit', 'wardrobe_item', 'base_photo', 'object_key',
  ]);
  assert.deepEqual(schemaDeleteOrder([
    { kind: 'base_photo', id: 'p' },
    { kind: 'outfit_generation', id: 'g' },
    { kind: 'outfit', id: 'o' },
  ]).map((ref) => ref.kind), ['outfit_generation', 'outfit', 'base_photo']);
  assert.equal(structuralOwnerKind('outfit_generation'), 'outfit');
  assert.equal(structuralOwnerKind('wardrobe_item'), undefined);
});

test('a many-reference retention reason is deterministic and bounded', async () => {
  const refs = Array.from({ length: 20 }, (_, index) => `item-${String(index).padStart(3, '0')}`);
  const run = async () => {
    const io = recordingIo({
      reads: Object.fromEntries(refs.map((id) => [`/wardrobe/items/${id}`, { status: 200 }])),
    });
    const teardown = teardownOf(io);
    for (const id of refs) teardown.capture('wardrobe_item', id);
    const result = await teardown.finalize('passed', 'Bearer owner-token');
    assert.equal(result.teardown_result, 'failed');
    assert.ok(Buffer.byteLength(result.retention_reason, 'utf8') <= 512);
    assert.match(result.retention_reason, /\+\d+ more$/);
    return result.retention_reason;
  };
  assert.equal(await run(), await run());
});

// ---------------------------------------------------------------------------------------------
// Manifest accounting: the teardown declaration drives the account-budget status `deleted`
// or `retained`, and only a deleted record returns its pool address.
// ---------------------------------------------------------------------------------------------

const LEDGER_ENVIRONMENT = ['E2E_ACCOUNT_BUDGET_PATH', 'E2E_ACCOUNT_RUN_SCOPE', 'E2E_WORKERS',
  'E2E_MAX_ACTIVE_ACCOUNTS', 'E2E_MAX_NEW_ACCOUNTS_PER_RUN'];

async function withLedger(fn) {
  const directory = await mkdtemp(path.join(tmpdir(), 'issue-566-teardown-'));
  const budgetPath = path.join(directory, 'account-budget.json');
  const saved = LEDGER_ENVIRONMENT.map((name) => [name, process.env[name]]);
  try {
    process.env.E2E_ACCOUNT_BUDGET_PATH = budgetPath;
    process.env.E2E_ACCOUNT_RUN_SCOPE = runScope;
    process.env.E2E_WORKERS = '1';
    process.env.E2E_MAX_ACTIVE_ACCOUNTS = '1';
    process.env.E2E_MAX_NEW_ACCOUNTS_PER_RUN = '2';
    await writeFile(budgetPath, `${JSON.stringify({
      version: 1,
      runScope,
      config: { maxActiveAccounts: 1, maxNewAccountsPerRun: 2 },
      accounts: [],
    }, null, 2)}\n`);
    return await fn(budgetPath);
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
}

function identityIo() {
  const calls = [];
  let live = true;
  return {
    calls,
    getUserCalls: 0,
    async getUser() {
      calls.push({ getUser: true });
      this.getUserCalls += 1;
      if (!live) throw Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' });
      return { Username: subject, UserAttributes: [{ Name: 'email', Value: email }, { Name: 'sub', Value: subject }] };
    },
    async deleteUser(username) {
      calls.push({ deleteUser: username });
      live = false;
    },
    releaseWorkerAccount,
    retainWorkerAccount: retainAccount,
  };
}

function workerAttempt(businessCleanup) {
  return { email, subject, reserved: true, provisioned: true, businessCleanup };
}

test('a passed teardown records deleted in the manifest and returns the address to the pool', async () => {
  await withLedger(async (budgetPath) => {
    const generation = 'generation-1';
    await reserveAccount(email, 'worker', generation);
    await markAccountInUse(email);
    await recordAccountSubject(email, subject);

    const testInfo = {};
    const io = recordingIo();
    const teardown = teardownOf({ ...io, testInfo });
    teardown.capture('outfit', 'outfit-1');
    const result = await teardown.finalize('passed', 'Bearer owner-token');
    assert.equal(result.scope_state, 'released');

    const identity = identityIo();
    const disposition = await releaseWorkerLease(
      workerAttempt(readAttemptBusinessCleanup(testInfo)),
      identity,
    );
    assert.deepEqual(disposition, { email, scope: 'released', teardownResult: 'passed' });
    assert.deepEqual(identity.calls.filter((call) => call.getUser).length, 2);
    const manifest = JSON.parse(await readFile(budgetPath, 'utf8'));
    assert.equal(manifest.accounts[0].status, 'deleted');
    assert.equal(manifest.accounts[0].retainedReason, undefined);

    // `deleted` is the only status a fresh lease may supersede.
    await reserveAccount(email, 'worker', 'generation-2');
    const reused = JSON.parse(await readFile(budgetPath, 'utf8'));
    assert.equal(reused.accounts.at(-1).status, 'provisioning');
    assert.equal(reused.accounts.at(-1).leaseGeneration, 'generation-2');
  });
});

test('a partial teardown records retained with its reason and keeps the address out of the pool', async () => {
  await withLedger(async (budgetPath) => {
    await reserveAccount(email, 'worker', 'generation-1');
    await markAccountInUse(email);
    await recordAccountSubject(email, subject);
    const createdAt = JSON.parse(await readFile(budgetPath, 'utf8')).accounts[0].createdAt;

    const testInfo = {};
    const io = recordingIo({ reads: { '/wardrobe/items/item-1': { status: 200 } } });
    const teardown = teardownOf({ ...io, testInfo });
    teardown.capture('wardrobe_item', 'item-1');
    const result = await teardown.finalize('failed', 'Bearer owner-token');
    assert.equal(result.teardown_result, 'failed');
    assert.equal(result.scope_state, 'retained');

    // A failed business cleanup retains the identity before any Cognito call.
    const identity = identityIo();
    const disposition = await releaseWorkerLease(
      workerAttempt(readAttemptBusinessCleanup(testInfo)),
      identity,
    );
    assert.equal(disposition.scope, 'retained');
    assert.equal(disposition.teardownResult, 'failed');
    assert.equal(disposition.reason, `teardown: business cleanup failed; ${result.retention_reason}`);
    assert.deepEqual(identity.calls, []);

    const manifest = JSON.parse(await readFile(budgetPath, 'utf8'));
    assert.equal(manifest.accounts[0].status, 'retained');
    assert.equal(manifest.accounts[0].retainedReason, disposition.reason);
    assert.equal(manifest.accounts[0].reconcileBy, new Date(Date.parse(createdAt) + 24 * 60 * 60_000).toISOString());

    // The retained address stays blocked until reconcile reads its identity absent.
    await assert.rejects(reserveAccount(email, 'worker', 'generation-2'), /active lease/);
  });
});
