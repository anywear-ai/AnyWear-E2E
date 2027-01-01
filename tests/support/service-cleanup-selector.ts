import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseStrictJson } from '../../scripts/evidence-contract.mjs';
import { isCapturedBetaWorkerEmail } from './beta-address.ts';

/**
 * The exact captured-subject Service-cleanup selector (#566).
 *
 * This is a local E2E record, not an acknowledgement service. Each entry names one
 * exact captured `{runScope, sub, email}` subject and its Service-cleanup obligation:
 * `pending` until the existing exact-owner bulk cleanup job returns a verified
 * result, then `cleared`. The obligation is independent of account status, pool-slot
 * release and Cognito deletion: the selector never deletes an identity, never scans
 * a database and never authorizes a broad sweep.
 *
 * The run-level file lives beside the account manifest and is uploaded as a lifecycle
 * artifact. Reconcile writes the merged, cumulative state beside its record. The
 * record is emitted for review as:
 *
 *   { "version": 1, "entries": [
 *       { "runScope": "<run>-<attempt>-<sha16>", "sub": "<lowercase uuid>",
 *         "email": "<captured worker address>", "state": "pending" | "cleared" }
 *   ] }
 */

export const SERVICE_CLEANUP_SELECTOR_VERSION = 1;
export const SERVICE_CLEANUP_SELECTOR_FILE = 'service-cleanup-selector.json';
export const SERVICE_CLEANUP_SELECTOR_ENV = 'E2E_SERVICE_CLEANUP_SELECTOR_PATH';
export const SERVICE_CLEANUP_SELECTOR_BATCH_MAX = 8;
/** One run's manifest holds at most fifty accounts, so its selector holds at most fifty entries. */
export const RUN_SELECTOR_MAX_ENTRIES = 50;
/** The reconcile state is cumulative across the artifact lookback, so its bound is larger. */
export const RECONCILE_SELECTOR_MAX_ENTRIES = 5000;

const RUN_SCOPE = /^[1-9][0-9]{0,19}-[1-9][0-9]{0,5}-[a-f0-9]{16}$/;
const SUBJECT = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SELECTOR_ENTRY_KEYS = 'email,runScope,state,sub';

export type ServiceCleanupSelectorState = 'pending' | 'cleared';

export interface ServiceCleanupSelectorEntry {
  runScope: string;
  sub: string;
  email: string;
  state: ServiceCleanupSelectorState;
}

export interface ServiceCleanupSelector {
  version: 1;
  entries: ServiceCleanupSelectorEntry[];
}

export type ServiceCleanupSelectorUser = Pick<ServiceCleanupSelectorEntry, 'sub' | 'email'>;

export interface SelectorCleanupBatch {
  runScope: string;
  entries: ServiceCleanupSelectorEntry[];
  users: ServiceCleanupSelectorUser[];
}

export function emptyServiceCleanupSelector(): ServiceCleanupSelector {
  return { version: SERVICE_CLEANUP_SELECTOR_VERSION, entries: [] };
}

/** The run-level selector location, overrideable for tests. */
export function runSelectorPath(environment: NodeJS.ProcessEnv = process.env): string {
  return environment[SERVICE_CLEANUP_SELECTOR_ENV]
    ?? path.join(process.cwd(), 'test-results', SERVICE_CLEANUP_SELECTOR_FILE);
}

function assertSubject(subject: unknown): asserts subject is string {
  if (typeof subject !== 'string' || !SUBJECT.test(subject)) {
    throw new Error('Service cleanup selector subject must be a canonical lowercase captured subject');
  }
}

function assertEmail(email: unknown): asserts email is string {
  if (typeof email !== 'string' || !isCapturedBetaWorkerEmail(email)) {
    throw new Error('Service cleanup selector address is outside the captured Beta worker families');
  }
}

function assertRunScope(runScope: unknown): asserts runScope is string {
  if (typeof runScope !== 'string' || !RUN_SCOPE.test(runScope)) {
    throw new Error('Service cleanup selector run scope is invalid');
  }
}

/**
 * Strictly parse one selector record.
 *
 * The top level and every entry are closed shapes. A malformed entry, an unknown
 * field, an entry outside the captured Beta worker families, an invalid run scope,
 * a duplicate lowercase subject or an over-bound file refuses the whole record.
 */
export function parseServiceCleanupSelector(
  value: unknown,
  { maxEntries = RUN_SELECTOR_MAX_ENTRIES }: { maxEntries?: number } = {},
): ServiceCleanupSelector {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Service cleanup selector must be an object');
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== 'entries,version') {
    throw new Error('Service cleanup selector has an unknown or missing member');
  }
  if (record.version !== SERVICE_CLEANUP_SELECTOR_VERSION) {
    throw new Error('Service cleanup selector version is not 1');
  }
  if (!Array.isArray(record.entries) || record.entries.length > maxEntries) {
    throw new Error('Service cleanup selector entries are unbounded');
  }
  const entries: ServiceCleanupSelectorEntry[] = [];
  const subjects = new Set<string>();
  for (const raw of record.entries) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Service cleanup selector entry is malformed');
    }
    const entry = raw as Record<string, unknown>;
    if (Object.keys(entry).sort().join(',') !== SELECTOR_ENTRY_KEYS) {
      throw new Error('Service cleanup selector entry has an unknown or missing member');
    }
    assertRunScope(entry.runScope);
    assertSubject(entry.sub);
    assertEmail(entry.email);
    if (entry.state !== 'pending' && entry.state !== 'cleared') {
      throw new Error('Service cleanup selector state is not pending or cleared');
    }
    if (subjects.has(entry.sub)) {
      throw new Error('Service cleanup selector repeats a lowercase subject');
    }
    subjects.add(entry.sub);
    entries.push({ runScope: entry.runScope, sub: entry.sub, email: entry.email, state: entry.state });
  }
  return { version: SERVICE_CLEANUP_SELECTOR_VERSION, entries };
}

/** Read one selector record; a missing file is the empty record, never a failure. */
export async function readServiceCleanupSelector(
  filePath: string = runSelectorPath(),
  options: { maxEntries?: number } = {},
): Promise<ServiceCleanupSelector> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return emptyServiceCleanupSelector();
    throw error;
  }
  return parseServiceCleanupSelector(parseStrictJson(text), options);
}

async function acquireLock(lockPath: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  await mkdir(path.dirname(lockPath), { recursive: true });
  while (Date.now() < deadline) {
    try {
      const handle = await open(lockPath, 'wx');
      await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      await handle.close();
      return;
    } catch (error: unknown) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error;
      try {
        const lock = await stat(lockPath);
        if (Date.now() - lock.mtimeMs > 10 * 60_000) await rm(lockPath, { force: true });
      } catch (statError: unknown) {
        if (!(statError instanceof Error) || !('code' in statError) || statError.code !== 'ENOENT') throw statError;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`Timed out waiting for the service cleanup selector lock: ${lockPath}`);
}

/** Atomically write one validated selector record. */
export async function writeServiceCleanupSelector(
  selector: ServiceCleanupSelector,
  filePath: string = runSelectorPath(),
  options: { maxEntries?: number } = {},
): Promise<void> {
  const validated = parseServiceCleanupSelector(selector, options);
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(validated, null, 2)}\n`, { mode: 0o600 });
  await rename(temporaryPath, filePath);
}

/**
 * Read-modify-write one selector file under its lock. The callback returns the next
 * record; it is validated and written atomically.
 */
export async function updateServiceCleanupSelector(
  update: (selector: ServiceCleanupSelector) => ServiceCleanupSelector | Promise<ServiceCleanupSelector>,
  { filePath = runSelectorPath(), maxEntries = RUN_SELECTOR_MAX_ENTRIES }:
    { filePath?: string; maxEntries?: number } = {},
): Promise<ServiceCleanupSelector> {
  const lockPath = `${filePath}.lock`;
  await acquireLock(lockPath);
  try {
    const current = await readServiceCleanupSelector(filePath, { maxEntries });
    const next = parseServiceCleanupSelector(await update(current), { maxEntries });
    await writeServiceCleanupSelector(next, filePath, { maxEntries });
    return next;
  } finally {
    await rm(lockPath, { force: true });
  }
}

/**
 * Record one captured identity's outstanding Service cleanup.
 *
 * Called when the confirmed identity's subject is captured, before any provisioning
 * write. A pending or cleared entry for the same lowercase subject is left as it is
 * (a cleared subject is never reopened); a different email or run scope for the same
 * subject refuses rather than overwriting exact ownership.
 */
export async function recordServiceCleanupPending(
  { runScope, sub, email }: { runScope: string; sub: string; email: string },
  { filePath = runSelectorPath() }: { filePath?: string } = {},
): Promise<ServiceCleanupSelector> {
  assertRunScope(runScope);
  assertSubject(sub);
  assertEmail(email);
  return await updateServiceCleanupSelector((selector) => {
    const existing = selector.entries.find((entry) => entry.sub === sub);
    if (existing) {
      if (existing.runScope !== runScope || existing.email !== email) {
        throw new Error('Service cleanup selector subject belongs to a different captured identity');
      }
      return selector;
    }
    if (selector.entries.length >= RUN_SELECTOR_MAX_ENTRIES) {
      throw new Error('Service cleanup selector exceeds the per-run entry bound');
    }
    return {
      version: SERVICE_CLEANUP_SELECTOR_VERSION,
      entries: [...selector.entries, { runScope, sub, email, state: 'pending' }],
    };
  }, { filePath, maxEntries: RUN_SELECTOR_MAX_ENTRIES });
}

/**
 * Clear exact pending obligations only. A user that does not match an entry exactly
 * changes nothing; an already-cleared entry stays cleared. This is the only place a
 * `cleared` state is written, and callers invoke it only after the bulk job's
 * verified result is recorded.
 */
export function clearSelectorEntries(
  selector: ServiceCleanupSelector,
  runScope: string,
  users: readonly ServiceCleanupSelectorUser[],
): { selector: ServiceCleanupSelector; cleared: number } {
  assertRunScope(runScope);
  const exact = new Map<string, string>();
  for (const user of users) {
    assertSubject(user.sub);
    assertEmail(user.email);
    if (exact.has(user.sub) && exact.get(user.sub) !== user.email) {
      throw new Error('Service cleanup selector batch names one subject with different emails');
    }
    exact.set(user.sub, user.email);
  }
  let cleared = 0;
  const entries = selector.entries.map((entry) => {
    if (entry.state !== 'pending' || entry.runScope !== runScope) return entry;
    if (exact.get(entry.sub) !== entry.email) return entry;
    cleared += 1;
    return { ...entry, state: 'cleared' as const };
  });
  return { selector: { version: SERVICE_CLEANUP_SELECTOR_VERSION, entries }, cleared };
}

/** The file-backed helper: clear exact pending entries under the selector lock. */
export async function markServiceCleanupCleared(
  runScope: string,
  users: readonly ServiceCleanupSelectorUser[],
  { filePath = runSelectorPath(), maxEntries = RUN_SELECTOR_MAX_ENTRIES }:
    { filePath?: string; maxEntries?: number } = {},
): Promise<number> {
  let cleared = 0;
  await updateServiceCleanupSelector((selector) => {
    const result = clearSelectorEntries(selector, runScope, users);
    cleared = result.cleared;
    return result.selector;
  }, { filePath, maxEntries });
  return cleared;
}

/**
 * Build exact cleanup batches from pending selector entries.
 *
 * Entries are deduped by lowercase subject (the parser already enforces one entry per
 * subject), grouped by their captured run scope, and packed into requests of at most
 * `maxUsers`. One request never repeats an email: when the same pool address holds
 * obligations for two subjects, they go into different batches. The batch size stays
 * within both the Service job's max-50 limit and the E2E request's conservative eight.
 */
export function selectorCleanupBatches(
  selector: ServiceCleanupSelector,
  { maxUsers = SERVICE_CLEANUP_SELECTOR_BATCH_MAX }:
    { maxUsers?: number } = {},
): SelectorCleanupBatch[] {
  if (!Number.isInteger(maxUsers) || maxUsers < 1 || maxUsers > 50) {
    throw new Error('Service cleanup selector batch size must be between 1 and 50');
  }
  const pending = selector.entries
    .filter((entry) => entry.state === 'pending')
    .sort((left, right) => left.runScope.localeCompare(right.runScope) || left.sub.localeCompare(right.sub));
  const byScope = new Map<string, ServiceCleanupSelectorEntry[]>();
  for (const entry of pending) {
    const scopeEntries = byScope.get(entry.runScope) ?? [];
    scopeEntries.push(entry);
    byScope.set(entry.runScope, scopeEntries);
  }
  const batches: SelectorCleanupBatch[] = [];
  for (const [runScope, entries] of [...byScope.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    let remaining = entries;
    while (remaining.length > 0) {
      const batch: ServiceCleanupSelectorEntry[] = [];
      const deferred: ServiceCleanupSelectorEntry[] = [];
      const emails = new Set<string>();
      for (const entry of remaining) {
        if (batch.length < maxUsers && !emails.has(entry.email)) {
          batch.push(entry);
          emails.add(entry.email);
        } else {
          deferred.push(entry);
        }
      }
      if (batch.length === 0) throw new Error('Service cleanup selector batch made no progress');
      batches.push({
        runScope,
        entries: batch,
        users: batch.map(({ sub, email }) => ({ sub, email })),
      });
      remaining = deferred;
    }
  }
  return batches;
}

/** The canonical exact-owner Service cleanup request for one selector batch. */
export function selectorCleanupInputs(batch: SelectorCleanupBatch): {
  action: 'cleanup';
  emails: '[]';
  cleanup_json: string;
} {
  assertRunScope(batch.runScope);
  if (batch.users.length < 1 || batch.users.length > 50) {
    throw new Error('Service cleanup selector batch is outside the job request bound');
  }
  const subjects = new Set<string>();
  const emails = new Set<string>();
  for (const user of batch.users) {
    assertSubject(user.sub);
    assertEmail(user.email);
    if (subjects.has(user.sub) || emails.has(user.email)) {
      throw new Error('Service cleanup selector batch repeats a subject or email');
    }
    subjects.add(user.sub);
    emails.add(user.email);
  }
  return {
    action: 'cleanup',
    emails: '[]',
    cleanup_json: JSON.stringify({
      runScope: batch.runScope,
      users: batch.users.map(({ sub, email }) => ({ sub, email })),
    }),
  };
}

export interface SelectorCleanupIo {
  /**
   * Run the existing exact-owner bulk cleanup for one exact request. `false` means the
   * dispatch could not start the job; once it starts, a non-verified result must reject
   * so the obligation stays pending.
   */
  runServiceCleanup(inputs: { action: 'cleanup'; emails: '[]'; cleanup_json: string }): Promise<boolean | void>;
  /** Record the verified success and return how many exact pending entries it cleared. */
  markCleared(runScope: string, users: readonly ServiceCleanupSelectorUser[]): Promise<number>;
}

/**
 * Drive every pending selector obligation through the verified bulk job.
 *
 * A failed or unverified batch propagates before `markCleared`, so the obligation stays
 * pending. A batch that cannot dispatch returns immediately with the remaining count;
 * the caller reports it and retries in the next reconcile cycle. Clearing never happens
 * before the job's success is recorded.
 */
export async function cleanupSelectorObligations(
  selector: ServiceCleanupSelector,
  io: SelectorCleanupIo,
): Promise<{ cleared: number; remaining: number; dispatched: boolean }> {
  let current = selector;
  let cleared = 0;
  for (const batch of selectorCleanupBatches(current)) {
    const dispatched = await io.runServiceCleanup(selectorCleanupInputs(batch));
    if (dispatched === false) {
      return {
        cleared,
        remaining: current.entries.filter((entry) => entry.state === 'pending').length,
        dispatched: false,
      };
    }
    cleared += await io.markCleared(batch.runScope, batch.users);
    current = clearSelectorEntries(current, batch.runScope, batch.users).selector;
  }
  return {
    cleared,
    remaining: current.entries.filter((entry) => entry.state === 'pending').length,
    dispatched: true,
  };
}

/**
 * Merge captured-subject facts and selector states into one cumulative record.
 *
 * Captures default to `pending`; a selector entry may mark the same exact subject
 * `cleared`. Cleared always wins and is never downgraded by a later pending source.
 * A lowercase subject may name only one `{runScope, email}` identity.
 */
export function mergeServiceCleanupSelector({
  captures = [],
  selectors = [],
}: {
  captures?: readonly { runScope: string; sub: string; email: string }[];
  selectors?: readonly ServiceCleanupSelector[];
}): ServiceCleanupSelector {
  const bySubject = new Map<string, ServiceCleanupSelectorEntry>();
  const merge = (entry: ServiceCleanupSelectorEntry): void => {
    const existing = bySubject.get(entry.sub);
    if (!existing) {
      bySubject.set(entry.sub, { ...entry });
      return;
    }
    if (existing.runScope !== entry.runScope || existing.email !== entry.email) {
      throw new Error('Service cleanup selector subject belongs to a different captured identity');
    }
    if (entry.state === 'cleared') existing.state = 'cleared';
  };
  for (const capture of captures) {
    assertRunScope(capture.runScope);
    assertSubject(capture.sub);
    assertEmail(capture.email);
    merge({ ...capture, state: 'pending' });
  }
  for (const selector of selectors) {
    for (const entry of selector.entries) merge(entry);
  }
  return {
    version: SERVICE_CLEANUP_SELECTOR_VERSION,
    entries: [...bySubject.values()].sort((left, right) => (
      left.runScope.localeCompare(right.runScope) || left.sub.localeCompare(right.sub)
    )),
  };
}
