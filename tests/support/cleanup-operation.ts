import type { APIRequestContext } from '@playwright/test';
import {
  bindAttemptBusinessCleanup,
  closeAttemptBusinessCleanup,
  type AttemptKey,
} from './attempt-cleanup-registry.ts';
import { withAgentClientVersion } from './agent-chat.ts';
import { CLIENT_VERSION_HEADERS } from './client-version.ts';

/**
 * Ordinary per-attempt teardown (#86, simplified by #566).
 *
 * Each test attempt captures the exact resource references it created and releases them
 * through the ordinary owner-authorized product DELETE routes. Absence is decided by a
 * read-back, never by the delete status: an already-absent resource counts as success, a
 * resource that is still readable is `present`, and an unreadable proof is `unverified`.
 * A failed teardown retains the attempt's account in the local manifest so the reconcile
 * operation can resolve it; it never rewrites the product assertion.
 *
 * This module holds no server-side acknowledgement state. The attempt-keyed WeakMap in
 * `attempt-cleanup-registry.ts` is fixture-local wiring that hands the terminal teardown
 * result to the worker-lease fixture; it creates no retryable server state and provides no
 * crash or cross-process recovery.
 */

export type TeardownResult = 'passed' | 'failed' | 'partial';
export type ScopeState = 'released' | 'retained';
export type ProductResult = 'passed' | 'failed' | 'skipped';
export type ResourceKind =
  | 'agent_conversation'
  | 'wardrobe_item'
  | 'outfit'
  | 'outfit_generation'
  | 'base_photo'
  | 'object_key';

export const RESOURCE_KINDS: readonly ResourceKind[] = [
  'agent_conversation',
  'wardrobe_item',
  'outfit',
  'outfit_generation',
  'base_photo',
  'object_key',
];

/**
 * The schema contract this teardown deletes against.
 *
 * Of the references between these resources, Service's
 * `outfit_wearable_items -> outfits` is the only one that cascades:
 * `outfit_generations -> outfits`, `outfit_generations -> base_photos` and
 * `outfit_wearable_items -> wearable_items` are all `no action`. So an outfit, a
 * wearable item and a base photo each have rows that reference them, and
 * deleting one of those parents while its referencing rows still exist is
 * refused by the database rather than cascaded. A capturing attempt therefore
 * deletes every referencing kind before the kind it references:
 *
 * 1. `agent_conversation` — the Agent's owner-authorized `DELETE /chat/threads/{id}`
 *    owns its own storage and references no Service table; it is released first so a
 *    conversation never outlives the account cleanup.
 * 2. `outfit_generation` - references both its outfit and its base photo, so it
 *    is deleted before either, and it is the only kind referencing them.
 * 3. `outfit` - owns the joining `outfit_wearable_items` rows, which the cascade
 *    releases along with the items they held, and no generation references it
 *    any more.
 * 4. `wardrobe_item` - referenced through those joining rows, which the outfit
 *    delete released.
 * 5. `base_photo` - referenced by generations, which are gone.
 *
 * `object_key` holds no position: it has no delete route and never reaches one.
 */
export const SCHEMA_DELETE_ORDER: readonly ResourceKind[] = [
  'agent_conversation',
  'outfit_generation',
  'outfit',
  'wardrobe_item',
  'base_photo',
  'object_key',
];

const SCHEMA_DELETE_RANK = new Map(SCHEMA_DELETE_ORDER.map((kind, index) => [kind, index]));

export interface ResourceRef {
  kind: ResourceKind;
  id: string;
}

/** The captured refs in the order the schema contract allows them to be deleted. */
export function schemaDeleteOrder(refs: readonly ResourceRef[]): ResourceRef[] {
  return [...refs].sort((left, right) => (SCHEMA_DELETE_RANK.get(left.kind) ?? 0) - (SCHEMA_DELETE_RANK.get(right.kind) ?? 0));
}

/**
 * The kind of resource that structurally owns this one, when a single kind does.
 *
 * An outfit owns its generations outright: `outfit_generations.outfit_id`
 * references `outfits.id` with `no action`, so deleting a generation does not
 * release its outfit, and deleting an outfit is refused while a generation still
 * references it. A spec that creates a generation must therefore capture its
 * outfit too, or the attempt holds a row it can never release.
 *
 * `undefined` means the resource has no owning kind and can exist on its own: an
 * outfit is user-owned, and a base photo or a wardrobe item is released by its
 * own delete route whenever no outfit references it.
 */
export function structuralOwnerKind(kind: ResourceKind): ResourceKind | undefined {
  return kind === 'outfit_generation' ? 'outfit' : undefined;
}

const MAX_ID_LENGTH = 128;
const RUN_SCOPE = /^[1-9][0-9]{0,19}-[1-9][0-9]{0,5}-[a-f0-9]{16}$/;
const MAX_REASON_LENGTH_BYTES = 512;

function assertRef(ref: ResourceRef): void {
  if (!(RESOURCE_KINDS as readonly string[]).includes(ref.kind)) throw new Error('Cleanup resource kind is invalid: ' + ref.kind);
  if (typeof ref.id !== 'string' || ref.id.length < 1 || ref.id.length > MAX_ID_LENGTH) {
    throw new Error('Cleanup resource id is malformed for kind ' + ref.kind);
  }
}

/**
 * Exact owner-facing DELETE routes. `object_key` has no ordinary user route, so it
 * withholds a passing teardown instead of being silently skipped.
 */
export function deleteRouteFor(ref: ResourceRef): string | undefined {
  const id = encodeURIComponent(ref.id);
  switch (ref.kind) {
    case 'agent_conversation': return '/chat/threads/' + id;
    case 'wardrobe_item': return '/wardrobe/items/' + id;
    case 'outfit': return '/outfits/' + id;
    case 'outfit_generation': return '/vto/generations/' + id;
    case 'base_photo': return '/vto/base-photos/' + id;
    case 'object_key': return undefined;
  }
}

/**
 * A wardrobe item's user-facing delete is reachable only from the Storage Box
 * (#332): `DELETE /wardrobe/items/{id}` answers `409 ITEM_NOT_ARCHIVED` while the
 * item is in use. The teardown therefore archives first through the same
 * user-facing route; archiving is idempotent, and a `404` there is left to the
 * delete and the absence read-back to attribute.
 */
export function archiveRouteFor(ref: ResourceRef): string | undefined {
  return ref.kind === 'wardrobe_item' ? '/wardrobe/items/' + encodeURIComponent(ref.id) + '/archive' : undefined;
}

export interface DirectTeardownOptions {
  runScope: string;
  testScope: string;
  retryIndex: number;
  leaseId: string;
  leaseGeneration: number;
  expectedUsername: string;
  expectedEmail: string;
  serviceUrl: string;
  request: APIRequestContext;
  /**
   * The owning attempt, so this teardown's outcome is addressable by the attempt
   * teardown that runs after the spec's `afterEach` hooks. It is the Playwright
   * `TestInfo` object and is never inspected here, only used as the per-attempt key.
   */
  testInfo: AttemptKey;
  /** Overrides for tests; the Playwright request context is used otherwise. */
  deleteIo?: DirectTeardownDeleteIo;
  readIo?: DirectTeardownReadIo;
  archiveIo?: DirectTeardownArchiveIo;
}

/** What one read-back could observe about a captured reference. */
export type ReferenceReadback = 'absent' | 'present' | 'error';

/**
 * What the teardown can honestly say about one captured reference.
 *
 * Absence decides this, never the delete status. `removed` and `already_absent`
 * both mean the read-back proved the reference gone. Exactly `200` and `204`
 * attribute that absence to this attempt; `404` keeps the earlier state
 * (`already_absent`). `absent_unattributed` is the fall-through for any other
 * status, a thrown request, or no status at all. A reference that is still
 * readable is `present` whatever its delete returned, and one whose absence
 * could not be proven is `unverified`.
 */
export type ReferenceDisposition = 'removed' | 'already_absent' | 'absent_unattributed' | 'present' | 'unverified';

export interface ReferenceEvidence {
  ref: ResourceRef;
  delete_status?: number;
  readback: ReferenceReadback;
  disposition: ReferenceDisposition;
  reason?: string;
}

/** The delete half of one reference's record, before its absence is read back. */
export interface ReferenceDelete {
  ref: ResourceRef;
  /** The archive call's status, recorded only when this kind needed one. */
  archive_status?: number;
  delete_status?: number;
  reason?: string;
}

export interface DirectTeardownResult {
  product_result: ProductResult;
  teardown_result: TeardownResult;
  scope_state: ScopeState;
  retention_reason?: string;
  /** One honest record per captured reference, in schema-delete order. */
  evidence: ReferenceEvidence[];
}

/** Injected transport for the ordinary user-facing DELETE routes. */
export type DirectTeardownDeleteIo = (url: string, authorization: string) => Promise<number>;

/** Injected transport for the archive step a wardrobe-item delete needs (#332). */
export type DirectTeardownArchiveIo = (url: string, authorization: string) => Promise<number>;

/** Injected transport for the ordinary user-facing read-back routes. */
export type DirectTeardownReadIo = (url: string, authorization: string) => Promise<{ status: number; body?: unknown }>;

/** Absence first; the delete status only attributes it. */
function dispositionOf(deleteStatus: number | undefined, readback: ReferenceReadback): ReferenceDisposition {
  if (readback === 'present') return 'present';
  if (readback === 'error') return 'unverified';
  if (deleteStatus === 200 || deleteStatus === 204) return 'removed';
  if (deleteStatus === 404) return 'already_absent';
  return 'absent_unattributed';
}

/** `present` and `unverified` are the two dispositions that withhold a passing teardown. */
function withholdsAbsence(evidence: ReferenceEvidence): boolean {
  return evidence.disposition === 'present' || evidence.disposition === 'unverified';
}

/** Zero withholding references pass, all of them fail, and a mixed set is partial. */
function teardownResultFor(evidence: readonly ReferenceEvidence[]): TeardownResult {
  const failing = evidence.filter(withholdsAbsence).length;
  if (failing === 0) return 'passed';
  return failing === evidence.length ? 'failed' : 'partial';
}

function joinReasons(...parts: (string | undefined)[]): string | undefined {
  const kept = parts.filter((part): part is string => typeof part === 'string' && part.length > 0);
  return kept.length > 0 ? kept.join('; ') : undefined;
}

/** The captured base-photo ids a tolerantly parsed list body reports as still present. */
function listedBasePhotoIds(body: unknown): Set<string> | undefined {
  let list: unknown;
  if (Array.isArray(body)) list = body;
  else if (body !== null && typeof body === 'object') {
    const holder = body as { photos?: unknown; base_photos?: unknown };
    list = Array.isArray(holder.photos) ? holder.photos : holder.base_photos;
  }
  if (!Array.isArray(list)) return undefined;
  const ids = new Set<string>();
  for (const entry of list) {
    if (typeof entry === 'string') ids.add(entry);
    else if (entry !== null && typeof entry === 'object') {
      const id = (entry as { id?: unknown }).id;
      if (typeof id === 'string') ids.add(id);
    }
  }
  return ids;
}

function truncateToBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let kept = '';
  let used = 0;
  for (const character of text) {
    const size = Buffer.byteLength(character, 'utf8');
    if (used + size > maxBytes) break;
    kept += character;
    used += size;
  }
  return kept;
}

/**
 * A deterministic retention reason bounded for the account manifest.
 *
 * Counts come first, then the withholding references in schema-delete order as
 * `kind:id(disposition)`, then `+N more` naming what did not fit.
 */
function buildRetentionReason(teardownResult: TeardownResult, evidence: readonly ReferenceEvidence[]): string {
  const counts: Record<ReferenceDisposition, number> = {
    removed: 0,
    already_absent: 0,
    absent_unattributed: 0,
    present: 0,
    unverified: 0,
  };
  for (const entry of evidence) counts[entry.disposition] += 1;
  const head = 'teardown ' + teardownResult + '; references ' + evidence.length
    + ': removed ' + counts.removed
    + ', already_absent ' + counts.already_absent
    + ', absent_unattributed ' + counts.absent_unattributed
    + ', present ' + counts.present
    + ', unverified ' + counts.unverified
    + '; failing';
  const failing = evidence.filter(withholdsAbsence)
    .map((entry) => entry.ref.kind + ':' + entry.ref.id + '(' + entry.disposition + ')');
  const compose = (shown: number): string => {
    const hidden = failing.length - shown;
    return head
      + (shown > 0 ? ': ' + failing.slice(0, shown).join(', ') : '')
      + (hidden > 0 ? '; +' + hidden + ' more' : '');
  };
  for (let shown = failing.length; shown >= 0; shown -= 1) {
    const candidate = compose(shown);
    if (Buffer.byteLength(candidate, 'utf8') <= MAX_REASON_LENGTH_BYTES) return candidate;
  }
  return truncateToBytes(head, MAX_REASON_LENGTH_BYTES);
}

/**
 * One attempt's ordinary owner-authorized teardown.
 *
 * Construction binds the attempt's local business-cleanup declaration. `capture()`
 * records each exact resource during the test body; `finalize()` deletes those
 * resources in schema order through their ordinary product routes, reads absence
 * back, records the terminal outcome in the attempt-keyed declaration and returns
 * the evidence. It is idempotent per attempt and makes no other call.
 */
export class DirectTeardown {
  private readonly options: DirectTeardownOptions;
  private readonly refs: ResourceRef[] = [];
  private finalizePromise: Promise<DirectTeardownResult> | undefined;

  constructor(options: DirectTeardownOptions) {
    if (!RUN_SCOPE.test(options.runScope)) throw new Error('Cleanup operation run scope is invalid');
    if (options.testScope.length < 1 || options.testScope.length > MAX_ID_LENGTH) throw new Error('Cleanup test scope is invalid');
    if (!Number.isInteger(options.retryIndex) || options.retryIndex < 0 || options.retryIndex > 999) throw new Error('Cleanup retry index is invalid');
    if (!Number.isInteger(options.leaseGeneration) || options.leaseGeneration < 1) throw new Error('Cleanup lease generation is invalid');
    if (options.leaseId.length < 1 || options.leaseId.length > MAX_ID_LENGTH) throw new Error('Cleanup lease id is invalid');
    this.options = options;
    // The attempt now owns business cleanup for this scope, so its lease
    // disposition waits for the terminal outcome instead of assuming one.
    bindAttemptBusinessCleanup(options.testInfo, options.expectedEmail);
  }

  get captured(): readonly ResourceRef[] { return this.refs; }

  /** Record one exact created resource ID. Duplicate refs collapse. */
  capture(kind: ResourceKind, id: string): void {
    const ref: ResourceRef = { kind, id };
    assertRef(ref);
    if (!this.refs.some((existing) => existing.kind === kind && existing.id === id)) this.refs.push(ref);
  }

  /** The client-version and authorization headers one owner route needs. */
  private headersFor(path: string, authorization: string): Record<string, string> {
    if (path.startsWith('/chat/')) {
      return { ...withAgentClientVersion({ Authorization: authorization }), Accept: 'application/json' };
    }
    return { ...CLIENT_VERSION_HEADERS, Authorization: authorization };
  }

  /**
   * Delete every captured reference through its ordinary owner DELETE route, and
   * record what each call returned. A `404` is not recorded as a deletion: it says
   * the resource was not there. Absence is what the read-back decides.
   */
  async runDeletes(authorization: string): Promise<ReferenceDelete[]> {
    const deletes: ReferenceDelete[] = [];
    for (const ref of schemaDeleteOrder(this.refs)) {
      const route = deleteRouteFor(ref);
      if (!route) {
        deletes.push({ ref, reason: 'no ordinary user-facing delete route' });
        continue;
      }
      try {
        const archiveRoute = archiveRouteFor(ref);
        let archiveStatus: number | undefined;
        if (archiveRoute) {
          const archiveUrl = this.options.serviceUrl + archiveRoute;
          if (this.options.archiveIo) archiveStatus = await this.options.archiveIo(archiveUrl, authorization);
          else {
            const response = await this.options.request.post(archiveUrl, {
              headers: this.headersFor(archiveRoute, authorization),
              data: {},
            });
            archiveStatus = response.status();
          }
        }
        if (this.options.deleteIo) {
          deletes.push({
            ref,
            ...(archiveStatus === undefined ? {} : { archive_status: archiveStatus }),
            delete_status: await this.options.deleteIo(this.options.serviceUrl + route, authorization),
          });
          continue;
        }
        const response = await this.options.request.delete(this.options.serviceUrl + route, {
          headers: this.headersFor(route, authorization),
        });
        deletes.push({
          ref,
          ...(archiveStatus === undefined ? {} : { archive_status: archiveStatus }),
          delete_status: response.status(),
        });
      } catch (error) {
        deletes.push({ ref, reason: error instanceof Error ? error.message : 'unknown error' });
      }
    }
    return deletes;
  }

  /** One ordinary owner-facing read, through the injected seam when a test supplies it. */
  private async read(url: string, authorization: string): Promise<{ status: number; body?: unknown }> {
    if (this.options.readIo) return this.options.readIo(url, authorization);
    const path = new URL(url).pathname;
    const response = await this.options.request.get(url, {
      headers: this.headersFor(path, authorization),
    });
    let body: unknown;
    try { body = await response.json(); } catch { body = undefined; }
    return { status: response.status(), body };
  }

  /**
   * A base photo has no single-resource GET route, so the authenticated list is its
   * only absence proof. The body is parsed tolerantly because the only fact this
   * read needs is whether the captured id is still in it.
   */
  private async readBasePhotoList(authorization: string): Promise<{ ids?: Set<string>; reason?: string }> {
    try {
      const response = await this.read(this.options.serviceUrl + '/vto/base-photos', authorization);
      if (response.status < 200 || response.status >= 300) return { reason: 'base-photo list refused with ' + response.status };
      const ids = listedBasePhotoIds(response.body);
      return ids ? { ids } : { reason: 'base-photo list response is unrecognised' };
    } catch (error) {
      return { reason: error instanceof Error ? error.message : 'base-photo list request failed' };
    }
  }

  /**
   * Prove absence for every captured reference with one routed read per reference
   * that has a read route and at most one `GET /vto/base-photos` for all captured
   * base photos. `object_key` has neither a delete nor a read route and stays
   * fail-closed with no request. No retry: a read-back that fails proves nothing.
   */
  private async readBack(deletes: readonly ReferenceDelete[], authorization: string): Promise<ReferenceEvidence[]> {
    const evidence: ReferenceEvidence[] = [];
    let basePhotoList: { ids?: Set<string>; reason?: string } | undefined;
    for (const record of deletes) {
      const deleteNote = record.reason ? 'delete failed: ' + record.reason : undefined;
      if (record.ref.kind === 'base_photo') {
        basePhotoList ??= await this.readBasePhotoList(authorization);
        const readback: ReferenceReadback = basePhotoList.ids
          ? (basePhotoList.ids.has(record.ref.id) ? 'present' : 'absent')
          : 'error';
        evidence.push(this.evidenceOf(record, readback, joinReasons(deleteNote, basePhotoList.reason)));
        continue;
      }
      const route = deleteRouteFor(record.ref);
      if (!route) {
        evidence.push({ ref: record.ref, readback: 'error', disposition: 'unverified', reason: 'no ordinary user-facing delete route and no ordinary user-facing read route' });
        continue;
      }
      let readback: ReferenceReadback;
      let readNote: string | undefined;
      try {
        const response = await this.read(this.options.serviceUrl + route, authorization);
        if (response.status === 404) readback = 'absent';
        else if (response.status >= 200 && response.status < 300) readback = 'present';
        else { readback = 'error'; readNote = 'read-back refused with ' + response.status; }
      } catch (error) {
        readback = 'error';
        readNote = error instanceof Error ? error.message : 'read-back request failed';
      }
      evidence.push(this.evidenceOf(record, readback, joinReasons(deleteNote, readNote)));
    }
    return evidence;
  }

  private evidenceOf(record: ReferenceDelete, readback: ReferenceReadback, reason: string | undefined): ReferenceEvidence {
    return {
      ref: record.ref,
      ...(record.delete_status === undefined ? {} : { delete_status: record.delete_status }),
      readback,
      disposition: dispositionOf(record.delete_status, readback),
      ...(reason === undefined ? {} : { reason }),
    };
  }

  /**
   * Idempotent terminal step for one attempt: delete captured refs in schema order,
   * read every one of them back, and record the honest teardown outcome in the
   * attempt's local declaration. `authorization` is optional only so an attempt
   * that holds no bearer token still closes its declaration: nothing can be
   * deleted or read, so every captured reference is `unverified` and the scope is
   * retained. An attempt that captured nothing passes with no request at all.
   */
  private async finalizeOnce(productResult: ProductResult, authorization?: string): Promise<DirectTeardownResult> {
    const captured = schemaDeleteOrder(this.refs);

    let evidence: ReferenceEvidence[] = [];
    let teardownResult: TeardownResult = 'passed';
    let retentionReason: string | undefined;
    if (captured.length > 0) {
      if (!authorization) {
        evidence = captured.map((ref): ReferenceEvidence => ({
          ref,
          readback: 'error',
          disposition: 'unverified',
          reason: 'no_authorization',
        }));
        teardownResult = 'failed';
        retentionReason = 'no_authorization';
      } else {
        const deletes = await this.runDeletes(authorization);
        evidence = await this.readBack(deletes, authorization);
        teardownResult = teardownResultFor(evidence);
        if (teardownResult !== 'passed') retentionReason = buildRetentionReason(teardownResult, evidence);
      }
    }

    const scopeState: ScopeState = teardownResult === 'passed' ? 'released' : 'retained';
    closeAttemptBusinessCleanup(this.options.testInfo, {
      teardownResult,
      ...(retentionReason ? { reason: retentionReason } : {}),
    });
    return {
      product_result: productResult,
      teardown_result: teardownResult,
      scope_state: scopeState,
      ...(retentionReason ? { retention_reason: retentionReason } : {}),
      evidence,
    };
  }

  finalize(productResult: ProductResult, authorization?: string): Promise<DirectTeardownResult> {
    if (!this.finalizePromise) {
      this.finalizePromise = this.finalizeOnce(productResult, authorization);
    }
    return this.finalizePromise;
  }
}

/** A teardown that is not `passed` retains its scope, so the next attempt allocates a fresh one. */
export function retainsScope(teardownResult: TeardownResult): boolean {
  return teardownResult !== 'passed';
}
