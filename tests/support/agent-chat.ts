import { expect } from '@playwright/test';
import type { APIRequestContext, APIResponse } from '@playwright/test';
import { CLIENT_VERSION_HEADER, CLIENT_VERSION_HEADERS } from './client-version.ts';
import {
  AGENT_CHAT_FLOOR,
  AGENT_CHAT_SCHEMA_VERSION,
  CHECKPOINT_MEMORY_PROTOCOL,
  CLIENT_COMPILED_VERSION,
  GARMENT_PREVIEW_ITEM_KEYS,
  GARMENT_PREVIEW_MAX_ITEMS,
  GARMENT_PREVIEW_MAX_SERIALIZED_UTF8_BYTES,
  GARMENT_PREVIEW_NAME_MAX_CODE_POINTS,
  REPLY_ATTEMPT_STATUSES,
  SERVICE_GLOBAL_FLOOR,
  SERVICE_SCHEMA_VERSION,
  TASK_ACTIVITY_ACCEPTED_STATES,
  TASK_ACTIVITY_LIVE_STATES,
  TASK_ACTIVITY_MAX_ENVELOPE_BYTES,
  TASK_ACTIVITY_MAX_PER_REPLY,
  TASK_ACTIVITY_MAX_PER_TASK,
  TASK_ACTIVITY_TOOL_NAMES,
  TASK_ACTIVITY_VERSION,
  isOrdinaryServiceIdempotencyKey,
  isReservedProposalToolName,
  validateAgentCheckpointHealth,
  validateCheckpointCapabilities,
  validatePublicActionEffectId,
} from '../../scripts/checkpoint-memory-contract.mjs';

/**
 * The deployed Stylist chat's checkpoint-memory surface (#559, ADR-0059 and the
 * Deep Agents Checkpointer Memory Contract; Agent HTTP contract v1).
 *
 * One conversation maps to one server-held LangGraph thread whose official Postgres
 * saver owns native `messages`. The Client reads a bounded allowlisted DTO built from
 * one accepted checkpoint; the sparse `anywear_manifest` is never on the wire. Reply
 * execution is the slim R-b table: the `Idempotency-Key` of an admission is the
 * owner-wide request key, one active reply is allowed per conversation, and Stop
 * commits the terminal accepted reply before it reports success.
 *
 * An API-level action card is immutable and lives in the checkpoint manifest. Its
 * states are `open`, `declined`, `allow_intent`, `unknown` and `submitted`. The Agent
 * only records transitions: `allow` returns the frozen Service request, and the Client
 * calls that existing Service endpoint directly with its current bearer and the
 * ordinary Service `Idempotency-Key` in that request. There is no Service
 * `service_actions` row, `/chat/actions/**` route, approval id, gate sequence or
 * expiry after Recovery-A.
 *
 * This module imports no Client, Service or Agent implementation code: every helper
 * reads the published HTTP/SSE shapes structurally, exactly as the deployed Client
 * does. The pure constants and decision rules live in
 * `scripts/checkpoint-memory-contract.mjs`; the request/DTO parser for the wire lives
 * only here.
 */

export const AGENT_CHAT_PREFIX = '/chat';
export const CHAT_PROTOCOL = CHECKPOINT_MEMORY_PROTOCOL;
export const CHAT_CLIENT_FLOOR = AGENT_CHAT_FLOOR;
export const CLIENT_VERSION = CLIENT_COMPILED_VERSION;
export const AGENT_SCHEMA_VERSION = AGENT_CHAT_SCHEMA_VERSION;
export const SERVICE_FLOOR = SERVICE_GLOBAL_FLOOR;
export const SERVICE_SCHEMA = SERVICE_SCHEMA_VERSION;

/** The closed assistant statuses of the checkpoint-memory contract. */
export const ASSISTANT_STATUSES = REPLY_ATTEMPT_STATUSES;
export const TERMINAL_REPLY_STATUSES = ['complete', 'failed', 'cancelled', 'expired'] as const;

/** The closed card states of an `action` MessageView part. */
export const CARD_STATES_LOCAL = ['open', 'declined', 'allow_intent', 'unknown', 'submitted'] as const;
export type CardState = (typeof CARD_STATES_LOCAL)[number];

// Bounds. Every wait is a convergence ceiling on platform behaviour, never a latency assertion.
export const AGENT_HEALTH_TIMEOUT_MS = 15_000;
export const AGENT_READ_TIMEOUT_MS = 30_000;
export const AGENT_CARD_WAIT_MS = 120_000;
export const AGENT_REPLY_WAIT_MS = 300_000;
export const AGENT_STREAM_WAIT_MS = 180_000;
export const AGENT_ACTION_WAIT_MS = 120_000;
export const AGENT_WORKER_WAIT_MS = 300_000;
export const AGENT_CLEANUP_WAIT_MS = 120_000;

/** Canonical lowercase UUID (Agent/docs reject uppercase hex). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertString(value: unknown, where: string, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${where}: ${field} is not a non-empty string (${JSON.stringify(value)})`);
  }
  return value;
}

function assertUuid(value: unknown, where: string, field: string): string {
  const text = assertString(value, where, field);
  if (!isUuid(text)) throw new Error(`${where}: ${field} is not a UUID (${JSON.stringify(value)})`);
  return text;
}

function assertNullableUuid(value: unknown, where: string, field: string): string | null {
  if (value === null) return null;
  return assertUuid(value, where, field);
}

function assertNullableString(value: unknown, where: string, field: string): string | null {
  if (value === null) return null;
  return assertString(value, where, field);
}

function assertInteger(value: unknown, where: string, field: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    throw new Error(`${where}: ${field} is not an integer >= ${min} (${JSON.stringify(value)})`);
  }
  return value;
}

function assertRecord(value: unknown, where: string, field: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`${where}: ${field} is not an object (${JSON.stringify(value)})`);
  }
  return value;
}

function assertBoolean(value: unknown, where: string, field: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${where}: ${field} is not a boolean (${JSON.stringify(value)})`);
  return value;
}

async function jsonBody(response: APIResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** The flat error code of a published JSON error body, if it carries one. */
export function errorCodeOf(body: unknown): string | undefined {
  return isRecord(body) && typeof body.error === 'string' ? body.error : undefined;
}

export function isFlatNotFoundBody(body: unknown): boolean {
  if (!isRecord(body)) return false;
  const keys = Object.keys(body);
  return keys.length === 1 && keys[0] === 'error' && body.error === 'not_found';
}

// ---------------------------------------------------------------------------------------------
// The public identity, readiness and capability reads.
// ---------------------------------------------------------------------------------------------

/** The Agent origin: the Service origin, because the edge routes `/chat/*` to the Agent. */
export function agentOriginOf(serviceUrl: string): string {
  return new URL(serviceUrl).origin;
}

export function agentURLOf(serviceUrl: string, path: string): string {
  return agentOriginOf(serviceUrl) + AGENT_CHAT_PREFIX + path;
}

/** A browser-response predicate scoped to the Agent origin for one method/path. */
export function agentResponseMatcher(
  agentOrigin: string,
  criteria: { method?: string; path?: string | RegExp } = {},
): (response: import('@playwright/test').Response) => boolean {
  return (response) => {
    const request = response.request();
    if (request.resourceType() === 'document') return false;
    if (criteria.method !== undefined && request.method() !== criteria.method) return false;
    const url = new URL(response.url());
    if (url.origin !== agentOrigin) return false;
    if (criteria.path === undefined) return true;
    return typeof criteria.path === 'string' ? url.pathname === criteria.path : criteria.path.test(url.pathname);
  };
}

export interface AgentHealth {
  readonly status: string;
  readonly agentCommit: string;
  readonly agentImageDigest: string;
  readonly minimumClientVersion: number;
  readonly serviceContract: unknown;
  readonly chatProtocol: 'durable-checkpoint-v1';
  readonly schemaVersion: number;
}

/**
 * Read the public `GET /chat/health` and require the checkpoint-memory declaration:
 * the protocol `durable-checkpoint-v1`, Agent schema 8 and `minimum_client_version`
 * equal to the existing Service global compiled floor 27 (the health field keeps the
 * sealed `service_contract.client_version`, not the Agent chat floor). The Agent chat
 * floor 28 is read from `GET /chat/capabilities` by the capabilities gate. The read
 * is an exempt infrastructure probe with no Client-version floor.
 */
export async function assertAgentHealthy(
  request: APIRequestContext,
  serviceUrl: string,
): Promise<AgentHealth> {
  const url = agentURLOf(serviceUrl, '/health');
  let response: APIResponse;
  try {
    response = await request.get(url, {
      headers: { Accept: 'application/json' },
      timeout: AGENT_HEALTH_TIMEOUT_MS,
    });
  } catch (error) {
    throw new Error(
      `The deployed agent health precondition failed: GET ${url} could not be read (${messageOf(error)}). `
      + 'The chat scenarios never skip this precondition, so this attempt is red for an environment reason',
      { cause: error },
    );
  }
  const status = response.status();
  const body = await jsonBody(response);
  if (status !== 200) {
    throw new Error(
      `The deployed agent health precondition failed: GET ${url} answered HTTP ${status} (${JSON.stringify(body)})`,
    );
  }
  const record = assertRecord(body, `GET ${url}`, 'health body');
  const declaration = validateAgentCheckpointHealth(body, `GET ${url}`);
  return {
    status: typeof record.status === 'string' ? record.status : 'ok',
    agentCommit: assertString(record.agent_commit, `GET ${url}`, 'agent_commit'),
    agentImageDigest: assertString(record.agent_image_digest, `GET ${url}`, 'agent_image_digest'),
    minimumClientVersion: declaration.minimumClientVersion,
    serviceContract: record.service_contract,
    chatProtocol: declaration.chatProtocol,
    schemaVersion: declaration.schemaVersion,
  };
}

export interface AgentImageInputCapability {
  readonly available: boolean;
  readonly visionModelConfigured: boolean;
  readonly types: readonly string[];
  readonly maxBytes: number;
  readonly minSidePx: number;
  readonly maxSidePx: number;
  readonly maxPixels: number;
  readonly maxImagesPerMessage: number;
}

export interface AgentImageOutputCapability {
  readonly maxImagesPerMessage: number;
}

export interface AgentCapabilityGate {
  readonly version: number;
  readonly minClientVersion: number;
}

/** The settled #559 capability body (`GET /chat/capabilities`). */
export interface AgentCapabilities {
  readonly chatProtocol: typeof CHECKPOINT_MEMORY_PROTOCOL;
  readonly minClientVersion: number;
  readonly durableCheckpoint: AgentCapabilityGate;
  readonly checkpointMemory: AgentCapabilityGate;
  readonly structuredProposals: AgentCapabilityGate;
  readonly taskActivity: AgentCapabilityGate;
  readonly conversations: { readonly version: number; readonly enabled: boolean };
  readonly imageInput: AgentImageInputCapability;
  readonly imageOutput: AgentImageOutputCapability;
}

/**
 * Validate the exact settled #559 capability JSON. The retired Option S
 * `durable_messages` capability and `native_thread_tree` are absent, never merely
 * false; the member set, both protocol capabilities and the retained gates are exact.
 */
export function parseAgentCapabilities(body: unknown, where: string): AgentCapabilities {
  const validated = validateCheckpointCapabilities(body, where);
  const record = assertRecord(body, where, 'capabilities body');
  const imageInputRaw = assertRecord(record.image_input, where, 'image_input');
  if (imageInputRaw.available !== true && imageInputRaw.available !== false) {
    throw new Error(`${where}: image_input.available is not a boolean`);
  }
  if (typeof imageInputRaw.vision_model_configured !== 'boolean') {
    throw new Error(`${where}: image_input.vision_model_configured is not a boolean`);
  }
  if (!Array.isArray(imageInputRaw.types)
    || imageInputRaw.types.length !== 3
    || imageInputRaw.types[0] !== 'image/jpeg'
    || imageInputRaw.types[1] !== 'image/png'
    || imageInputRaw.types[2] !== 'image/webp') {
    throw new Error(`${where}: image_input.types is not exactly image/jpeg, image/png, image/webp`);
  }
  const imageInput: AgentImageInputCapability = {
    available: imageInputRaw.available,
    visionModelConfigured: imageInputRaw.vision_model_configured,
    types: imageInputRaw.types as string[],
    maxBytes: assertInteger(imageInputRaw.max_bytes, where, 'image_input.max_bytes', 1),
    minSidePx: assertInteger(imageInputRaw.min_side_px, where, 'image_input.min_side_px', 0),
    maxSidePx: assertInteger(imageInputRaw.max_side_px, where, 'image_input.max_side_px', 1),
    maxPixels: assertInteger(imageInputRaw.max_pixels, where, 'image_input.max_pixels', 1),
    maxImagesPerMessage: assertInteger(imageInputRaw.max_images_per_message, where, 'image_input.max_images_per_message', 1),
  };
  if (imageInput.maxBytes !== 10_485_760 || imageInput.minSidePx !== 64 || imageInput.maxSidePx !== 8192
    || imageInput.maxPixels !== 50_000_000 || imageInput.maxImagesPerMessage !== 4) {
    throw new Error(`${where}: image_input bounds are not the contracted 10485760/64/8192/50000000/4`);
  }
  const imageOutputRaw = assertRecord(record.image_output, where, 'image_output');
  const imageOutput: AgentImageOutputCapability = {
    maxImagesPerMessage: assertInteger(imageOutputRaw.max_images_per_message, where, 'image_output.max_images_per_message', 1),
  };
  if (imageOutput.maxImagesPerMessage !== 4) {
    throw new Error(`${where}: image_output.max_images_per_message is not 4`);
  }
  const conversationsRaw = assertRecord(record.conversations, where, 'conversations');
  if (conversationsRaw.version !== 1 || conversationsRaw.enabled !== true) {
    throw new Error(`${where}: conversations is not the contracted {version: 1, enabled: true}`);
  }
  const durable = assertRecord(record.durable_checkpoint, where, 'durable_checkpoint');
  const memory = assertRecord(record.checkpoint_memory, where, 'checkpoint_memory');
  return {
    chatProtocol: CHECKPOINT_MEMORY_PROTOCOL,
    minClientVersion: assertInteger(record.min_client_version, where, 'min_client_version', 1),
    durableCheckpoint: {
      version: assertInteger(durable.version, where, 'durable_checkpoint.version', 1),
      minClientVersion: assertInteger(durable.min_client_version, where, 'durable_checkpoint.min_client_version', 1),
    },
    checkpointMemory: {
      version: assertInteger(memory.version, where, 'checkpoint_memory.version', 1),
      minClientVersion: assertInteger(memory.min_client_version, where, 'checkpoint_memory.min_client_version', 1),
    },
    structuredProposals: validated.structuredProposals,
    taskActivity: validated.taskActivity,
    conversations: { version: conversationsRaw.version, enabled: conversationsRaw.enabled },
    imageInput,
    imageOutput,
  };
}

/** The direct-Agent version floor once resolved from the deployed capability. */
let agentClientVersionFloor: number | undefined;

export function resolveAgentClientVersionFloor(): number {
  if (agentClientVersionFloor === undefined) {
    throw new Error(
      'No checkpoint-memory capability floor has been resolved from the deployed Agent; '
      + 'refusing to guess a direct Agent request version floor',
    );
  }
  return agentClientVersionFloor;
}

/** Replace the version header with the resolved chat floor for an Agent request. */
export function withAgentClientVersion(headers: Record<string, string>): Record<string, string> {
  return { ...headers, [CLIENT_VERSION_HEADER]: String(resolveAgentClientVersionFloor()) };
}

export async function readLiveClientVersion(
  request: APIRequestContext,
  clientUrl: string,
): Promise<number> {
  const metadataUrl = new URL('/build-metadata.json', `${clientUrl.replace(/\/+$/, '')}/`).toString();
  let response: APIResponse;
  try {
    response = await request.get(metadataUrl, {
      headers: { Accept: 'application/json' },
      timeout: AGENT_READ_TIMEOUT_MS,
    });
  } catch (error) {
    throw new Error(
      `The deployed Client version read failed: GET ${metadataUrl} could not be read (${messageOf(error)})`,
      { cause: error },
    );
  }
  if (response.status() !== 200) {
    throw new Error(`The deployed Client version read failed: GET ${metadataUrl} answered HTTP ${response.status()}`);
  }
  const body = await jsonBody(response);
  const version = isRecord(body) ? body.client_version : undefined;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new Error(
      `The deployed Client version read failed: ${metadataUrl} states client_version ${JSON.stringify(version)} `
      + 'instead of a positive integer',
    );
  }
  return version;
}

/** Read `GET /chat/capabilities` at the resolved floor and validate the exact #559 JSON. */
export async function readAgentCapabilities(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<AgentCapabilities> {
  const url = agentURLOf(serviceUrl, '/capabilities');
  const response = await request.get(url, {
    headers: { ...withAgentClientVersion(headers), Accept: 'application/json' },
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  if (response.status() !== 200) {
    throw new Error(`The deployed agent capabilities precondition failed: GET ${url} answered HTTP ${response.status()}`);
  }
  return parseAgentCapabilities(await jsonBody(response), `GET ${url}`);
}

/**
 * Resolve the direct-Agent floor from the deployed capability at the exact compiled
 * Client 28. The approved tuple is exact: Client compiled 28, Agent chat floor 28 and
 * Service global floor 27. A changed tuple fails by name instead of guessing.
 */
export async function resolveAndAdoptAgentClientVersionFloor(
  request: APIRequestContext,
  serviceUrl: string,
  authorization: string,
  clientUrl: string,
): Promise<number> {
  const clientVersion = await readLiveClientVersion(request, clientUrl);
  if (clientVersion !== CLIENT_COMPILED_VERSION) {
    throw new Error(
      `The deployed Client compiled version ${clientVersion} is not the approved #559 tuple's `
      + `Client compiled ${CLIENT_COMPILED_VERSION}`,
    );
  }
  const url = agentURLOf(serviceUrl, '/capabilities');
  const response = await request.get(url, {
    headers: {
      Authorization: authorization,
      [CLIENT_VERSION_HEADER]: String(clientVersion),
      Accept: 'application/json',
    },
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  const status = response.status();
  const body = await jsonBody(response);
  if (status !== 200) {
    const detail = isRecord(body)
      ? JSON.stringify({ error: body.error, minimum_client_version: body.minimum_client_version })
      : '(the refusal carried no JSON object)';
    throw new Error(
      `The deployed Agent capabilities probe at the live Client version ${clientVersion} failed: `
      + `GET ${url} answered HTTP ${status} ${detail}. The chat floor cannot be selected without `
      + 'a readable checkpoint-memory capability response',
    );
  }
  const capabilities = parseAgentCapabilities(body, `GET ${url}`);
  if (capabilities.minClientVersion !== CHAT_CLIENT_FLOOR) {
    throw new Error(
      `The deployed Agent capability states min_client_version ${capabilities.minClientVersion}; `
      + `the approved #559 tuple is ${CHAT_CLIENT_FLOOR}`,
    );
  }
  if (clientVersion < capabilities.minClientVersion
    || clientVersion < capabilities.durableCheckpoint.minClientVersion
    || clientVersion < capabilities.checkpointMemory.minClientVersion
    || clientVersion < capabilities.structuredProposals.minClientVersion
    || clientVersion < capabilities.taskActivity.minClientVersion) {
    throw new Error(
      `The deployed Client version ${clientVersion} is below a capability floor the #559 tuple requires`,
    );
  }
  agentClientVersionFloor = capabilities.minClientVersion;
  return capabilities.minClientVersion;
}

export interface ServiceDeployment {
  readonly serviceCommit: string;
  readonly imageDigest: string;
  readonly minimumClientVersion: number;
  readonly schemaVersion: number;
}

/**
 * Read the Service's own deployment statement: `/health` floor 27, `/readyz`
 * schema version 34 (journal 41 is Service-owned; `/readyz` exposes the schema
 * version only). A `minimum_client_version` other than 27 refuses the tuple.
 */
export async function readServiceDeployment(
  request: APIRequestContext,
  serviceUrl: string,
): Promise<ServiceDeployment> {
  const origin = serviceUrl.replace(/\/+$/, '');
  const healthUrl = `${origin}/health`;
  const healthResponse = await request.get(healthUrl, { timeout: AGENT_READ_TIMEOUT_MS });
  if (healthResponse.status() !== 200) {
    throw new Error(`GET ${healthUrl} answered HTTP ${healthResponse.status()} instead of the Service health`);
  }
  const health = assertRecord(await jsonBody(healthResponse), `GET ${healthUrl}`, 'health body');
  const minimumClientVersion = assertInteger(health.minimum_client_version, `GET ${healthUrl}`, 'minimum_client_version');
  if (minimumClientVersion !== SERVICE_GLOBAL_FLOOR) {
    throw new Error(
      `The Service global compiled floor is ${minimumClientVersion}; the approved #559 tuple is ${SERVICE_GLOBAL_FLOOR}`,
    );
  }
  const readyUrl = `${origin}/readyz`;
  const readyResponse = await request.get(readyUrl, { timeout: AGENT_READ_TIMEOUT_MS });
  const ready = assertRecord(await jsonBody(readyResponse), `GET ${readyUrl}`, 'ready body');
  if (readyResponse.status() !== 200) {
    throw new Error(`GET ${readyUrl} answered HTTP ${readyResponse.status()} (${JSON.stringify(ready)})`);
  }
  const schemaVersion = assertInteger(ready.schema_version, `GET ${readyUrl}`, 'schema_version');
  if (schemaVersion !== SERVICE_SCHEMA_VERSION) {
    throw new Error(
      `The Service schema_version is ${schemaVersion}; the approved #559 Recovery-A target is ${SERVICE_SCHEMA_VERSION}`,
    );
  }
  return {
    serviceCommit: assertString(health.service_commit, `GET ${healthUrl}`, 'service_commit'),
    imageDigest: assertString(health.image_digest, `GET ${healthUrl}`, 'image_digest'),
    minimumClientVersion,
    schemaVersion,
  };
}

/** Read the public Agent readiness (`/chat/readyz`) and require a ready 200. */
export async function assertAgentReady(
  request: APIRequestContext,
  serviceUrl: string,
): Promise<Record<string, unknown>> {
  const url = agentURLOf(serviceUrl, '/readyz');
  const response = await request.get(url, { timeout: AGENT_READ_TIMEOUT_MS });
  const body = await jsonBody(response);
  if (response.status() !== 200) {
    throw new Error(
      `The deployed Agent readiness precondition failed: GET ${url} answered HTTP ${response.status()} `
      + `(${JSON.stringify(body)}). The checkpoint-memory schema/readiness boundary is not ready`,
    );
  }
  return assertRecord(body, `GET ${url}`, 'ready body');
}

// ---------------------------------------------------------------------------------------------
// Shapes.
// ---------------------------------------------------------------------------------------------

export interface TextPart {
  readonly type: 'text';
  readonly text: string;
}

export interface ImagePart {
  readonly type: 'image';
  readonly image_id: string;
  readonly mime_type: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly alt: string | null;
}

export interface TaskCardChild {
  readonly role: 'assistant';
  readonly text: string;
  readonly state: 'done' | 'failed';
}

export type TaskActivityToolName = 'query_wardrobe' | 'get_weather';
export type TaskActivityAcceptedState = 'done' | 'failed';
export type TaskActivityLiveState = 'running' | 'done' | 'failed';

/** One O7 accepted compact child-tool row: safe names/state only, no arguments/results. */
export interface TaskActivityEntry {
  readonly activity_id: string;
  readonly tool_name: TaskActivityToolName;
  readonly state: TaskActivityAcceptedState;
}

/** Optional O7 `TaskCardPart.tool_activity` envelope (terminal rows only). */
export interface TaskCardToolActivity {
  readonly version: 1;
  readonly entries: readonly TaskActivityEntry[];
  readonly truncated: boolean;
  readonly incomplete?: boolean;
}

export interface TaskCardPart {
  readonly type: 'task_card';
  readonly task_id: string;
  readonly title: string;
  /** Optional Agent-public bounded identifier (≤64 lowercase, `^[a-z][a-z0-9_-]*$`). */
  readonly subagent_type?: string;
  readonly state: 'done' | 'failed';
  readonly children: readonly TaskCardChild[];
  /** Optional O7 additive envelope; absent means the existing summary-only fallback. */
  readonly tool_activity?: TaskCardToolActivity;
}

export interface DisclosedCost {
  readonly credits: number;
  readonly label: string;
}

/** One immutable, proposal-time garment preview descriptor (#563). Data only. */
export interface GarmentPreviewItem {
  readonly item_id: string;
  readonly name: string;
  readonly image_id: string;
}

/** Optional payload on a new nonlegacy vto.start ActionPart; at most 4,096 UTF-8 bytes. */
export interface GarmentPreview {
  readonly items: readonly GarmentPreviewItem[];
}

export interface ActionPart {
  readonly type: 'action';
  readonly action_id: string;
  readonly kind: 'vto.start' | 'wardrobe.add_item';
  readonly state: CardState;
  readonly disclosed_cost: DisclosedCost | null;
  readonly summary: string;
  /**
   * #559 VTO outcome-projection amendment: typed UUID | null. Non-null only for a
   * submitted `vto.start` action part (the accepted generation id); null for every
   * non-submitted VTO state, a legacy card and every wardrobe action. This is a
   * client-reported Service reference, not proof of ownership or existence.
   */
  readonly effect_id: string | null;
  /**
   * #563 optional immutable proposal-time garment preview. Only valid on a
   * nonlegacy `vto.start`; absent on old/legacy/wardrobe actions and whenever the
   * read parser drops a malformed/over-bound/duplicate/unsupported preview.
   */
  readonly preview?: GarmentPreview;
  /** Migrated v7 card: history only, no decision was recorded, never actionable. */
  readonly legacy?: true;
}

export interface ToolCallPart {
  readonly type: 'tool_call';
  readonly tool_call_id: string;
  readonly name: string;
  readonly args: unknown;
  readonly args_truncated?: true;
}

export interface ToolResultPart {
  readonly type: 'tool_result';
  readonly tool_call_id: string;
  readonly name: string;
  readonly text: string;
  readonly state: 'done' | 'failed';
}

/**
 * One structured wardrobe image reference (owned Service ids plus a bounded caption).
 * The descriptor carries no URL, signed URL, data URL or base64 payload.
 */
export interface ImageActivityImage {
  readonly image_id: string;
  readonly item_id: string;
  readonly name: string;
}

/**
 * The public structured image activity projected from a successful root
 * `show_wardrobe_images` tool result: 1..4 owned image references, placed after the
 * tool_result and preserving the existing tool_call/tool_result parts.
 */
export interface ImageActivityPart {
  readonly type: 'image_activity';
  readonly images: readonly ImageActivityImage[];
}

export const IMAGE_ACTIVITY_NAME_MAX = 200;

/** Optional task-context facts on `event: tool` (task start) and `task_activity`; same bounds as task args. */
export const SUBAGENT_TYPE_MAX = 64;
export const TASK_EVENT_TITLE_MAX = 200;
export const TASK_EVENT_DESCRIPTION_MAX = 200;
export const SUBAGENT_TYPE_IDENTIFIER = /^[a-z][a-z0-9_-]*$/;

export type MessagePart =
  | TextPart
  | ImagePart
  | TaskCardPart
  | ActionPart
  | ToolCallPart
  | ToolResultPart
  | ImageActivityPart;

export type UserMessagePart = TextPart | ImagePart;

export interface MessageView {
  readonly message_id: string;
  readonly parent_id: string | null;
  readonly role: 'user' | 'assistant';
  readonly status: string;
  readonly parts: readonly MessagePart[];
  readonly version: number;
  readonly reply_id: string | null;
  readonly created_at: string;
  readonly terminal_at: string | null;
  readonly error_code: string | null;
}

export interface ReplySummary {
  readonly reply_id: string;
  readonly assistant_message_id: string;
  readonly status: string;
  readonly terminal: boolean;
}

export interface ThreadSummary {
  readonly thread_id: string;
  readonly title: string | null;
  readonly title_source: string | null;
  readonly title_version: number;
  readonly created_at: string;
  readonly last_activity_at: string;
  readonly default_head_id: string | null;
  readonly latest_reply: ReplySummary | null;
}

export interface ReplyView {
  readonly reply_id: string;
  readonly conversation_id: string;
  readonly message: MessageView;
  readonly status: string;
  readonly terminal: boolean;
}

export interface AdmissionReceipt {
  readonly conversation_id: string;
  readonly turn_id: string;
  readonly user_message_id: string;
  readonly assistant_message_id: string;
  readonly reply_id: string;
  readonly duplicate: boolean;
}

export interface DeletionCleanup {
  readonly state: 'pending_cleanup' | 'failed' | 'complete';
  readonly retryable: boolean;
  readonly next_retry_at: string | null;
}

export interface DeletionReceipt {
  readonly thread_id: string;
  readonly deleted_at: string;
  readonly cleanup: DeletionCleanup;
}

export interface DeleteThreadAnswer {
  readonly thread_id: string;
  readonly deleted: true;
  readonly deleted_at: string;
  readonly outcome: 'deleted' | 'already_deleted';
  readonly cleanup: DeletionCleanup;
}

function parseDisclosedCost(value: unknown, where: string): DisclosedCost | null {
  if (value === null) return null;
  const raw = assertRecord(value, where, 'disclosed_cost');
  return {
    credits: assertInteger(raw.credits, where, 'disclosed_cost.credits', 0),
    label: assertString(raw.label, where, 'disclosed_cost.label'),
  };
}

function parseTaskCardChild(value: unknown, where: string): TaskCardChild {
  const raw = assertRecord(value, where, 'task_card child');
  if (raw.role !== 'assistant') {
    throw new Error(`${where}: a task_card child role is ${JSON.stringify(raw.role)}; only a visible assistant summary is published`);
  }
  const text = assertString(raw.text, where, 'task_card child text');
  if (text.length > 2000) throw new Error(`${where}: task_card child text is over the 2000-char bound`);
  if (raw.state !== 'done' && raw.state !== 'failed') {
    throw new Error(`${where}: task_card child state is ${JSON.stringify(raw.state)}`);
  }
  return { role: 'assistant', text, state: raw.state };
}

/**
 * Parse the structured `image_activity.images[]` descriptors (and the optional
 * `images` member of a successful `show_wardrobe_images` `tool` SSE end frame).
 * Every descriptor is exactly `{image_id, item_id, name}`: canonical UUID ids and a
 * bounded caption, with no URL/base64 field. The array carries 1..4 references.
 */
function parseImageActivityImages(value: unknown, where: string): readonly ImageActivityImage[] {
  if (!Array.isArray(value)) throw new Error(`${where}: images is not an array`);
  if (value.length < 1 || value.length > 4) {
    throw new Error(`${where}: images must carry 1..4 wardrobe image references (got ${value.length})`);
  }
  return value.map((entry, index) => {
    const raw = assertRecord(entry, `${where} images[${index}]`, 'image_activity image');
    const keys = Object.keys(raw).sort();
    if (keys.length !== 3 || keys[0] !== 'image_id' || keys[1] !== 'item_id' || keys[2] !== 'name') {
      throw new Error(
        `${where} images[${index}]: expected exactly {image_id, item_id, name} with no URL or payload field `
        + `(got [${keys.join(', ')}])`,
      );
    }
    const imageId = assertUuid(raw.image_id, `${where} images[${index}]`, 'image_id');
    const itemId = assertUuid(raw.item_id, `${where} images[${index}]`, 'item_id');
    if (typeof raw.name !== 'string' || raw.name.length < 1) {
      throw new Error(`${where} images[${index}]: name is not a non-empty string (${JSON.stringify(raw.name)})`);
    }
    if (raw.name.length > IMAGE_ACTIVITY_NAME_MAX) {
      throw new Error(`${where} images[${index}]: name is over the ${IMAGE_ACTIVITY_NAME_MAX}-char bound`);
    }
    return { image_id: imageId, item_id: itemId, name: raw.name };
  });
}

/** Strict O7 accepted `TaskCardPart.tool_activity` envelope (terminal, bounded, deduped). */
function parseTaskCardToolActivity(value: unknown, where: string): TaskCardToolActivity {
  const raw = assertRecord(value, where, 'task_card.tool_activity');
  const permitted = new Set(['version', 'entries', 'truncated', 'incomplete']);
  for (const key of Object.keys(raw)) {
    if (!permitted.has(key)) {
      throw new Error(`${where}: task_card.tool_activity carries the unexpected field ${JSON.stringify(key)}`);
    }
  }
  for (const required of ['version', 'entries', 'truncated']) {
    if (!Object.hasOwn(raw, required)) {
      throw new Error(`${where}: task_card.tool_activity is missing ${JSON.stringify(required)}`);
    }
  }
  if (raw.version !== TASK_ACTIVITY_VERSION) {
    throw new Error(`${where}: task_card.tool_activity.version is ${JSON.stringify(raw.version)}`);
  }
  if (typeof raw.truncated !== 'boolean') {
    throw new Error(`${where}: task_card.tool_activity.truncated is not a boolean`);
  }
  if (Object.hasOwn(raw, 'incomplete') && typeof raw.incomplete !== 'boolean') {
    throw new Error(`${where}: task_card.tool_activity.incomplete is not a boolean`);
  }
  if (!Array.isArray(raw.entries)) {
    throw new Error(`${where}: task_card.tool_activity.entries is not an array`);
  }
  if (raw.entries.length > TASK_ACTIVITY_MAX_PER_TASK) {
    throw new Error(
      `${where}: task_card.tool_activity carries ${raw.entries.length} entries; at most ${TASK_ACTIVITY_MAX_PER_TASK} per task`,
    );
  }
  const seen = new Set<string>();
  const entries = raw.entries.map((value: unknown, index: number): TaskActivityEntry => {
    const entryWhere = `${where} task_card.tool_activity.entries[${index}]`;
    const entry = assertRecord(value, entryWhere, 'task activity entry');
    const keys = Object.keys(entry).sort();
    if (keys.length !== 3 || keys[0] !== 'activity_id' || keys[1] !== 'state' || keys[2] !== 'tool_name') {
      throw new Error(
        `${entryWhere}: expected exactly {activity_id, tool_name, state} with no arguments or result fields `
        + `(got [${keys.join(', ')}])`,
      );
    }
    const activityId = assertUuid(entry.activity_id, entryWhere, 'activity_id');
    if (seen.has(activityId)) throw new Error(`${entryWhere}: duplicate activity_id ${activityId}`);
    seen.add(activityId);
    if (
      typeof entry.tool_name !== 'string'
      || !(TASK_ACTIVITY_TOOL_NAMES as readonly unknown[]).includes(entry.tool_name)
    ) {
      throw new Error(`${entryWhere}: tool_name is ${JSON.stringify(entry.tool_name)}, not query_wardrobe/get_weather`);
    }
    if (
      typeof entry.state !== 'string'
      || !(TASK_ACTIVITY_ACCEPTED_STATES as readonly unknown[]).includes(entry.state)
    ) {
      throw new Error(`${entryWhere}: state is ${JSON.stringify(entry.state)}; accepted rows are done/failed only`);
    }
    return {
      activity_id: activityId,
      tool_name: entry.tool_name as TaskActivityToolName,
      state: entry.state as TaskActivityAcceptedState,
    };
  });
  if (Buffer.byteLength(JSON.stringify(raw), 'utf8') > TASK_ACTIVITY_MAX_ENVELOPE_BYTES) {
    throw new Error(
      `${where}: task_card.tool_activity envelope exceeds the ${TASK_ACTIVITY_MAX_ENVELOPE_BYTES}-byte bound`,
    );
  }
  return {
    version: 1,
    entries,
    truncated: raw.truncated,
    ...(Object.hasOwn(raw, 'incomplete') ? { incomplete: raw.incomplete as boolean } : {}),
  };
}

/**
 * Tolerant read parser for the optional #563 garment preview. It is strict about
 * the closed shape and bounds but never throws: null means the whole optional
 * preview is dropped while the enclosing ActionPart stays readable. Only the
 * allowlisted item_id/name/image_id values are copied; no URL/object-key/secret
 * or other extra field survives.
 */
export function parseGarmentPreview(value: unknown): GarmentPreview | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== 1 || keys[0] !== 'items') return null;
  if (!Array.isArray(value.items)) return null;
  if (value.items.length < 1 || value.items.length > GARMENT_PREVIEW_MAX_ITEMS) return null;
  const serializedKeys = [...GARMENT_PREVIEW_ITEM_KEYS].sort().join(',');
  const seenItemIds = new Set<string>();
  const items: GarmentPreviewItem[] = [];
  for (const entry of value.items) {
    if (!isRecord(entry)) return null;
    if (Object.keys(entry).sort().join(',') !== serializedKeys) return null;
    const itemId = entry.item_id;
    const imageId = entry.image_id;
    const name = entry.name;
    if (!isUuid(itemId) || !isUuid(imageId) || typeof name !== 'string') return null;
    const codePoints = Array.from(name).length;
    if (codePoints < 1 || codePoints > GARMENT_PREVIEW_NAME_MAX_CODE_POINTS) return null;
    if (seenItemIds.has(itemId)) return null;
    seenItemIds.add(itemId);
    items.push({ item_id: itemId, name, image_id: imageId });
  }
  let serialized: string;
  try {
    const valueAsJson = JSON.stringify(value);
    if (typeof valueAsJson !== 'string') return null;
    serialized = valueAsJson;
  } catch {
    return null;
  }
  if (Buffer.byteLength(serialized, 'utf8') > GARMENT_PREVIEW_MAX_SERIALIZED_UTF8_BYTES) return null;
  return { items };
}

function parsePart(value: unknown, where: string): MessagePart {
  if (!isRecord(value) || typeof value.type !== 'string') {
    throw new Error(`${where}: a message part is not an object with a string type (${JSON.stringify(value)})`);
  }
  switch (value.type) {
    case 'text':
      if (typeof value.text !== 'string') throw new Error(`${where}: a text part has no string text`);
      return { type: 'text', text: value.text };
    case 'image':
      return {
        type: 'image',
        image_id: assertString(value.image_id, where, 'image.image_id'),
        mime_type: assertString(value.mime_type, where, 'image.mime_type'),
        width: value.width === null ? null : assertInteger(value.width, where, 'image.width', 0),
        height: value.height === null ? null : assertInteger(value.height, where, 'image.height', 0),
        alt: value.alt === null ? null : assertString(value.alt, where, 'image.alt'),
      };
    case 'task_card': {
      const title = assertString(value.title, where, 'task_card.title');
      if (title.length > 200) throw new Error(`${where}: task_card.title is over the 200-char bound`);
      if (value.state !== 'done' && value.state !== 'failed') {
        throw new Error(`${where}: task_card.state is ${JSON.stringify(value.state)}`);
      }
      if (!Array.isArray(value.children)) throw new Error(`${where}: task_card.children is not an array`);
      if (value.children.length > 1) {
        throw new Error(`${where}: task_card.children carries ${value.children.length} entries; at most one visible child summary is published`);
      }
      let subagentType: string | undefined;
      if (Object.hasOwn(value, 'subagent_type')) {
        const rawSubagent = value.subagent_type;
        if (
          typeof rawSubagent !== 'string'
          || rawSubagent.length < 1
          || rawSubagent.length > SUBAGENT_TYPE_MAX
          || !SUBAGENT_TYPE_IDENTIFIER.test(rawSubagent)
        ) {
          throw new Error(
            `${where}: task_card.subagent_type is not a lowercase identifier of at most `
            + `${SUBAGENT_TYPE_MAX} chars (${JSON.stringify(rawSubagent)})`,
          );
        }
        subagentType = rawSubagent;
      }
      let toolActivity: TaskCardToolActivity | undefined;
      if (Object.hasOwn(value, 'tool_activity')) {
        toolActivity = parseTaskCardToolActivity(value.tool_activity, `${where} task_card.tool_activity`);
      }
      return {
        type: 'task_card',
        task_id: assertString(value.task_id, where, 'task_card.task_id'),
        title,
        ...(subagentType === undefined ? {} : { subagent_type: subagentType }),
        state: value.state,
        children: value.children.map((child, index) => parseTaskCardChild(child, `${where} task_card.children[${index}]`)),
        ...(toolActivity === undefined ? {} : { tool_activity: toolActivity }),
      };
    }
    case 'image_activity': {
      const keys = Object.keys(value).sort();
      if (keys.length !== 2 || keys[0] !== 'images' || keys[1] !== 'type') {
        throw new Error(
          `${where}: image_activity carries the keys [${keys.join(', ')}], expected exactly [images, type]`,
        );
      }
      return { type: 'image_activity', images: parseImageActivityImages(value.images, `${where} image_activity`) };
    }
    case 'action': {
      if (value.kind !== 'vto.start' && value.kind !== 'wardrobe.add_item') {
        throw new Error(`${where}: action.kind is ${JSON.stringify(value.kind)}`);
      }
      if (!(CARD_STATES_LOCAL as readonly string[]).includes(String(value.state))) {
        throw new Error(`${where}: action.state is ${JSON.stringify(value.state)}`);
      }
      if (Object.hasOwn(value, 'approval_id')) {
        throw new Error(`${where}: action.approval_id is retired; an API card has no approval id or gate`);
      }
      const effectId = validatePublicActionEffectId(value, where);
      const summary = assertString(value.summary, where, 'action.summary');
      if (summary.length > 1000) throw new Error(`${where}: action.summary is over the 1000-char bound`);
      // #563 optional preview: only a new nonlegacy vto.start may carry it; a
      // malformed/over-bound/duplicate/unsupported preview is dropped in full while
      // the action remains valid. Old, legacy and wardrobe cards never get one.
      let preview: GarmentPreview | undefined;
      if (value.legacy !== true && value.kind === 'vto.start' && Object.hasOwn(value, 'preview')) {
        const parsedPreview = parseGarmentPreview(value.preview);
        if (parsedPreview !== null) preview = parsedPreview;
      }
      return {
        type: 'action',
        action_id: assertUuid(value.action_id, where, 'action.action_id'),
        kind: value.kind,
        state: value.state as CardState,
        disclosed_cost: parseDisclosedCost(value.disclosed_cost, where),
        summary,
        effect_id: effectId,
        ...(value.legacy === true ? { legacy: true as const } : {}),
        ...(preview === undefined ? {} : { preview }),
      };
    }
    case 'tool_call': {
      const toolCallId = assertString(value.tool_call_id, where, 'tool_call.tool_call_id');
      const name = assertString(value.name, where, 'tool_call.name');
      if (isReservedProposalToolName(name)) {
        throw new Error(`${where}: reserved proposal tool ${JSON.stringify(name)} must be suppressed from generic tool_call parts`);
      }
      const truncated = value.args_truncated;
      if (truncated !== undefined && typeof truncated !== 'boolean') {
        throw new Error(`${where}: tool_call.args_truncated is not a boolean`);
      }
      if (value.args === null) {
        if (truncated !== true) {
          throw new Error(`${where}: tool_call.args is null without args_truncated: true`);
        }
        return { type: 'tool_call', tool_call_id: toolCallId, name, args: null, args_truncated: true };
      }
      if (truncated === true) throw new Error(`${where}: tool_call.args is present but args_truncated is true`);
      let encoded: string;
      try {
        encoded = JSON.stringify(value.args);
      } catch {
        throw new Error(`${where}: tool_call.args is not JSON-serializable`);
      }
      if (encoded === undefined) throw new Error(`${where}: tool_call.args is not JSON-serializable`);
      if (Buffer.byteLength(encoded, 'utf8') > 4096) {
        throw new Error(`${where}: tool_call.args is over the 4096-byte canonical bound`);
      }
      return { type: 'tool_call', tool_call_id: toolCallId, name, args: value.args };
    }
    case 'tool_result': {
      const text = assertString(value.text, where, 'tool_result.text');
      if (Buffer.byteLength(text, 'utf8') > 16_384) {
        throw new Error(`${where}: tool_result.text is over the 16384-byte bound`);
      }
      if (value.state !== 'done' && value.state !== 'failed') {
        throw new Error(`${where}: tool_result.state is ${JSON.stringify(value.state)}`);
      }
      const name = assertString(value.name, where, 'tool_result.name');
      if (isReservedProposalToolName(name)) {
        throw new Error(`${where}: reserved proposal tool ${JSON.stringify(name)} must be suppressed from generic tool_result parts`);
      }
      return {
        type: 'tool_result',
        tool_call_id: assertString(value.tool_call_id, where, 'tool_result.tool_call_id'),
        name,
        text,
        state: value.state,
      };
    }
    default:
      throw new Error(`${where}: unknown message part type ${JSON.stringify(value.type)}`);
  }
}

export function parseMessageView(value: unknown, where: string): MessageView {
  const raw = assertRecord(value, where, 'message');
  const role = raw.role;
  if (role !== 'user' && role !== 'assistant') {
    throw new Error(`${where}: message.role is ${JSON.stringify(role)}`);
  }
  const status = assertString(raw.status, where, 'message.status');
  if (role === 'user' && status !== 'complete') {
    throw new Error(`${where}: a user message's status is ${JSON.stringify(status)}, expected complete`);
  }
  if (role === 'assistant' && !(ASSISTANT_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`${where}: assistant status ${JSON.stringify(status)} is not one of the six published statuses`);
  }
  const partsRaw = raw.parts;
  if (!Array.isArray(partsRaw)) throw new Error(`${where}: message.parts is not an array`);
  const parts = partsRaw.map((part, index) => parsePart(part, `${where} part ${index}`));
  let taskActivityCount = 0;
  const seenTaskActivityIds = new Set<string>();
  for (const part of parts) {
    if (part.type !== 'task_card' || part.tool_activity === undefined) continue;
    for (const entry of part.tool_activity.entries) {
      if (seenTaskActivityIds.has(entry.activity_id)) {
        throw new Error(`${where}: duplicate activity_id ${entry.activity_id} across task cards in one reply`);
      }
      seenTaskActivityIds.add(entry.activity_id);
    }
    taskActivityCount += part.tool_activity.entries.length;
  }
  if (taskActivityCount > TASK_ACTIVITY_MAX_PER_REPLY) {
    throw new Error(
      `${where}: message carries ${taskActivityCount} task tool_activity entries; at most ${TASK_ACTIVITY_MAX_PER_REPLY} per reply`,
    );
  }
  return {
    message_id: assertUuid(raw.message_id, where, 'message.message_id'),
    parent_id: assertNullableUuid(raw.parent_id, where, 'message.parent_id'),
    role,
    status,
    parts,
    version: assertInteger(raw.version, where, 'message.version', 1),
    reply_id: assertNullableUuid(raw.reply_id, where, 'message.reply_id'),
    created_at: assertString(raw.created_at, where, 'message.created_at'),
    terminal_at: assertNullableString(raw.terminal_at, where, 'message.terminal_at'),
    error_code: assertNullableString(raw.error_code, where, 'message.error_code'),
  };
}

export function isReplyTerminal(status: string): boolean {
  return (TERMINAL_REPLY_STATUSES as readonly string[]).includes(status);
}

export function parseReplyView(value: unknown, where: string): ReplyView {
  const raw = assertRecord(value, where, 'ReplyView');
  const message = parseMessageView(raw.message, `${where} message`);
  const replyId = assertUuid(raw.reply_id, where, 'reply_id');
  if (message.message_id !== replyId) {
    throw new Error(`${where}: reply_id ${replyId} is not the message's own id ${message.message_id}`);
  }
  return {
    reply_id: replyId,
    conversation_id: assertUuid(raw.conversation_id, where, 'conversation_id'),
    message,
    status: message.status,
    terminal: isReplyTerminal(message.status),
  };
}

export type VtoOutcomeStatus = 'Pending' | 'Processing' | 'Complete' | 'Failed';

/**
 * The existing owner-scoped `GET /vto/generations/{generation_id}` read the Client
 * projects into the existing submitted VTO card (approved outcome-projection
 * amendment, contract §6.1). No new Service response field is assumed: this is the
 * existing `VtoStatusResponse` shape the Service already serves.
 */
export interface VtoOutcomeRead {
  readonly generationId: string;
  readonly status: VtoOutcomeStatus;
  readonly stateVersion: number;
  readonly imageId: string | null;
  readonly url: string | null;
  /** Service allows nullable rendition entries; the Client treats null/empty as absent. */
  readonly urls: Readonly<Record<string, string | null>> | null;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly promptUsed: string | null;
  readonly rating: number | null;
}

/** The exact Service `POST /vto/generations` 202 response shape. */
export interface VtoGenerateResponse {
  readonly generation_id: string;
  readonly outfit_id: string;
}

/**
 * Strict reader for the Service generation acceptance response
 * `VtoGenerateResponseSchema`: both ids are required canonical UUIDs and the
 * closed object carries exactly generation_id and outfit_id. The request
 * selector (`outfit_id` OR `wearable_item_ids`) is never part of this response.
 */
export function parseVtoGenerateResponse(value: unknown, where: string): VtoGenerateResponse {
  const raw = assertRecord(value, where, 'VtoGenerateResponse');
  const keys = Object.keys(raw).sort();
  if (keys.length !== 2 || keys[0] !== 'generation_id' || keys[1] !== 'outfit_id') {
    throw new Error(
      `${where}: VtoGenerateResponse carries keys [${keys.join(', ')}], expected exactly [generation_id, outfit_id]`,
    );
  }
  return {
    generation_id: assertUuid(raw.generation_id, where, 'generation_id'),
    outfit_id: assertUuid(raw.outfit_id, where, 'outfit_id'),
  };
}

/**
 * Mirrors the Client's image-choice fallback (`urls.display ?? urls.original ?? url`),
 * treating null and empty values as absent. The URL is memory-only; callers compare
 * stable identity (image id / URL path) rather than signed query strings.
 */
export function vtoOutcomeImageUrlOf(outcome: VtoOutcomeRead): string | null {
  const display = outcome.urls?.display;
  if (typeof display === 'string' && display.length > 0) return display;
  const original = outcome.urls?.original;
  if (typeof original === 'string' && original.length > 0) return original;
  return outcome.url !== null && outcome.url.length > 0 ? outcome.url : null;
}

export type VtoResultRenditionKind = 'display' | 'original' | 'url';

export interface VtoResultRenditionCandidate {
  readonly kind: VtoResultRenditionKind;
  readonly url: string;
}

export interface VtoResultRenditionMatch extends VtoResultRenditionCandidate {
  readonly origin: string;
  readonly pathname: string;
}

/**
 * All signed result-rendition URLs a Client may have painted from an outcome
 * carrying this imageId. `display` and `original` are both admitted: the Client
 * prefers display, but may already have rendered original from an earlier read
 * because the Service enqueues the display derivative asynchronously in the same
 * transaction that marks the generation Complete. The retained `url` is the
 * documented original fallback. `thumb` is not a result-image rendition, and a
 * non-Complete outcome or a missing imageId yields no candidates.
 */
export function vtoOutcomeResultRenditionCandidates(outcome: VtoOutcomeRead): readonly VtoResultRenditionCandidate[] {
  if (outcome.status !== 'Complete' || outcome.imageId === null) return [];
  const candidates: VtoResultRenditionCandidate[] = [];
  const pushIfSigned = (kind: VtoResultRenditionKind, url: string | null | undefined): void => {
    if (typeof url === 'string' && url.length > 0 && signedResultImageUrl(url) !== null) {
      candidates.push({ kind, url });
    }
  };
  const display = outcome.urls?.display;
  pushIfSigned('display', display);
  const original = outcome.urls?.original;
  pushIfSigned('original', original);
  pushIfSigned('url', outcome.url);
  return candidates;
}

/**
 * A result image URL must be an https URL with a nonempty query signature and no
 * embedded credentials or fragment. Service signs each rendition with its own
 * query, so callers compare only the normalized origin and pathname; the signed
 * query strings are intentionally never compared across independent GETs.
 */
function signedResultImageUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username.length > 0 || url.password.length > 0 || url.hash.length > 0) {
    return null;
  }
  if (url.search.length <= 1) return null;
  if (![...url.searchParams.values()].some((value) => value.length > 0)) return null;
  return url;
}

/**
 * Match the painted VTO result against any permitted rendition of the SAME
 * outcome image. Returns null for mismatched data-image-id, unsigned or malformed
 * URLs, foreign origins, arbitrary same-origin paths, or a non-Complete/no-image
 * outcome. This is deliberately a strict origin+pathname allowlist: neither an
 * unrelated object path nor an unsupported rendition (for example `thumb`) passes.
 */
export function matchVtoResultRendition(
  outcome: VtoOutcomeRead,
  renderedSrc: string | null | undefined,
  renderedImageId: string | null | undefined,
): VtoResultRenditionMatch | null {
  if (outcome.status !== 'Complete' || outcome.imageId === null || !isUuid(outcome.imageId)) return null;
  if (renderedImageId !== outcome.imageId) return null;
  if (typeof renderedSrc !== 'string' || renderedSrc.length === 0) return null;
  const renderedUrl = signedResultImageUrl(renderedSrc);
  if (renderedUrl === null) return null;
  for (const candidate of vtoOutcomeResultRenditionCandidates(outcome)) {
    const oracleUrl = signedResultImageUrl(candidate.url);
    if (oracleUrl === null) continue;
    if (renderedUrl.origin === oracleUrl.origin && renderedUrl.pathname === oracleUrl.pathname) {
      return {
        kind: candidate.kind,
        url: candidate.url,
        origin: oracleUrl.origin,
        pathname: oracleUrl.pathname,
      };
    }
  }
  return null;
}

export function parseVtoOutcomeRead(value: unknown, where: string): VtoOutcomeRead {
  const raw = assertRecord(value, where, 'VtoStatusResponse');
  const status = raw.status;
  if (status !== 'Pending' && status !== 'Processing' && status !== 'Complete' && status !== 'Failed') {
    throw new Error(`${where}: status is ${JSON.stringify(status)}; not one of the four Service VTO outcomes`);
  }
  let urls: Readonly<Record<string, string | null>> | null = null;
  if (raw.urls !== null) {
    const rawUrls = assertRecord(raw.urls, where, 'urls');
    for (const [name, url] of Object.entries(rawUrls)) {
      if (url !== null && typeof url !== 'string') {
        throw new Error(`${where}: urls.${name} is neither a string nor null`);
      }
    }
    urls = rawUrls as Record<string, string | null>;
  }
  if (raw.url !== null && typeof raw.url !== 'string') {
    throw new Error(`${where}: url is neither a string nor null (${JSON.stringify(raw.url)})`);
  }
  const rating = raw.rating;
  if (rating !== null && (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 0 || rating > 5)) {
    throw new Error(`${where}: rating is ${JSON.stringify(rating)}; expected null or an integer 0..5`);
  }
  return {
    generationId: assertUuid(raw.generation_id, where, 'generation_id'),
    status,
    stateVersion: assertInteger(raw.state_version, where, 'state_version', 1),
    imageId: raw.imageId === null ? null : assertUuid(raw.imageId, where, 'imageId'),
    url: raw.url as string | null,
    urls,
    errorMessage: raw.error_message === null || raw.error_message === undefined
      ? null : assertString(raw.error_message, where, 'error_message'),
    createdAt: assertString(raw.created_at, where, 'created_at'),
    promptUsed: raw.prompt_used === null || raw.prompt_used === undefined
      ? null : assertString(raw.prompt_used, where, 'prompt_used'),
    rating,
  };
}

export function parseAdmissionReceipt(
  value: unknown,
  where: string,
  expectedConversationId?: string,
): AdmissionReceipt {
  const raw = assertRecord(value, where, 'AdmissionReceipt');
  const conversationId = assertUuid(raw.conversation_id, where, 'conversation_id');
  if (expectedConversationId !== undefined && conversationId !== expectedConversationId) {
    throw new Error(`${where}: the receipt names conversation ${conversationId}, not ${expectedConversationId}`);
  }
  const assistantMessageId = assertUuid(raw.assistant_message_id, where, 'assistant_message_id');
  const replyId = assertUuid(raw.reply_id, where, 'reply_id');
  if (replyId !== assistantMessageId) {
    throw new Error(`${where}: reply_id ${replyId} is not assistant_message_id ${assistantMessageId}`);
  }
  return {
    conversation_id: conversationId,
    turn_id: assertString(raw.turn_id, where, 'turn_id'),
    user_message_id: assertUuid(raw.user_message_id, where, 'user_message_id'),
    assistant_message_id: assistantMessageId,
    reply_id: replyId,
    duplicate: assertBoolean(raw.duplicate, where, 'duplicate'),
  };
}

export function parseThreadSummary(value: unknown, where: string): ThreadSummary {
  const raw = assertRecord(value, where, 'ThreadSummary');
  let latestReply: ReplySummary | null = null;
  if (raw.latest_reply !== null && raw.latest_reply !== undefined) {
    const reply = assertRecord(raw.latest_reply, where, 'latest_reply');
    latestReply = {
      reply_id: assertString(reply.reply_id, where, 'latest_reply.reply_id'),
      assistant_message_id: assertString(reply.assistant_message_id, where, 'latest_reply.assistant_message_id'),
      status: assertString(reply.status, where, 'latest_reply.status'),
      terminal: reply.terminal === true,
    };
  }
  return {
    thread_id: assertString(raw.thread_id, where, 'thread_id'),
    title: raw.title === null || raw.title === undefined ? null : assertString(raw.title, where, 'title'),
    title_source: raw.title_source === null || raw.title_source === undefined
      ? null : assertString(raw.title_source, where, 'title_source'),
    title_version: assertInteger(raw.title_version, where, 'title_version', 1),
    created_at: assertString(raw.created_at, where, 'created_at'),
    last_activity_at: assertString(raw.last_activity_at, where, 'last_activity_at'),
    default_head_id: assertNullableString(raw.default_head_id, where, 'default_head_id'),
    latest_reply: latestReply,
  };
}

export function parseDeletionCleanup(value: unknown, where: string): DeletionCleanup {
  const raw = assertRecord(value, where, 'DeletionCleanup');
  const state = raw.state;
  if (state !== 'pending_cleanup' && state !== 'failed' && state !== 'complete') {
    throw new Error(`${where}: cleanup.state is ${JSON.stringify(state)}`);
  }
  return {
    state,
    retryable: assertBoolean(raw.retryable, where, 'cleanup.retryable'),
    next_retry_at: assertNullableString(raw.next_retry_at, where, 'cleanup.next_retry_at'),
  };
}

export function parseDeletionReceipt(value: unknown, where: string): DeletionReceipt {
  const raw = assertRecord(value, where, 'DeletionReceipt');
  return {
    thread_id: assertString(raw.thread_id, where, 'thread_id'),
    deleted_at: assertString(raw.deleted_at, where, 'deleted_at'),
    cleanup: parseDeletionCleanup(raw.cleanup, `${where} cleanup`),
  };
}

export function parseDeleteThreadAnswer(value: unknown, where: string): DeleteThreadAnswer {
  const raw = assertRecord(value, where, 'DELETE /chat/threads answer');
  if (raw.deleted !== true || (raw.outcome !== 'deleted' && raw.outcome !== 'already_deleted')) {
    throw new Error(`${where}: the delete answer is not the published deleted/already_deleted shape`);
  }
  return {
    thread_id: assertString(raw.thread_id, where, 'thread_id'),
    deleted: true,
    deleted_at: assertString(raw.deleted_at, where, 'deleted_at'),
    outcome: raw.outcome,
    cleanup: parseDeletionCleanup(raw.cleanup, `${where} cleanup`),
  };
}

// ---------------------------------------------------------------------------------------------
// Agent HTTP reads: directory and accepted history.
// ---------------------------------------------------------------------------------------------

function agentHeaders(headers: Record<string, string>, accept = 'application/json'): Record<string, string> {
  return { ...withAgentClientVersion(headers), Accept: accept };
}

export interface ThreadList {
  readonly threads: readonly ThreadSummary[];
  readonly pages: number;
}

/** Read every `GET /chat/threads` page through its opaque cursor. */
export async function listChatThreads(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<ThreadList> {
  const threads: ThreadSummary[] = [];
  let after: string | null = null;
  let lastCursor: string | null = null;
  let pages = 0;
  do {
    const query = new URLSearchParams({ limit: '100' });
    if (after !== null) query.set('cursor', after);
    const url = agentURLOf(serviceUrl, `/threads?${query.toString()}`);
    const response = await request.get(url, { headers: agentHeaders(headers), timeout: AGENT_READ_TIMEOUT_MS });
    if (response.status() !== 200) {
      throw new Error(`GET ${url} answered HTTP ${response.status()} instead of the owner thread list`);
    }
    const body = await jsonBody(response);
    if (!isRecord(body) || !Array.isArray(body.threads)) {
      throw new Error(`GET ${url} answered no threads array`);
    }
    for (const [index, raw] of body.threads.entries()) {
      threads.push(parseThreadSummary(raw, `GET ${url} threads[${index}]`));
    }
    const next = body.next_cursor;
    if (next !== null && (typeof next !== 'string' || next.length === 0)) {
      throw new Error(`GET ${url} answered next_cursor neither null nor a non-empty cursor`);
    }
    if (next !== null && next === lastCursor) throw new Error(`GET ${url} repeated cursor ${next}`);
    lastCursor = next;
    after = next;
    pages += 1;
    if (pages > 100) throw new Error(`GET ${url} did not finish within 100 thread pages`);
  } while (after !== null);
  return { threads, pages };
}

export async function getThread(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
): Promise<ThreadSummary> {
  const url = agentURLOf(serviceUrl, `/threads/${encodeURIComponent(conversationId)}`);
  const response = await request.get(url, { headers: agentHeaders(headers), timeout: AGENT_READ_TIMEOUT_MS });
  if (response.status() !== 200) throw new Error(`GET ${url} answered HTTP ${response.status()}`);
  const body = await jsonBody(response);
  if (!isRecord(body)) throw new Error(`GET ${url} answered no JSON object`);
  return parseThreadSummary(body.thread, `GET ${url} thread`);
}

export interface ThreadHistory {
  readonly conversationId: string;
  readonly viewCheckpointId: string;
  readonly defaultHeadId: string | null;
  readonly messages: readonly MessageView[];
  readonly pages: number;
}

interface ThreadHistoryPage {
  readonly conversationId: string;
  readonly viewCheckpointId: string;
  readonly defaultHeadId: string | null;
  readonly messages: MessageView[];
  readonly nextCursor: string | null;
}

function parseThreadHistoryPage(value: unknown, where: string): ThreadHistoryPage {
  const raw = assertRecord(value, where, 'history page');
  if (!Array.isArray(raw.messages)) throw new Error(`${where}: messages is not an array`);
  const next = raw.next_cursor;
  if (next !== null && (typeof next !== 'string' || next.length === 0)) {
    throw new Error(`${where}: next_cursor is neither null nor a non-empty cursor (${JSON.stringify(next)})`);
  }
  return {
    conversationId: assertUuid(raw.conversation_id, where, 'conversation_id'),
    viewCheckpointId: assertString(raw.view_checkpoint_id, where, 'view_checkpoint_id'),
    defaultHeadId: assertNullableUuid(raw.default_head_id, where, 'default_head_id'),
    messages: raw.messages.map((message, index) => parseMessageView(message, `${where} messages[${index}]`)),
    nextCursor: next,
  };
}

/**
 * Page the accepted conversation history (`GET /chat/threads/{id}/history`) until
 * `next_cursor` is null. Every page must state the same conversation, accepted
 * pointer and default head; a pointer change between pages is the published
 * `409 snapshot_changed` and the read fails instead of stitching two snapshots.
 */
export async function readThreadHistory(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  options: { readonly limit?: number } = {},
): Promise<ThreadHistory> {
  const limit = options.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error(`A history read limit must be an integer in [1, 100], got ${String(limit)}`);
  }
  const messages: MessageView[] = [];
  let cursor: string | null = null;
  let lastCursor: string | null = null;
  let pages = 0;
  let viewCheckpointId: string | undefined;
  let defaultHeadId: string | null | undefined;
  do {
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor !== null) query.set('cursor', cursor);
    const url = agentURLOf(
      serviceUrl,
      `/threads/${encodeURIComponent(conversationId)}/history?${query.toString()}`,
    );
    const response = await request.get(url, { headers: agentHeaders(headers), timeout: AGENT_READ_TIMEOUT_MS });
    const status = response.status();
    const body = await jsonBody(response);
    if (status === 409) {
      const code = errorCodeOf(body);
      if (code === 'snapshot_changed') {
        throw new Error(`${url}: snapshot_changed between history pages; reload from page 1`);
      }
      throw new Error(`${url}: answered HTTP 409 ${JSON.stringify(body)} instead of the history`);
    }
    if (status !== 200) {
      throw new Error(`${url}: answered HTTP ${status} instead of the accepted history (${JSON.stringify(body).slice(0, 400)})`);
    }
    const page = parseThreadHistoryPage(body, `GET ${url}`);
    if (page.conversationId !== conversationId) {
      throw new Error(`${url}: answered history for conversation ${page.conversationId}, not ${conversationId}`);
    }
    if (viewCheckpointId !== undefined && page.viewCheckpointId !== viewCheckpointId) {
      throw new Error(`${url}: view_checkpoint_id changed inside one history read`);
    }
    viewCheckpointId = page.viewCheckpointId;
    if (defaultHeadId !== undefined && page.defaultHeadId !== defaultHeadId) {
      throw new Error(`${url}: default_head_id changed inside one history read`);
    }
    defaultHeadId = page.defaultHeadId;
    messages.push(...page.messages);
    if (page.nextCursor !== null && page.nextCursor === lastCursor) {
      throw new Error(`${url}: repeated cursor ${page.nextCursor}`);
    }
    lastCursor = page.nextCursor;
    cursor = page.nextCursor;
    pages += 1;
    if (pages > 100) throw new Error(`${url}: did not finish within 100 history pages`);
  } while (cursor !== null);

  if (viewCheckpointId === undefined || defaultHeadId === undefined) {
    throw new Error(`GET the history for ${conversationId} returned no page`);
  }
  const ids = new Set<string>();
  for (const message of messages) {
    if (ids.has(message.message_id)) {
      throw new Error(`The history for ${conversationId} repeated message ${message.message_id}`);
    }
    ids.add(message.message_id);
  }
  for (const message of messages) {
    if (message.parent_id !== null && !ids.has(message.parent_id)) {
      throw new Error(
        `The history for ${conversationId} message ${message.message_id} names parent ${message.parent_id} `
        + 'which is not an accepted message of the same conversation',
      );
    }
  }
  if (messages.length === 0 ? defaultHeadId !== null : defaultHeadId === null || !ids.has(defaultHeadId)) {
    throw new Error(
      `The history for ${conversationId} answered default_head_id ${String(defaultHeadId)} for `
      + `${messages.length} accepted message(s); the head must be null only for an empty history`,
    );
  }
  return {
    conversationId,
    viewCheckpointId,
    defaultHeadId,
    messages,
    pages,
  };
}

// ---------------------------------------------------------------------------------------------
// Admissions: send, edit, reload. The Idempotency-Key is the owner-wide request key.
// ---------------------------------------------------------------------------------------------

export interface AdmissionAttempt {
  readonly status: number;
  readonly receipt?: AdmissionReceipt;
  readonly error?: string;
  readonly body: unknown;
}

function admissionAttemptOf(response: APIResponse, body: unknown, where: string, conversationId: string): AdmissionAttempt {
  const status = response.status();
  if (status === 200 || status === 201) {
    return { status, receipt: parseAdmissionReceipt(body, where, conversationId), body };
  }
  return { status, error: errorCodeOf(body), body };
}

function admissionError(attempt: AdmissionAttempt, where: string): Error {
  return new Error(`${where}: answered HTTP ${attempt.status} ${attempt.error ?? ''} (${JSON.stringify(attempt.body).slice(0, 400)})`);
}

export async function attemptUserMessage(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  input: {
    readonly idempotencyKey: string;
    readonly parentId: string | null;
    readonly parts: readonly UserMessagePart[];
  },
): Promise<AdmissionAttempt> {
  const url = agentURLOf(serviceUrl, `/threads/${encodeURIComponent(conversationId)}/messages`);
  const response = await request.post(url, {
    headers: {
      ...agentHeaders(headers),
      'Content-Type': 'application/json',
      'Idempotency-Key': input.idempotencyKey,
    },
    data: JSON.stringify({ parent_id: input.parentId, parts: input.parts }),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  return admissionAttemptOf(response, await jsonBody(response), `POST ${url}`, conversationId);
}

/** POST a new user message with an explicit parent and the owner-wide request key. */
export async function postUserMessage(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  input: {
    readonly idempotencyKey: string;
    readonly parentId: string | null;
    readonly parts: readonly UserMessagePart[];
  },
): Promise<AdmissionAttempt & { readonly receipt: AdmissionReceipt }> {
  const attempt = await attemptUserMessage(request, serviceUrl, headers, conversationId, input);
  if (attempt.receipt === undefined) {
    throw admissionError(attempt, `POST /chat/threads/${conversationId}/messages`);
  }
  return { ...attempt, receipt: attempt.receipt };
}

export async function attemptEditMessage(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  userMessageId: string,
  input: { readonly idempotencyKey: string; readonly parts: readonly UserMessagePart[] },
): Promise<AdmissionAttempt> {
  const url = agentURLOf(
    serviceUrl,
    `/threads/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(userMessageId)}/edit`,
  );
  const response = await request.post(url, {
    headers: {
      ...agentHeaders(headers),
      'Content-Type': 'application/json',
      'Idempotency-Key': input.idempotencyKey,
    },
    data: JSON.stringify({ parts: input.parts }),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  return admissionAttemptOf(response, await jsonBody(response), `POST ${url}`, conversationId);
}

/** POST an edit of an accepted user message: a new sibling user message from its pre-user base. */
export async function postEditMessage(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  userMessageId: string,
  input: { readonly idempotencyKey: string; readonly parts: readonly UserMessagePart[] },
): Promise<AdmissionAttempt & { readonly receipt: AdmissionReceipt }> {
  const attempt = await attemptEditMessage(request, serviceUrl, headers, conversationId, userMessageId, input);
  if (attempt.receipt === undefined) {
    throw admissionError(attempt, `POST /chat/threads/${conversationId}/messages/${userMessageId}/edit`);
  }
  return { ...attempt, receipt: attempt.receipt };
}

export async function attemptReloadMessage(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  userMessageId: string,
  idempotencyKey: string,
): Promise<AdmissionAttempt> {
  const url = agentURLOf(
    serviceUrl,
    `/threads/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(userMessageId)}/reload`,
  );
  const response = await request.post(url, {
    headers: {
      ...agentHeaders(headers),
      'Idempotency-Key': idempotencyKey,
    },
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  return admissionAttemptOf(response, await jsonBody(response), `POST ${url}`, conversationId);
}

/**
 * POST a Reload (or Retry after a failed/cancelled reply) of an accepted user message:
 * a new assistant sibling for the same original user input, which is not appended
 * again and is forked from the turn's verified pre-user boundary.
 */
export async function postReloadMessage(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  userMessageId: string,
  idempotencyKey: string,
): Promise<AdmissionAttempt & { readonly receipt: AdmissionReceipt }> {
  const attempt = await attemptReloadMessage(request, serviceUrl, headers, conversationId, userMessageId, idempotencyKey);
  if (attempt.receipt === undefined) {
    throw admissionError(attempt, `POST /chat/threads/${conversationId}/messages/${userMessageId}/reload`);
  }
  return { ...attempt, receipt: attempt.receipt };
}

// ---------------------------------------------------------------------------------------------
// Reply read, ephemeral SSE stream and Stop.
// ---------------------------------------------------------------------------------------------

export async function getReply(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  replyId: string,
): Promise<ReplyView> {
  const url = agentURLOf(serviceUrl, `/replies/${encodeURIComponent(replyId)}`);
  const response = await request.get(url, { headers: agentHeaders(headers), timeout: AGENT_READ_TIMEOUT_MS });
  if (response.status() !== 200) throw new Error(`GET ${url} answered HTTP ${response.status()}`);
  return parseReplyView(await jsonBody(response), `GET ${url}`);
}

export interface ReplySnapshotEvent {
  readonly event: 'snapshot';
  readonly view: ReplyView;
}

export interface ReplyStatusEvent {
  readonly event: 'status';
  readonly reply_id: string;
  readonly status: string;
  readonly terminal: boolean;
}

export interface ReplyDeltaEvent {
  readonly event: 'delta';
  readonly reply_id: string;
  readonly text: string;
}

export interface ReplyToolEvent {
  readonly event: 'tool';
  readonly reply_id: string;
  readonly phase: 'start' | 'end';
  readonly tool_call_id: string;
  readonly name: string;
  readonly ok: boolean | null;
  /**
   * Optional structured images for a successful `show_wardrobe_images` end frame:
   * same `{image_id, item_id, name}` descriptors as the history image_activity part.
   * Other tools, a start frame and a failed end frame omit it.
   */
  readonly images?: readonly ImageActivityImage[];
  /**
   * Optional bounded facts for a `task` start frame only: a lowercase
   * identifier (≤64 chars), a non-empty title (≤200 code points) and a
   * description (≤200 code points). Malformed task args are omitted by the
   * Agent; other tools/phases must not carry them.
   */
  readonly subagent_type?: string;
  readonly title?: string;
  readonly description?: string;
}

export interface ReplyTaskActivityEvent {
  readonly event: 'task_activity';
  readonly reply_id: string;
  readonly task_id: string;
  readonly activity_id: string;
  readonly tool_name: TaskActivityToolName;
  readonly state: TaskActivityLiveState;
  readonly order: number;
  /** Optional bounded root task context (safe fields only; no arguments/results). */
  readonly title?: string;
  readonly subagent_type?: string;
  readonly description?: string;
}

export interface ReplyDoneEvent {
  readonly event: 'done';
  readonly reply_id: string;
  readonly conversation_id: string;
  readonly status: string;
  readonly terminal: true;
  readonly view_checkpoint_id: string;
}

export type ReplyStreamEvent =
  | ReplySnapshotEvent
  | ReplyStatusEvent
  | ReplyDeltaEvent
  | ReplyToolEvent
  | ReplyTaskActivityEvent
  | ReplyDoneEvent;

export interface ReplyStream {
  readonly events: readonly ReplyStreamEvent[];
  readonly comments: readonly string[];
}

function eventOf(name: string, data: unknown, where: string): ReplyStreamEvent {
  const raw = assertRecord(data, where, `${name} data`);
  switch (name) {
    case 'snapshot':
      return { event: 'snapshot', view: parseReplyView(raw, `${where} snapshot`) };
    case 'status': {
      const status = assertString(raw.status, where, 'status');
      if (!(ASSISTANT_STATUSES as readonly string[]).includes(status)) {
        throw new Error(`${where}: status event carries ${JSON.stringify(status)}`);
      }
      return {
        event: 'status',
        reply_id: assertUuid(raw.reply_id, where, 'reply_id'),
        status,
        terminal: assertBoolean(raw.terminal, where, 'terminal'),
      };
    }
    case 'delta':
      return {
        event: 'delta',
        reply_id: assertUuid(raw.reply_id, where, 'reply_id'),
        text: assertString(raw.text, where, 'text'),
      };
    case 'tool': {
      if (raw.phase !== 'start' && raw.phase !== 'end') {
        throw new Error(`${where}: tool.phase is ${JSON.stringify(raw.phase)}`);
      }
      if (raw.ok !== null && typeof raw.ok !== 'boolean') {
        throw new Error(`${where}: tool.ok is neither null nor a boolean`);
      }
      const toolName = assertString(raw.name, where, 'name');
      if (isReservedProposalToolName(toolName)) {
        throw new Error(`${where}: reserved proposal tool ${JSON.stringify(toolName)} must be suppressed from generic tool events`);
      }
      let images: readonly ImageActivityImage[] | undefined;
      if (Object.hasOwn(raw, 'images')) {
        if (raw.phase !== 'end' || toolName !== 'show_wardrobe_images' || raw.ok !== true) {
          throw new Error(
            `${where}: tool.images is only legal on a successful end frame of show_wardrobe_images `
            + `(phase ${JSON.stringify(raw.phase)}, name ${JSON.stringify(toolName)}, ok ${JSON.stringify(raw.ok)})`,
          );
        }
        images = parseImageActivityImages(raw.images, `${where} tool.images`);
      }
      for (const field of ['subagent_type', 'title', 'description'] as const) {
        if (!Object.hasOwn(raw, field)) continue;
        if (raw.phase !== 'start' || toolName !== 'task') {
          throw new Error(
            `${where}: tool.${field} is only legal on a task start frame `
            + `(phase ${JSON.stringify(raw.phase)}, name ${JSON.stringify(toolName)})`,
          );
        }
      }
      let subagentType: string | undefined;
      if (Object.hasOwn(raw, 'subagent_type')) {
        const value = raw.subagent_type;
        if (
          typeof value !== 'string'
          || value.length < 1
          || value.length > SUBAGENT_TYPE_MAX
          || !SUBAGENT_TYPE_IDENTIFIER.test(value)
        ) {
          throw new Error(
            `${where}: tool.subagent_type is not a lowercase identifier of at most `
            + `${SUBAGENT_TYPE_MAX} chars (${JSON.stringify(value)})`,
          );
        }
        subagentType = value;
      }
      let title: string | undefined;
      if (Object.hasOwn(raw, 'title')) {
        const value = raw.title;
        if (
          typeof value !== 'string'
          || value.length < 1
          || Array.from(value).length > TASK_EVENT_TITLE_MAX
        ) {
          throw new Error(
            `${where}: tool.title is not a non-empty string of at most ${TASK_EVENT_TITLE_MAX} code points`,
          );
        }
        title = value;
      }
      let description: string | undefined;
      if (Object.hasOwn(raw, 'description')) {
        const value = raw.description;
        // Agent bounds by Unicode code points, not UTF-16 code units: 200 emoji
        // (400 JS .length) is legitimate; 201 code points is over the bound.
        if (typeof value !== 'string' || Array.from(value).length > TASK_EVENT_DESCRIPTION_MAX) {
          throw new Error(
            `${where}: tool.description is not a string of at most ${TASK_EVENT_DESCRIPTION_MAX} code points `
            + `(${JSON.stringify(value)})`,
          );
        }
        description = value;
      }
      return {
        event: 'tool',
        reply_id: assertUuid(raw.reply_id, where, 'reply_id'),
        phase: raw.phase,
        tool_call_id: assertString(raw.tool_call_id, where, 'tool_call_id'),
        name: toolName,
        ok: raw.ok,
        ...(images === undefined ? {} : { images }),
        ...(subagentType === undefined ? {} : { subagent_type: subagentType }),
        ...(title === undefined ? {} : { title }),
        ...(description === undefined ? {} : { description }),
      };
    }
    case 'task_activity': {
      const permitted = new Set([
        'reply_id', 'task_id', 'activity_id', 'tool_name', 'state', 'order',
        'title', 'subagent_type', 'description',
      ]);
      for (const key of Object.keys(raw)) {
        if (!permitted.has(key)) {
          throw new Error(`${where}: task_activity carries the unexpected field ${JSON.stringify(key)}`);
        }
      }
      const toolName = raw.tool_name;
      if (
        typeof toolName !== 'string'
        || !(TASK_ACTIVITY_TOOL_NAMES as readonly unknown[]).includes(toolName)
      ) {
        throw new Error(`${where}: task_activity.tool_name is ${JSON.stringify(toolName)}, not query_wardrobe/get_weather`);
      }
      const state = raw.state;
      if (
        typeof state !== 'string'
        || !(TASK_ACTIVITY_LIVE_STATES as readonly unknown[]).includes(state)
      ) {
        throw new Error(`${where}: task_activity.state is ${JSON.stringify(state)}, not running/done/failed`);
      }
      let title: string | undefined;
      if (Object.hasOwn(raw, 'title')) {
        const value = raw.title;
        if (
          typeof value !== 'string'
          || value.length < 1
          || Array.from(value).length > TASK_EVENT_TITLE_MAX
        ) {
          throw new Error(
            `${where}: task_activity.title is not a non-empty string of at most ${TASK_EVENT_TITLE_MAX} code points`,
          );
        }
        title = value;
      }
      let subagentType: string | undefined;
      if (Object.hasOwn(raw, 'subagent_type')) {
        const value = raw.subagent_type;
        if (
          typeof value !== 'string'
          || value.length < 1
          || value.length > SUBAGENT_TYPE_MAX
          || !SUBAGENT_TYPE_IDENTIFIER.test(value)
        ) {
          throw new Error(
            `${where}: task_activity.subagent_type is not a lowercase identifier of at most `
            + `${SUBAGENT_TYPE_MAX} chars (${JSON.stringify(value)})`,
          );
        }
        subagentType = value;
      }
      let description: string | undefined;
      if (Object.hasOwn(raw, 'description')) {
        const value = raw.description;
        if (typeof value !== 'string' || Array.from(value).length > TASK_EVENT_DESCRIPTION_MAX) {
          throw new Error(
            `${where}: task_activity.description is not a string of at most `
            + `${TASK_EVENT_DESCRIPTION_MAX} code points (${JSON.stringify(value)})`,
          );
        }
        description = value;
      }
      return {
        event: 'task_activity',
        reply_id: assertUuid(raw.reply_id, where, 'reply_id'),
        task_id: assertString(raw.task_id, where, 'task_id'),
        activity_id: assertUuid(raw.activity_id, where, 'activity_id'),
        tool_name: toolName as TaskActivityToolName,
        state: state as TaskActivityLiveState,
        order: assertInteger(raw.order, where, 'order', 0),
        ...(title === undefined ? {} : { title }),
        ...(subagentType === undefined ? {} : { subagent_type: subagentType }),
        ...(description === undefined ? {} : { description }),
      };
    }
    case 'done': {
      const status = assertString(raw.status, where, 'status');
      if (!isReplyTerminal(status)) throw new Error(`${where}: done event carries non-terminal status ${JSON.stringify(status)}`);
      if (raw.terminal !== true) throw new Error(`${where}: done event terminal is not true`);
      return {
        event: 'done',
        reply_id: assertUuid(raw.reply_id, where, 'reply_id'),
        conversation_id: assertUuid(raw.conversation_id, where, 'conversation_id'),
        status,
        terminal: true,
        view_checkpoint_id: assertString(raw.view_checkpoint_id, where, 'view_checkpoint_id'),
      };
    }
    default:
      throw new Error(`${where}: SSE event ${JSON.stringify(name)} is not snapshot/status/delta/tool/task_activity/done`);
  }
}

/**
 * Parse one `GET /chat/replies/{assistant_message_id}/stream` body.
 *
 * The stream is ephemeral: no `id`/`retry` field, no `[DONE]`, no replay. The first
 * event is the committed accepted `snapshot`; `delta`, `tool` and `task_activity` are progress only;
 * `done` is sent once after the terminal visible pointer commit and ends the stream.
 */
export function parseReplyStream(body: string, where: string): ReplyStream {
  const events: ReplyStreamEvent[] = [];
  const comments: string[] = [];
  let frameEvent: string | undefined;
  let dataLines: string[] = [];
  const flush = (): void => {
    if (frameEvent === undefined && dataLines.length === 0) return;
    if (frameEvent === undefined) {
      throw new Error(`${where}: an SSE data frame carries no event: field`);
    }
    const data = dataLines.join('\n');
    if (data.trim() === '[DONE]' || data.includes('data: [DONE]')) {
      throw new Error(`${where}: the reply stream carries a retired [DONE] sentinel`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch (error) {
      throw new Error(`${where}: the ${frameEvent} event data is not JSON (${messageOf(error)})`, { cause: error });
    }
    if (events.some((entry) => entry.event === 'done')) {
      throw new Error(`${where}: the reply stream sends an event after done`);
    }
    const event = eventOf(frameEvent, parsed, `${where} ${frameEvent} event`);
    events.push(event);
    frameEvent = undefined;
    dataLines = [];
  };
  for (const rawLine of body.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      flush();
      continue;
    }
    if (line.startsWith(':')) {
      comments.push(line.slice(1).trim());
      continue;
    }
    const colon = line.indexOf(':');
    const name = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (name === 'id' || name === 'retry') {
      throw new Error(`${where}: the reply stream carries the retired SSE field "${name}" (no event id/replay exists)`);
    }
    if (name === 'event') {
      frameEvent = value;
      continue;
    }
    if (name === 'data') {
      dataLines.push(value);
      continue;
    }
    throw new Error(`${where}: the reply stream carries an unknown SSE field "${name}"`);
  }
  flush();
  return { events, comments };
}

/** Read one reply's SSE stream to its terminal `done` event and parse the frames. */
export async function streamReply(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  assistantMessageId: string,
): Promise<ReplyStream> {
  const url = agentURLOf(serviceUrl, `/replies/${encodeURIComponent(assistantMessageId)}/stream`);
  const response = await request.get(url, {
    headers: agentHeaders(headers, 'text/event-stream'),
    timeout: AGENT_STREAM_WAIT_MS,
  });
  if (response.status() !== 200) throw new Error(`GET ${url} answered HTTP ${response.status()} instead of an SSE stream`);
  const contentType = response.headers()['content-type'] ?? '';
  if (!contentType.includes('text/event-stream')) {
    throw new Error(`GET ${url} answered content-type ${contentType} instead of text/event-stream`);
  }
  const stream = parseReplyStream(await response.text(), `GET ${url}`);
  if (stream.events.length === 0) throw new Error(`GET ${url} sent no snapshot/status/delta/tool/task_activity/done event`);
  const last = stream.events[stream.events.length - 1];
  if (last.event !== 'done') throw new Error(`GET ${url} did not end with a done event (last was ${last.event})`);
  const snapshot = stream.events[0];
  if (snapshot.event !== 'snapshot') throw new Error(`GET ${url} did not start with a snapshot`);
  if (snapshot.view.reply_id !== assistantMessageId) {
    throw new Error(`GET ${url} snapshot names reply ${snapshot.view.reply_id}, not ${assistantMessageId}`);
  }
  return stream;
}

/**
 * One open reply SSE subscription observed live as frames arrive.
 */
export interface LiveReplyStream {
  readonly events: readonly ReplyStreamEvent[];
  waitFor(
    predicate: (events: readonly ReplyStreamEvent[]) => boolean,
    timeoutMs: number,
    description: string,
  ): Promise<void>;
  close(): Promise<void>;
}

export async function openLiveReplyStream(
  headers: Record<string, string>,
  serviceUrl: string,
  assistantMessageId: string,
  description: string,
): Promise<LiveReplyStream> {
  const url = agentURLOf(serviceUrl, `/replies/${encodeURIComponent(assistantMessageId)}/stream`);
  const controller = new AbortController();
  let response: globalThis.Response;
  try {
    response = await fetch(url, {
      headers: { ...withAgentClientVersion(headers), Accept: 'text/event-stream' },
      signal: controller.signal,
    });
  } catch (error) {
    throw new Error(`${description}: could not open GET ${url} (${messageOf(error)})`, { cause: error });
  }
  if (response.status !== 200) {
    controller.abort();
    throw new Error(`${description}: GET ${url} answered HTTP ${response.status} instead of an SSE stream`);
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('text/event-stream')) {
    controller.abort();
    throw new Error(`${description}: GET ${url} answered content-type ${contentType} instead of an SSE stream`);
  }
  const body = response.body;
  if (body === null) {
    controller.abort();
    throw new Error(`${description}: GET ${url} answered 200 with no body`);
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const events: ReplyStreamEvent[] = [];
  let buffer = '';
  let ended = false;

  const drain = (): void => {
    for (;;) {
      const match = /\r?\n\r?\n/.exec(buffer);
      if (match === null || match.index === undefined) return;
      const frame = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      if (frame.trim().length === 0) continue;
      const parsed = parseReplyStream(`${frame}\n\n`, description);
      for (const event of parsed.events) {
        if (events.some((entry) => entry.event === 'done')) {
          throw new Error(`${description}: the live reply stream sends an event after done`);
        }
        events.push(event);
      }
    }
  };

  const waitFor = async (
    predicate: (current: readonly ReplyStreamEvent[]) => boolean,
    timeoutMs: number,
    waitDescription: string,
  ): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      drain();
      if (predicate(events)) return;
      if (ended) break;
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const read = reader.read();
      // The timeout may win the race; its abandoned read is settled by close().
      read.catch(() => undefined);
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), remaining);
      });
      let outcome: Awaited<typeof read> | 'timeout';
      try {
        outcome = await Promise.race([read, timeout]);
      } catch (error) {
        if (timer !== undefined) clearTimeout(timer);
        throw new Error(`${description}: the live reply stream read failed (${messageOf(error)})`, { cause: error });
      }
      if (timer !== undefined) clearTimeout(timer);
      if (outcome === 'timeout') break;
      if (outcome.done === true) {
        ended = true;
        buffer += decoder.decode();
        drain();
        break;
      }
      buffer += decoder.decode(outcome.value, { stream: true });
    }
    if (!predicate(events)) {
      throw new AgentWaitFailure(
        `${waitDescription}: the live reply stream did not reach the expected state within ${timeoutMs} ms `
        + `(observed [${events.map((entry) => entry.event).join(', ')}])`,
      );
    }
  };

  return {
    events,
    waitFor,
    close: async () => {
      controller.abort();
      try {
        await reader.cancel();
      } catch {
        // The abort already released the socket; a cancelled reader is expected.
      }
    },
  };
}

export interface StopView {
  readonly reply_id: string;
  readonly conversation_id: string;
  readonly status: string;
  readonly terminal: true;
  readonly cancelled: boolean;
  readonly message: MessageView;
}

export interface StopAnswer {
  readonly status: number;
  readonly view?: StopView;
  readonly error?: string;
}

function parseStopView(value: unknown, where: string): StopView {
  const raw = assertRecord(value, where, 'StopView');
  const replyId = assertUuid(raw.reply_id, where, 'reply_id');
  const status = assertString(raw.status, where, 'status');
  if (!isReplyTerminal(status)) throw new Error(`${where}: Stop answered non-terminal status ${JSON.stringify(status)}`);
  if (raw.terminal !== true) throw new Error(`${where}: Stop answered terminal ${JSON.stringify(raw.terminal)}`);
  const message = parseMessageView(raw.message, `${where} message`);
  if (message.message_id !== replyId) throw new Error(`${where}: Stop message ${message.message_id} is not reply ${replyId}`);
  if (message.status !== status) throw new Error(`${where}: Stop status ${status} differs from message status ${message.status}`);
  return {
    reply_id: replyId,
    conversation_id: assertUuid(raw.conversation_id, where, 'conversation_id'),
    status,
    terminal: true,
    cancelled: assertBoolean(raw.cancelled, where, 'cancelled'),
    message,
  };
}

/**
 * POST `.../stop`; a successful Stop is the terminal committed reply. An already
 * terminal reply answers 200 with its actual status and `cancelled: false`, and a
 * publication/CAS failure answers 503 `stop_failed_retryable` while the reply stays
 * active. Stop never cancels an accepted Service effect.
 */
export async function stopReply(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  replyId: string,
): Promise<StopAnswer> {
  const url = agentURLOf(serviceUrl, `/replies/${encodeURIComponent(replyId)}/stop`);
  const response = await request.post(url, {
    headers: agentHeaders(headers),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  const status = response.status();
  const body = await jsonBody(response);
  if (status === 200) return { status, view: parseStopView(body, `POST ${url}`) };
  return { status, error: errorCodeOf(body) };
}

// ---------------------------------------------------------------------------------------------
// Conversation deletion (D1): tombstone, best-effort whole-thread cleanup, receipts.
// ---------------------------------------------------------------------------------------------

export interface DeleteAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** DELETE a conversation; a 200 answers the published deleted/already_deleted receipt. */
export async function deleteThread(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
): Promise<DeleteAnswer> {
  const url = agentURLOf(serviceUrl, `/threads/${encodeURIComponent(conversationId)}`);
  const response = await request.delete(url, { headers: agentHeaders(headers), timeout: AGENT_READ_TIMEOUT_MS });
  return { status: response.status(), body: await jsonBody(response) };
}

export interface DeletionList {
  readonly deletions: readonly DeletionReceipt[];
}

/** Read the owner-scoped unresolved cleanup receipts (`GET /chat/deletions`). */
export async function listDeletions(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<DeletionList> {
  const url = agentURLOf(serviceUrl, '/deletions?limit=100');
  const response = await request.get(url, { headers: agentHeaders(headers), timeout: AGENT_READ_TIMEOUT_MS });
  if (response.status() !== 200) throw new Error(`GET ${url} answered HTTP ${response.status()}`);
  const body = await jsonBody(response);
  if (!isRecord(body) || !Array.isArray(body.deletions)) {
    throw new Error(`GET ${url} answered no deletions array`);
  }
  return {
    deletions: body.deletions.map((raw, index) => parseDeletionReceipt(raw, `GET ${url} deletions[${index}]`)),
  };
}

export async function retryDeletion(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
): Promise<{ readonly status: number; readonly body: unknown }> {
  const url = agentURLOf(serviceUrl, `/deletions/${encodeURIComponent(conversationId)}/retry`);
  const response = await request.post(url, { headers: agentHeaders(headers), timeout: AGENT_READ_TIMEOUT_MS });
  return { status: response.status(), body: await jsonBody(response) };
}

// ---------------------------------------------------------------------------------------------
// API-level immutable action cards on the accepted branch.
// ---------------------------------------------------------------------------------------------

export type CardTransition = 'deny' | 'allow' | 'unknown' | 'submitted';

export interface CardActionReceipt {
  readonly action_id: string;
  readonly conversation_id: string;
  readonly state: CardState;
  readonly view_checkpoint_id: string;
}

export interface ServiceRequest {
  readonly method: 'POST';
  readonly path: '/vto/generations' | '/wardrobe/upload';
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Readonly<Record<string, unknown>>;
}

export interface AllowCardReceipt extends CardActionReceipt {
  readonly state: 'allow_intent' | 'unknown';
  readonly service_request: ServiceRequest;
  readonly disclosed_cost: Readonly<Record<string, unknown>>;
}

export interface SubmittedCardReceipt extends CardActionReceipt {
  readonly state: 'submitted';
  readonly effect_id: string;
}

export interface CardTransitionResult {
  readonly status: number;
  readonly body: unknown;
  readonly error?: string;
  readonly conflictState?: string;
}

/** Parse the common `{action_id, conversation_id, state, view_checkpoint_id}` card receipt. */
export function parseCardActionReceipt(value: unknown, where: string): CardActionReceipt {
  const raw = assertRecord(value, where, 'card receipt');
  if (!(CARD_STATES_LOCAL as readonly string[]).includes(String(raw.state))) {
    throw new Error(`${where}: card state ${JSON.stringify(raw.state)} is not one of the five published states`);
  }
  return {
    action_id: assertUuid(raw.action_id, where, 'action_id'),
    conversation_id: assertUuid(raw.conversation_id, where, 'conversation_id'),
    state: raw.state as CardState,
    view_checkpoint_id: assertString(raw.view_checkpoint_id, where, 'view_checkpoint_id'),
  };
}

function parseServiceRequest(value: unknown, where: string): ServiceRequest {
  const raw = assertRecord(value, where, 'service_request');
  if (raw.method !== 'POST') throw new Error(`${where}: service_request.method is ${JSON.stringify(raw.method)}, expected POST`);
  if (raw.path !== '/vto/generations' && raw.path !== '/wardrobe/upload') {
    throw new Error(`${where}: service_request.path is ${JSON.stringify(raw.path)}`);
  }
  const headers = assertRecord(raw.headers, where, 'service_request.headers');
  let idempotencyKey: string | undefined;
  for (const [name, headerValue] of Object.entries(headers)) {
    if (typeof headerValue !== 'string') throw new Error(`${where}: service_request.headers.${name} is not a string`);
    if (name.toLowerCase() === 'idempotency-key') idempotencyKey = headerValue;
  }
  if (idempotencyKey === undefined) {
    throw new Error(`${where}: service_request.headers carries no idempotency-key`);
  }
  if (!isOrdinaryServiceIdempotencyKey(idempotencyKey)) {
    throw new Error(`${where}: service_request idempotency-key is not an ordinary Service Idempotency-Key (${JSON.stringify(idempotencyKey)})`);
  }
  const body = assertRecord(raw.body, where, 'service_request.body');
  return { method: 'POST', path: raw.path, headers: headers as Record<string, string>, body };
}

export function parseAllowCardReceipt(value: unknown, where: string): AllowCardReceipt {
  const base = parseCardActionReceipt(value, where);
  const raw = assertRecord(value, where, 'allow receipt');
  if (base.state !== 'allow_intent' && base.state !== 'unknown') {
    throw new Error(`${where}: allow receipt state is ${base.state}, expected allow_intent (or an unresolved unknown)`);
  }
  return {
    ...base,
    state: base.state,
    service_request: parseServiceRequest(raw.service_request, where),
    disclosed_cost: assertRecord(raw.disclosed_cost, where, 'disclosed_cost'),
  };
}

export function parseSubmittedCardReceipt(value: unknown, where: string): SubmittedCardReceipt {
  const base = parseCardActionReceipt(value, where);
  const raw = assertRecord(value, where, 'submitted receipt');
  if (base.state !== 'submitted') {
    throw new Error(`${where}: submitted receipt state is ${base.state}, expected submitted`);
  }
  return { ...base, state: 'submitted', effect_id: assertString(raw.effect_id, where, 'effect_id') };
}

/** POST one card transition; every transition is serialized against settlement on the Agent. */
export async function postCardTransition(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  actionId: string,
  transition: CardTransition,
  body?: Record<string, unknown>,
): Promise<CardTransitionResult> {
  const url = agentURLOf(
    serviceUrl,
    `/threads/${encodeURIComponent(conversationId)}/actions/${encodeURIComponent(actionId)}/${transition}`,
  );
  const response = await request.post(url, {
    headers: { ...agentHeaders(headers), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { data: JSON.stringify(body) }),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  const responseBody = await jsonBody(response);
  const error = errorCodeOf(responseBody);
  const conflictState = error === 'action_conflict' && isRecord(responseBody) && typeof responseBody.state === 'string'
    ? responseBody.state : undefined;
  return { status: response.status(), body: responseBody, error, conflictState };
}

/** `deny` is an owner-authenticated guarded transition: declined, no model or Service call. */
export async function denyAction(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  actionId: string,
): Promise<CardActionReceipt> {
  const result = await postCardTransition(request, serviceUrl, headers, conversationId, actionId, 'deny');
  if (result.status !== 200) {
    throw new Error(`POST deny for ${actionId} answered HTTP ${result.status} ${result.error ?? JSON.stringify(result.body).slice(0, 300)}`);
  }
  const receipt = parseCardActionReceipt(result.body, `POST deny for ${actionId}`);
  if (receipt.state !== 'declined') throw new Error(`deny returned state ${receipt.state}`);
  return receipt;
}

/** `allow` durably returns the frozen Service request and disclosed cost at allow_intent. */
export async function allowAction(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  actionId: string,
): Promise<AllowCardReceipt> {
  const result = await postCardTransition(request, serviceUrl, headers, conversationId, actionId, 'allow');
  if (result.status !== 200) {
    throw new Error(`POST allow for ${actionId} answered HTTP ${result.status} ${result.error ?? JSON.stringify(result.body).slice(0, 300)}`);
  }
  return parseAllowCardReceipt(result.body, `POST allow for ${actionId}`);
}

export async function markActionUnknown(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  actionId: string,
  reason?: string,
): Promise<CardActionReceipt> {
  const result = await postCardTransition(
    request, serviceUrl, headers, conversationId, actionId, 'unknown', reason === undefined ? {} : { reason },
  );
  if (result.status !== 200) {
    throw new Error(`POST unknown for ${actionId} answered HTTP ${result.status} ${result.error ?? ''}`);
  }
  const receipt = parseCardActionReceipt(result.body, `POST unknown for ${actionId}`);
  if (receipt.state !== 'unknown') throw new Error(`unknown returned state ${receipt.state}`);
  return receipt;
}

export async function markActionSubmitted(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  actionId: string,
  effectId: string,
): Promise<SubmittedCardReceipt> {
  const result = await postCardTransition(
    request, serviceUrl, headers, conversationId, actionId, 'submitted', { effect_id: effectId },
  );
  if (result.status !== 200) {
    throw new Error(`POST submitted for ${actionId} answered HTTP ${result.status} ${result.error ?? ''}`);
  }
  return parseSubmittedCardReceipt(result.body, `POST submitted for ${actionId}`);
}

/**
 * Call the frozen Service request directly with the owner's current in-memory bearer
 * and the ordinary Service Idempotency-Key. The Agent never proxies or stores the
 * bearer; this is the same call the Client's Allow action makes.
 */
export async function executeFrozenServiceRequest(
  request: APIRequestContext,
  serviceUrl: string,
  authorization: string,
  serviceRequest: ServiceRequest,
): Promise<APIResponse> {
  if (!authorization) throw new Error('The attempt has no owner bearer for its direct Service Allow call');
  const url = `${serviceUrl.replace(/\/+$/, '')}${serviceRequest.path}`;
  return request.fetch(url, {
    method: serviceRequest.method,
    headers: {
      ...CLIENT_VERSION_HEADERS,
      Authorization: authorization,
      'Content-Type': 'application/json',
      ...serviceRequest.headers,
    },
    data: JSON.stringify(serviceRequest.body),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
}

// ---------------------------------------------------------------------------------------------
// Bounded waits.
// ---------------------------------------------------------------------------------------------

export class AgentWaitFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentWaitFailure';
  }
}

export interface AgentWait {
  readonly timeout: number;
  readonly description: string;
  readonly intervals?: number[];
}

/** Wait for a reply's accepted message to reach one of the terminal statuses. */
export async function waitForReplyTerminal(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  replyId: string,
  wait: AgentWait,
): Promise<ReplyView> {
  let last: ReplyView | undefined;
  let lastError: string | undefined;
  try {
    await expect.poll(async () => {
      try {
        const view = await getReply(request, serviceUrl, headers, replyId);
        last = view;
        lastError = undefined;
        return isReplyTerminal(view.message.status);
      } catch (error) {
        lastError = messageOf(error);
        return false;
      }
    }, { timeout: wait.timeout, intervals: wait.intervals ?? [250, 500, 1_000, 2_000] }).toBe(true);
  } catch {
    throw new AgentWaitFailure(
      `${wait.description}: reply ${replyId} did not become terminal within ${wait.timeout} ms `
      + `(last observed ${last === undefined ? 'nothing' : `status ${last.message.status} version ${last.message.version}`}`
      + `${lastError === undefined ? '' : `; last read failed: ${lastError}`})`,
    );
  }
  if (last === undefined) throw new AgentWaitFailure(`${wait.description}: the reply was never read`);
  return last;
}

export interface CommittedActionPart {
  readonly message: MessageView;
  readonly part: ActionPart;
}

/**
 * Select the first committed `action` part on exactly the expected assistant
 * message. An action referenced by any older message is not a match: a new
 * admission's assistant placeholder can be visible before its action part commits.
 */
export function committedActionPartForMessage(
  messages: readonly MessageView[],
  assistantMessageId: string,
): CommittedActionPart | undefined {
  const message = messages.find((candidate) => candidate.message_id === assistantMessageId);
  if (message === undefined || message.role !== 'assistant') return undefined;
  const part = actionPartsOf(message.parts)[0];
  return part === undefined ? undefined : { message, part };
}

/**
 * Poll the accepted history until exactly `assistantMessageId` carries a committed
 * `action` part. Actions on other messages never satisfy the wait.
 */
export async function waitForActionPart(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  assistantMessageId: string,
  wait: AgentWait,
): Promise<CommittedActionPart> {
  let lastCount = 0;
  let lastExpected = 'not read';
  let lastActions: string[] = [];
  let lastError: string | undefined;
  let found: CommittedActionPart | undefined;
  try {
    await expect.poll(async () => {
      try {
        const history = await readThreadHistory(request, serviceUrl, headers, conversationId);
        lastCount = history.messages.length;
        const expected = history.messages.find((message) => message.message_id === assistantMessageId);
        if (expected === undefined) {
          lastExpected = 'message not present yet';
        } else {
          const partTypes = expected.parts.map((part) => part.type);
          lastExpected = `${expected.role} status ${expected.status} version ${expected.version} `
            + `parts [${partTypes.length === 0 ? 'none' : partTypes.join(', ')}]`;
        }
        lastActions = history.messages.flatMap((message) => (
          actionPartsOf(message.parts).map((part) => `${part.action_id} in ${message.message_id}`)
        ));
        found = committedActionPartForMessage(history.messages, assistantMessageId);
        lastError = undefined;
        return found !== undefined;
      } catch (error) {
        lastError = messageOf(error);
        return false;
      }
    }, { timeout: wait.timeout, intervals: wait.intervals ?? [500, 1_000, 2_000, 5_000] }).toBe(true);
  } catch {
    throw new AgentWaitFailure(
      `${wait.description}: conversation ${conversationId} expected assistant message ${assistantMessageId} did not commit `
      + `an action part within ${wait.timeout} ms (last observed ${lastCount} message(s); expected message: ${lastExpected}; `
      + `all committed action parts: ${lastActions.length === 0 ? 'none' : `[${lastActions.join(', ')}]`}`
      + `${lastError === undefined ? '' : `; last read failed: ${lastError}`})`,
    );
  }
  if (found === undefined) {
    throw new AgentWaitFailure(
      `${wait.description}: conversation ${conversationId} expected assistant message ${assistantMessageId} exposed no action part after the wait`,
    );
  }
  return found;
}

export function actionPartsOf(parts: readonly MessagePart[]): readonly ActionPart[] {
  return parts.filter((part): part is ActionPart => part.type === 'action');
}

export function messageTextOf(message: MessageView): string {
  return message.parts.filter((part): part is TextPart => part.type === 'text').map((part) => part.text).join('');
}

export function messagesWithReply(messages: readonly MessageView[], replyId: string): readonly MessageView[] {
  return messages.filter((message) => message.reply_id === replyId);
}

/** Find the newest assistant message of a conversation whose reply is still pending/running. */
export function activeReplyOf(messages: readonly MessageView[]): MessageView | undefined {
  return [...messages].reverse().find((message) => (
    message.role === 'assistant' && (message.status === 'pending' || message.status === 'running') && message.reply_id !== null
  ));
}

/** The accepted user message a turn belongs to: the nearest user ancestor of an assistant message. */
export function userTurnOf(messages: readonly MessageView[], assistantMessageId: string): MessageView | undefined {
  const byId = new Map(messages.map((message) => [message.message_id, message]));
  let cursor = byId.get(assistantMessageId);
  const seen = new Set<string>();
  while (cursor !== undefined) {
    if (seen.has(cursor.message_id)) return undefined;
    seen.add(cursor.message_id);
    if (cursor.role === 'user') return cursor;
    cursor = cursor.parent_id === null ? undefined : byId.get(cursor.parent_id);
  }
  return undefined;
}
