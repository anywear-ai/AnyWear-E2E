import { expect } from '@playwright/test';
import type { APIRequestContext, APIResponse } from '@playwright/test';
import { CLIENT_VERSION_HEADER } from './client-version.ts';

/**
 * The deployed Stylist chat's durable-message and Service-action surface (ADR-0057,
 * Stylist Chat Clean-Room Option S contract).
 *
 * The Agent owns one parent-linked message history and a bounded reply attempt per
 * admission. The Service owns every mutation as an owner-bound `service_actions` row;
 * the model only proposes one and the Client decides it with a direct Service call.
 * Nothing in this module imports Client, Service or Agent code: every helper reads the
 * published HTTP/SSE shapes structurally, exactly as the deployed Client does.
 *
 * The wire has no AG-UI events, run ids, event ids, replay cursor, event journal,
 * checkpointer, thread tree, approvals read or selection-revision route. Retired
 * route probes live in the specs, where they are proved with a valid bearer.
 */

export const AGENT_CHAT_PREFIX = '/chat';

/** The protocol string `GET /chat/health` reports after the Option S cutover. */
export const DURABLE_CHAT_PROTOCOL = 'durable-messages-v1';

/** The reviewed Client version and Agent/Service chat floor (contract: 25 -> 26). */
export const CHAT_CLIENT_FLOOR = 26;

/** The `chat` schema version the Option S cutover commits. */
export const AGENT_CHAT_SCHEMA_VERSION = 7;

/** The Service migration that adds `service_actions` and the effect links. */
export const SERVICE_ACTION_MIGRATION = '0041';

/** The closed assistant statuses of the durable-message contract. */
export const ASSISTANT_STATUSES = [
  'pending', 'running', 'complete', 'failed', 'cancelled', 'expired',
] as const;
export type AssistantStatus = (typeof ASSISTANT_STATUSES)[number];

/** Assistant statuses that end a reply for good. */
export const TERMINAL_REPLY_STATUSES = ['complete', 'failed', 'cancelled', 'expired'] as const;

/** The closed Service action statuses. */
export const ACTION_STATUSES = [
  'registered', 'proposed', 'confirmed', 'processing', 'succeeded', 'failed',
  'declined', 'expired', 'cancelled',
] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

export const TERMINAL_ACTION_STATUSES = ['succeeded', 'failed', 'declined', 'expired', 'cancelled'] as const;
export const OPEN_ACTION_STATUSES = ['registered', 'proposed'] as const;

// Bounds. Every wait is a convergence ceiling on platform behaviour, never a latency assertion.
export const AGENT_HEALTH_TIMEOUT_MS = 15_000;
export const AGENT_READ_TIMEOUT_MS = 30_000;
export const AGENT_CARD_WAIT_MS = 120_000;
export const AGENT_REPLY_WAIT_MS = 300_000;
export const AGENT_STREAM_WAIT_MS = 180_000;
export const AGENT_ACTION_WAIT_MS = 120_000;
export const AGENT_WORKER_WAIT_MS = 300_000;
export const AGENT_CLEANUP_WAIT_MS = 120_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertString(value: unknown, where: string, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${where}: ${field} is not a string (${JSON.stringify(value)})`);
  }
  return value;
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

async function jsonBody(response: APIResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// The public identity and capability reads.
// ---------------------------------------------------------------------------------------------

/**
 * The Agent origin: the Service origin, because the edge routes `/chat/*` to the Agent.
 */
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
  readonly chatProtocol: string;
  readonly schemaVersion: number;
}

/**
 * Read `GET /chat/health` and require the durable-messages protocol.
 *
 * A refusal is a named failure, never a skip. `GET /chat/health` stays a public
 * infrastructure read with no client-version floor.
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
  if (!isRecord(body)) {
    throw new Error(`The deployed agent health precondition failed: GET ${url} answered 200 with no JSON identity`);
  }
  const agentCommit = textOf(body.agent_commit);
  const agentImageDigest = textOf(body.agent_image_digest);
  const minimumClientVersion = body.minimum_client_version;
  if (agentCommit === undefined || agentImageDigest === undefined
    || typeof minimumClientVersion !== 'number' || !Number.isSafeInteger(minimumClientVersion)) {
    throw new Error(
      `The deployed agent health precondition failed: GET ${url} answered a malformed identity `
      + `(agent_commit ${JSON.stringify(body.agent_commit)}, agent_image_digest ${JSON.stringify(body.agent_image_digest)}, `
      + `minimum_client_version ${JSON.stringify(body.minimum_client_version)})`,
    );
  }
  if (body.chat_protocol !== DURABLE_CHAT_PROTOCOL) {
    throw new Error(
      `The deployed agent health precondition failed: GET ${url} states chat_protocol ${JSON.stringify(body.chat_protocol)} `
      + `instead of ${JSON.stringify(DURABLE_CHAT_PROTOCOL)}; the Option S cutover is not the tuple this suite qualifies`,
    );
  }
  const schemaVersion = body.schema_version;
  if (schemaVersion !== AGENT_CHAT_SCHEMA_VERSION) {
    throw new Error(
      `The deployed agent health precondition failed: GET ${url} states schema_version ${JSON.stringify(schemaVersion)} `
      + `instead of ${AGENT_CHAT_SCHEMA_VERSION}; the journaled Option S chat cutover is not the tuple this suite qualifies`,
    );
  }
  return {
    status: textOf(body.status) ?? 'ok',
    agentCommit,
    agentImageDigest,
    minimumClientVersion,
    chatProtocol: DURABLE_CHAT_PROTOCOL,
    schemaVersion: AGENT_CHAT_SCHEMA_VERSION,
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

/** The Option S capability body (`GET /chat/capabilities`) this suite reads. */
export interface AgentCapabilities {
  readonly chatProtocol: typeof DURABLE_CHAT_PROTOCOL;
  readonly minClientVersion: number;
  readonly durableMessages: { readonly version: number; readonly minClientVersion: number };
  readonly conversations: { readonly version: number; readonly enabled: boolean };
  readonly tryOnSelection: { readonly version: number; readonly minClientVersion: number };
  readonly imageInput: AgentImageInputCapability;
  readonly imageOutput: AgentImageOutputCapability;
}

const CAPABILITY_KEYS = [
  'chat_protocol', 'min_client_version', 'durable_messages', 'conversations',
  'try_on_selection', 'image_input', 'image_output',
] as const;

/**
 * Validate the exact Option S capability JSON.
 *
 * The retired Option A/B members (`native_thread_tree` and the old #528 edit/retry/
 * revision flags) must be absent, never merely false. Any extra member is a named
 * failure because the contract publishes one exact object.
 */
export function parseAgentCapabilities(body: unknown, where: string): AgentCapabilities {
  if (!isRecord(body)) throw new Error(`${where}: the capabilities body is not a JSON object`);
  const keys = Object.keys(body).sort();
  const expectedKeys = [...CAPABILITY_KEYS].sort();
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
    throw new Error(
      `${where}: the Option S capability body carries the keys [${keys.join(', ')}], not exactly the contracted `
      + `[${expectedKeys.join(', ')}] (retired native_thread_tree/edit/retry/revision members are removed)`,
    );
  }
  if (body.chat_protocol !== DURABLE_CHAT_PROTOCOL) {
    throw new Error(
      `${where}: chat_protocol is ${JSON.stringify(body.chat_protocol)} instead of ${JSON.stringify(DURABLE_CHAT_PROTOCOL)}`,
    );
  }
  const minClientVersion = assertInteger(body.min_client_version, where, 'min_client_version', 1);
  const durable = assertRecord(body.durable_messages, where, 'durable_messages');
  const durableMessages = {
    version: assertInteger(durable.version, where, 'durable_messages.version', 1),
    minClientVersion: assertInteger(durable.min_client_version, where, 'durable_messages.min_client_version', 1),
  };
  if (durableMessages.version !== 1) {
    throw new Error(`${where}: durable_messages.version is ${durableMessages.version}, expected 1`);
  }
  const conversationsRaw = assertRecord(body.conversations, where, 'conversations');
  const conversations = {
    version: assertInteger(conversationsRaw.version, where, 'conversations.version', 1),
    enabled: conversationsRaw.enabled === true,
  };
  const selectionRaw = assertRecord(body.try_on_selection, where, 'try_on_selection');
  const tryOnSelection = {
    version: assertInteger(selectionRaw.version, where, 'try_on_selection.version', 1),
    minClientVersion: assertInteger(selectionRaw.min_client_version, where, 'try_on_selection.min_client_version', 1),
  };
  const imageInputRaw = assertRecord(body.image_input, where, 'image_input');
  if (typeof imageInputRaw.available !== 'boolean' || typeof imageInputRaw.vision_model_configured !== 'boolean'
    || !Array.isArray(imageInputRaw.types) || !imageInputRaw.types.every((type) => typeof type === 'string')) {
    throw new Error(`${where}: image_input is malformed (${JSON.stringify(imageInputRaw)})`);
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
  const imageOutputRaw = assertRecord(body.image_output, where, 'image_output');
  const imageOutput: AgentImageOutputCapability = {
    maxImagesPerMessage: assertInteger(imageOutputRaw.max_images_per_message, where, 'image_output.max_images_per_message', 1),
  };
  return {
    chatProtocol: DURABLE_CHAT_PROTOCOL,
    minClientVersion,
    durableMessages,
    conversations,
    tryOnSelection,
    imageInput,
    imageOutput,
  };
}

/** The direct-Agent version floor once resolved from the deployed capability. */
let agentClientVersionFloor: number | undefined;

export function resolveAgentClientVersionFloor(): number {
  if (agentClientVersionFloor === undefined) {
    throw new Error(
      'No durable_messages capability floor has been resolved from the deployed Agent; '
      + 'refusing to guess a direct Agent request version floor',
    );
  }
  return agentClientVersionFloor;
}

/** Replace the version header with the resolved durable-message floor for an Agent request. */
export function withAgentClientVersion(headers: Record<string, string>): Record<string, string> {
  return { ...headers, [CLIENT_VERSION_HEADER]: String(resolveAgentClientVersionFloor()) };
}

/** Adopt an explicit floor for an offline unit test only; deployed scenarios resolve it live. */
export function adoptAgentClientVersionFloorForOfflineTest(floor: number): void {
  if (!Number.isSafeInteger(floor) || floor < 1) {
    throw new RangeError(`An offline Agent client-version floor must be a positive integer, got ${String(floor)}`);
  }
  agentClientVersionFloor = floor;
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

/** Read `GET /chat/capabilities` at the resolved floor and validate the exact Option S JSON. */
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
 * Resolve the direct-Agent floor from the deployed capability at the live Client version.
 *
 * The floor is the top-level `min_client_version` (26 at this cutover); the durable
 * message runtime gate and the try-on chooser gate must both be present and within the
 * live Client's compiled version. A missing/malformed member, a retired native-tree
 * flag, or a Client below the floor fails by name.
 */
export async function resolveAndAdoptAgentClientVersionFloor(
  request: APIRequestContext,
  serviceUrl: string,
  authorization: string,
  clientUrl: string,
): Promise<number> {
  const clientVersion = await readLiveClientVersion(request, clientUrl);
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
      ? JSON.stringify({ error: body.error, minimum_client_version: body.minimum_client_version ?? body.details })
      : '(the refusal carried no JSON object)';
    throw new Error(
      `The deployed Agent capabilities probe at the live Client version ${clientVersion} failed: `
      + `GET ${url} answered HTTP ${status} ${detail}. The durable-message floor cannot be selected without `
      + 'a readable Option S capability response',
    );
  }
  const capabilities = parseAgentCapabilities(body, `GET ${url}`);
  const floor = capabilities.minClientVersion;
  if (clientVersion < floor) {
    throw new Error(
      `The deployed Client version ${clientVersion} is below the Agent's durable-message floor ${floor}; `
      + 'the tuple cannot present the floor the contract requires',
    );
  }
  if (clientVersion < capabilities.durableMessages.minClientVersion) {
    throw new Error(
      `The deployed Client version ${clientVersion} is below durable_messages.min_client_version `
      + `${capabilities.durableMessages.minClientVersion}; the Client cannot use the durable message runtime`,
    );
  }
  agentClientVersionFloor = floor;
  return floor;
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
  readonly mime_type: string | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly alt: string | null;
}

export interface SelectionChoicePart {
  readonly type: 'selection_choice';
  readonly kind: 'vto.start';
  readonly payload: { readonly outfit_id?: string; readonly wearable_item_ids?: readonly string[] };
}

export interface TaskCardPart {
  readonly type: 'task_card';
  readonly task_id: string;
  readonly title: string;
  readonly state: 'done' | 'failed' | 'cancelled';
  readonly children: readonly unknown[];
}

export interface ActionPart {
  readonly type: 'action';
  readonly action_id: string;
  readonly approval_id: string;
  readonly kind: 'vto.start' | 'wardrobe.add_item';
}

export type MessagePart = TextPart | ImagePart | SelectionChoicePart | TaskCardPart | ActionPart;
export type UserMessagePart = TextPart | ImagePart | SelectionChoicePart;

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
  readonly user_message_id: string | null;
  readonly reply_id: string;
  readonly assistant_message_id: string;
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

export interface ActionRefund {
  readonly amount: number;
  readonly refunded_at: string;
}

export interface ActionView {
  readonly action_id: string;
  readonly approval_id: string;
  readonly kind: 'vto.start' | 'wardrobe.add_item';
  readonly status: ActionStatus;
  readonly gate_seq: number;
  readonly selection: Record<string, unknown>;
  readonly credit_cost: number;
  readonly created_at: string;
  readonly expires_at: string;
  readonly decided_at: string | null;
  readonly terminal_at: string | null;
  readonly receipt: Record<string, unknown> | null;
  readonly refund: ActionRefund | null;
  readonly error_code: string | null;
}

export interface ActionOpenSummary {
  readonly conversation_id: string;
  readonly action_id: string;
  readonly approval_id: string;
  readonly kind: string;
  readonly expires_at: string;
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
        mime_type: assertNullableString(value.mime_type, where, 'image.mime_type'),
        width: value.width === null || value.width === undefined
          ? null : assertInteger(value.width, where, 'image.width', 0),
        height: value.height === null || value.height === undefined
          ? null : assertInteger(value.height, where, 'image.height', 0),
        alt: value.alt === null || value.alt === undefined ? null : assertString(value.alt, where, 'image.alt'),
      };
    case 'selection_choice':
      if (value.kind !== 'vto.start') throw new Error(`${where}: selection_choice.kind is ${JSON.stringify(value.kind)}`);
      return {
        type: 'selection_choice',
        kind: 'vto.start',
        payload: assertRecord(value.payload, where, 'selection_choice.payload'),
      };
    case 'task_card':
      return {
        type: 'task_card',
        task_id: assertString(value.task_id, where, 'task_card.task_id'),
        title: assertString(value.title, where, 'task_card.title'),
        state: (value.state === 'done' || value.state === 'failed' || value.state === 'cancelled')
          ? value.state : (() => { throw new Error(`${where}: task_card.state is ${JSON.stringify(value.state)}`); })(),
        children: Array.isArray(value.children) ? value.children : [],
      };
    case 'action':
      if (value.kind !== 'vto.start' && value.kind !== 'wardrobe.add_item') {
        throw new Error(`${where}: action.kind is ${JSON.stringify(value.kind)}`);
      }
      return {
        type: 'action',
        action_id: assertString(value.action_id, where, 'action.action_id'),
        approval_id: assertString(value.approval_id, where, 'action.approval_id'),
        kind: value.kind,
      };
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
  return {
    message_id: assertString(raw.message_id, where, 'message.message_id'),
    parent_id: assertNullableString(raw.parent_id, where, 'message.parent_id'),
    role,
    status,
    parts: partsRaw.map((part, index) => parsePart(part, `${where} part ${index}`)),
    version: assertInteger(raw.version, where, 'message.version', 1),
    reply_id: assertNullableString(raw.reply_id, where, 'message.reply_id'),
    created_at: assertString(raw.created_at, where, 'message.created_at'),
    terminal_at: assertNullableString(raw.terminal_at, where, 'message.terminal_at'),
    error_code: assertNullableString(raw.error_code, where, 'message.error_code'),
  };
}

export function parseReplyView(value: unknown, where: string): ReplyView {
  const raw = assertRecord(value, where, 'ReplyView');
  const message = parseMessageView(raw.message, `${where} message`);
  return {
    reply_id: assertString(raw.reply_id, where, 'reply_id'),
    conversation_id: assertString(raw.conversation_id, where, 'conversation_id'),
    message,
    status: message.status,
    terminal: isReplyTerminal(message.status),
  };
}

export function isReplyTerminal(status: string): boolean {
  return (TERMINAL_REPLY_STATUSES as readonly string[]).includes(status);
}

export function parseAdmissionReceipt(value: unknown, where: string): AdmissionReceipt {
  const raw = assertRecord(value, where, 'AdmissionReceipt');
  return {
    conversation_id: assertString(raw.conversation_id, where, 'conversation_id'),
    user_message_id: assertNullableString(raw.user_message_id, where, 'user_message_id'),
    reply_id: assertString(raw.reply_id, where, 'reply_id'),
    assistant_message_id: assertString(raw.assistant_message_id, where, 'assistant_message_id'),
    duplicate: raw.duplicate === true,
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
    retryable: raw.retryable === true,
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

export function parseActionView(value: unknown, where: string): ActionView {
  const raw = assertRecord(value, where, 'ActionView');
  if (!(ACTION_STATUSES as readonly string[]).includes(String(raw.status))) {
    throw new Error(`${where}: action status ${JSON.stringify(raw.status)} is not published`);
  }
  if (raw.kind !== 'vto.start' && raw.kind !== 'wardrobe.add_item') {
    throw new Error(`${where}: action kind ${JSON.stringify(raw.kind)} is not published`);
  }
  let refund: ActionRefund | null = null;
  if (raw.refund !== null && raw.refund !== undefined) {
    const refundRaw = assertRecord(raw.refund, where, 'refund');
    refund = {
      amount: assertInteger(refundRaw.amount, where, 'refund.amount', 0),
      refunded_at: assertString(refundRaw.refunded_at, where, 'refund.refunded_at'),
    };
  }
  if (raw.receipt !== null && raw.receipt !== undefined && !isRecord(raw.receipt)) {
    throw new Error(`${where}: receipt is neither null nor an object`);
  }
  return {
    action_id: assertString(raw.action_id, where, 'action_id'),
    approval_id: assertString(raw.approval_id, where, 'approval_id'),
    kind: raw.kind,
    status: raw.status as ActionStatus,
    gate_seq: assertInteger(raw.gate_seq, where, 'gate_seq', 1),
    selection: assertRecord(raw.selection, where, 'selection'),
    credit_cost: assertInteger(raw.credit_cost, where, 'credit_cost', 0),
    created_at: assertString(raw.created_at, where, 'created_at'),
    expires_at: assertString(raw.expires_at, where, 'expires_at'),
    decided_at: assertNullableString(raw.decided_at, where, 'decided_at'),
    terminal_at: assertNullableString(raw.terminal_at, where, 'terminal_at'),
    receipt: (raw.receipt ?? null) as Record<string, unknown> | null,
    refund,
    error_code: assertNullableString(raw.error_code, where, 'error_code'),
  };
}

// ---------------------------------------------------------------------------------------------
// Agent HTTP reads and admissions.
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
  threadId: string,
): Promise<ThreadSummary> {
  const url = agentURLOf(serviceUrl, `/threads/${encodeURIComponent(threadId)}`);
  const response = await request.get(url, { headers: agentHeaders(headers), timeout: AGENT_READ_TIMEOUT_MS });
  if (response.status() !== 200) throw new Error(`GET ${url} answered HTTP ${response.status()}`);
  const body = await jsonBody(response);
  if (!isRecord(body)) throw new Error(`GET ${url} answered no JSON object`);
  return parseThreadSummary(body.thread, `GET ${url} thread`);
}

export interface ThreadMessagePage {
  readonly threadId: string;
  readonly snapshotSeq: string;
  readonly defaultHeadId: string | null;
  readonly messages: readonly MessageView[];
  readonly pages: number;
}

/**
 * Page the whole conversation tree (`GET /chat/threads/{id}/messages`) until
 * `next_cursor` is null. The cursor binds the first page's snapshot and order
 * position; every page must agree on `snapshot_seq` and `default_head_id`.
 */
export async function readThreadMessages(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  threadId: string,
): Promise<ThreadMessagePage> {
  const messages: MessageView[] = [];
  let after: string | null = null;
  let lastCursor: string | null = null;
  let pages = 0;
  let snapshotSeq: string | undefined;
  let defaultHeadId: string | null | undefined;
  do {
    const query = new URLSearchParams({ limit: '100' });
    if (after !== null) query.set('after', after);
    const url = agentURLOf(
      serviceUrl,
      `/threads/${encodeURIComponent(threadId)}/messages?${query.toString()}`,
    );
    const response = await request.get(url, { headers: agentHeaders(headers), timeout: AGENT_READ_TIMEOUT_MS });
    if (response.status() !== 200) {
      throw new Error(`GET ${url} answered HTTP ${response.status()} instead of the message tree`);
    }
    const body = await jsonBody(response);
    if (!isRecord(body) || body.thread_id !== threadId) {
      throw new Error(`GET ${url} answered a malformed message page for ${threadId}`);
    }
    if (typeof body.snapshot_seq !== 'string' || !/^(0|[1-9][0-9]*)$/.test(body.snapshot_seq)) {
      throw new Error(`GET ${url} answered snapshot_seq ${JSON.stringify(body.snapshot_seq)} instead of a decimal string`);
    }
    if (snapshotSeq !== undefined && body.snapshot_seq !== snapshotSeq) {
      throw new Error(`GET ${url} changed snapshot_seq inside one message read`);
    }
    snapshotSeq = body.snapshot_seq;
    const pageHead = body.default_head_id;
    if (pageHead !== null && (typeof pageHead !== 'string' || pageHead.length === 0)) {
      throw new Error(`GET ${url} answered default_head_id ${JSON.stringify(pageHead)} neither null nor a message id`);
    }
    if (defaultHeadId !== undefined && pageHead !== defaultHeadId) {
      throw new Error(`GET ${url} changed default_head_id inside one message read`);
    }
    defaultHeadId = pageHead;
    if (!Array.isArray(body.messages)) throw new Error(`GET ${url} answered no messages array`);
    for (const [index, raw] of body.messages.entries()) {
      messages.push(parseMessageView(raw, `GET ${url} messages[${index}]`));
    }
    const next = body.next_cursor;
    if (next !== null && (typeof next !== 'string' || next.length === 0)) {
      throw new Error(`GET ${url} answered next_cursor neither null nor a non-empty cursor`);
    }
    if (next !== null && next === lastCursor) throw new Error(`GET ${url} repeated cursor ${next}`);
    lastCursor = next;
    after = next;
    pages += 1;
    if (pages > 100) throw new Error(`GET ${url} did not finish within 100 message pages`);
  } while (after !== null);
  if (snapshotSeq === undefined || defaultHeadId === undefined) {
    throw new Error(`GET the message tree for ${threadId} returned no page`);
  }
  const ids = new Set<string>();
  for (const message of messages) {
    if (ids.has(message.message_id)) {
      throw new Error(`The message tree for ${threadId} repeated message ${message.message_id}`);
    }
    if (message.parent_id !== null && !ids.has(message.parent_id)) {
      throw new Error(
        `The message tree for ${threadId} message ${message.message_id} names parent ${message.parent_id} `
        + 'which was not an earlier message of the same conversation tree',
      );
    }
    ids.add(message.message_id);
  }
  if (messages.length === 0 ? defaultHeadId !== null : defaultHeadId === null || !ids.has(defaultHeadId)) {
    throw new Error(
      `The message tree for ${threadId} answered default_head_id ${String(defaultHeadId)} for `
      + `${messages.length} stored message(s); the head must be null only for an empty tree`,
    );
  }
  return { threadId, snapshotSeq, defaultHeadId, messages, pages };
}

export interface AdmissionAnswer {
  readonly status: number;
  readonly receipt: AdmissionReceipt;
}

async function admissionAnswer(response: APIResponse, where: string): Promise<AdmissionAnswer> {
  const status = response.status();
  if (status !== 200 && status !== 201) {
    const text = await response.text().catch(() => '');
    throw new Error(`${where}: answered HTTP ${status} instead of an AdmissionReceipt (${text.slice(0, 400)})`);
  }
  return { status, receipt: parseAdmissionReceipt(await jsonBody(response), where) };
}

/** POST a new user message with an explicit parent and `Idempotency-Key`. */
export async function postUserMessage(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  threadId: string,
  input: {
    readonly idempotencyKey: string;
    readonly parentId: string | null;
    readonly parts: readonly UserMessagePart[];
  },
): Promise<AdmissionAnswer> {
  const url = agentURLOf(serviceUrl, `/threads/${encodeURIComponent(threadId)}/messages`);
  const response = await request.post(url, {
    headers: {
      ...agentHeaders(headers),
      'Content-Type': 'application/json',
      'Idempotency-Key': input.idempotencyKey,
    },
    data: JSON.stringify({ parent_id: input.parentId, parts: input.parts }),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  return admissionAnswer(response, `POST ${url}`);
}

/** POST an edit of an existing user message: a new user sibling under its parent. */
export async function postEditMessage(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  threadId: string,
  sourceMessageId: string,
  input: { readonly idempotencyKey: string; readonly parts: readonly UserMessagePart[] },
): Promise<AdmissionAnswer> {
  const url = agentURLOf(
    serviceUrl,
    `/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(sourceMessageId)}/edit`,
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
  return admissionAnswer(response, `POST ${url}`);
}

/**
 * POST a Reload (or Retry on a failed/expired/cancelled reply) of an assistant
 * message: a new assistant sibling under the same user parent and a new reply id.
 */
export async function postReloadMessage(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  threadId: string,
  sourceMessageId: string,
  idempotencyKey: string,
): Promise<AdmissionAnswer> {
  const url = agentURLOf(
    serviceUrl,
    `/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(sourceMessageId)}/reload`,
  );
  const response = await request.post(url, {
    headers: {
      ...agentHeaders(headers),
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    data: '{}',
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  return admissionAnswer(response, `POST ${url}`);
}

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

/** One parsed `event:`/`data:` frame of the reply SSE stream. */
export interface ReplyStreamEvent {
  readonly event: string;
  readonly view: ReplyView;
}

export interface ReplyStream {
  readonly events: readonly ReplyStreamEvent[];
  readonly comments: readonly string[];
}

/**
 * Parse a `GET /chat/replies/{replyId}/stream` body.
 *
 * The contract's stream is full snapshots: `snapshot` at connect, `update` for a
 * newer version and `done` as the terminal snapshot; a reply that is already terminal
 * sends one `done`. There is no `id`/`retry` field and no `[DONE]` sentinel.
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
    if (frameEvent !== 'snapshot' && frameEvent !== 'update' && frameEvent !== 'done') {
      throw new Error(`${where}: SSE event ${JSON.stringify(frameEvent)} is not snapshot/update/done`);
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
    events.push({ event: frameEvent, view: parseReplyView(parsed, `${where} ${frameEvent} event`) });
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
  replyId: string,
): Promise<ReplyStream> {
  const url = agentURLOf(serviceUrl, `/replies/${encodeURIComponent(replyId)}/stream`);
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
  if (stream.events.length === 0) throw new Error(`GET ${url} sent no snapshot/update/done event`);
  const last = stream.events[stream.events.length - 1];
  if (last.event !== 'done') throw new Error(`GET ${url} did not end with a done event (last was ${last.event})`);
  if (last.view.terminal !== true) throw new Error(`GET ${url} done event carries a non-terminal ReplyView`);
  return stream;
}

/**
 * One open reply SSE subscription observed live as frames arrive.
 *
 * `streamReply` only reads a stream that already ended (the terminal `done` shape).
 * This reader opens the stream while the attempt is in flight and exposes the
 * committed full snapshots as they arrive: first `snapshot`, then an `update`
 * whose version changed and the final `done` when the reply terminalises.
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
  replyId: string,
  description: string,
): Promise<LiveReplyStream> {
  const url = agentURLOf(serviceUrl, `/replies/${encodeURIComponent(replyId)}/stream`);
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
    throw new Error(`${description}: GET ${url} answered content-type ${contentType} instead of text/event-stream`);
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
      for (const event of parsed.events) events.push(event);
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
        + `(observed [${events.map((entry) => `${entry.event}@v${entry.view.message.version}`).join(', ')}])`,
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

export interface StopAnswer {
  readonly status: number;
  readonly view: ReplyView | undefined;
}

/** POST `.../stop`; a terminal Stop is an idempotent 200 returning the current view. */
export async function stopReply(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  replyId: string,
): Promise<StopAnswer> {
  const url = agentURLOf(serviceUrl, `/replies/${encodeURIComponent(replyId)}/stop`);
  const response = await request.post(url, {
    headers: agentHeaders(headers),
    data: '',
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  const status = response.status();
  if (status !== 200) return { status, view: undefined };
  return { status, view: parseReplyView(await jsonBody(response), `POST ${url}`) };
}

export interface DeleteAnswer {
  readonly status: number;
  readonly body: unknown;
}

/** DELETE a conversation; a 200 answers the published deleted/already_deleted receipt. */
export async function deleteThread(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  threadId: string,
): Promise<DeleteAnswer> {
  const url = agentURLOf(serviceUrl, `/threads/${encodeURIComponent(threadId)}`);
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
  threadId: string,
): Promise<{ readonly status: number; readonly body: unknown }> {
  const url = agentURLOf(serviceUrl, `/deletions/${encodeURIComponent(threadId)}/retry`);
  const response = await request.post(url, { headers: agentHeaders(headers), data: '', timeout: AGENT_READ_TIMEOUT_MS });
  return { status: response.status(), body: await jsonBody(response) };
}

// ---------------------------------------------------------------------------------------------
// Service-owned actions.
// ---------------------------------------------------------------------------------------------

export interface ActionAnswer {
  readonly status: number;
  readonly body: unknown;
}

function serviceHeaders(headers: Record<string, string>): Record<string, string> {
  return { ...headers, Accept: 'application/json' };
}

export async function getAction(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  actionId: string,
): Promise<ActionView> {
  const url = `${serviceUrl}/chat/actions/${encodeURIComponent(actionId)}`;
  const response = await request.get(url, { headers: serviceHeaders(headers), timeout: AGENT_READ_TIMEOUT_MS });
  if (response.status() !== 200) throw new Error(`GET ${url} answered HTTP ${response.status()}`);
  return parseActionView(await jsonBody(response), `GET ${url}`);
}

export async function postChatAction(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
): Promise<ActionAnswer> {
  const response = await request.post(`${serviceUrl}/chat/actions`, {
    headers: { ...serviceHeaders(headers), 'Content-Type': 'application/json' },
    data: JSON.stringify(body),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  return { status: response.status(), body: await jsonBody(response) };
}

export async function activateChatAction(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  actionId: string,
  body: { readonly approval_id: string; readonly source_message_id: string },
): Promise<ActionAnswer> {
  const response = await request.post(`${serviceUrl}/chat/actions/${encodeURIComponent(actionId)}/activate`, {
    headers: { ...serviceHeaders(headers), 'Content-Type': 'application/json' },
    data: JSON.stringify(body),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  return { status: response.status(), body: await jsonBody(response) };
}

export async function retireConversation(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationId: string,
  reason: 'conversation_deleted' | 'selection_change' = 'conversation_deleted',
): Promise<ActionAnswer> {
  const response = await request.post(`${serviceUrl}/chat/actions/retire-conversation`, {
    headers: { ...serviceHeaders(headers), 'Content-Type': 'application/json' },
    data: JSON.stringify({ conversation_id: conversationId, reason }),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  return { status: response.status(), body: await jsonBody(response) };
}

export async function decideAction(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  actionId: string,
  body: { readonly approval_id: string; readonly decision: 'allow' | 'deny' },
): Promise<ActionAnswer> {
  const response = await request.post(`${serviceUrl}/chat/actions/${encodeURIComponent(actionId)}/decision`, {
    headers: { ...serviceHeaders(headers), 'Content-Type': 'application/json' },
    data: JSON.stringify(body),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  return { status: response.status(), body: await jsonBody(response) };
}

export async function cancelAction(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  actionId: string,
): Promise<ActionAnswer> {
  const response = await request.post(`${serviceUrl}/chat/actions/${encodeURIComponent(actionId)}/cancel`, {
    headers: serviceHeaders(headers),
    data: '',
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  return { status: response.status(), body: await jsonBody(response) };
}

export interface OpenSummaries {
  readonly status: number;
  readonly open: readonly ActionOpenSummary[];
}

/** Read the owner-scoped list approval indicator (`POST /chat/actions/open-summaries`). */
export async function openActionSummaries(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  conversationIds: readonly string[],
): Promise<OpenSummaries> {
  const response = await request.post(`${serviceUrl}/chat/actions/open-summaries`, {
    headers: { ...serviceHeaders(headers), 'Content-Type': 'application/json' },
    data: JSON.stringify({ conversation_ids: [...conversationIds] }),
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  const status = response.status();
  const body = await jsonBody(response);
  if (status !== 200 || !isRecord(body) || !Array.isArray(body.open)) {
    return { status, open: [] };
  }
  return {
    status,
    open: body.open.map((value, index) => {
      const raw = assertRecord(value, `POST /chat/actions/open-summaries open[${index}]`, 'summary');
      return {
        conversation_id: assertString(raw.conversation_id, 'open summary', 'conversation_id'),
        action_id: assertString(raw.action_id, 'open summary', 'action_id'),
        approval_id: assertString(raw.approval_id, 'open summary', 'approval_id'),
        kind: assertString(raw.kind, 'open summary', 'kind'),
        expires_at: assertString(raw.expires_at, 'open summary', 'expires_at'),
      };
    }),
  };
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

/** Wait for a reply to reach one of the terminal statuses. */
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

/** Poll `GET /chat/actions/{id}` until a caller-supplied predicate holds. */
export async function waitForAction(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  actionId: string,
  predicate: (action: ActionView) => boolean,
  wait: AgentWait,
): Promise<ActionView> {
  let last: ActionView | undefined;
  let lastError: string | undefined;
  try {
    await expect.poll(async () => {
      try {
        const action = await getAction(request, serviceUrl, headers, actionId);
        last = action;
        lastError = undefined;
        return predicate(action);
      } catch (error) {
        lastError = messageOf(error);
        return false;
      }
    }, { timeout: wait.timeout, intervals: wait.intervals ?? [500, 1_000, 2_000, 5_000] }).toBe(true);
  } catch {
    throw new AgentWaitFailure(
      `${wait.description}: action ${actionId} did not reach the expected state within ${wait.timeout} ms `
      + `(last observed ${last === undefined ? 'nothing' : `status ${last.status} gate_seq ${last.gate_seq}`}`
      + `${lastError === undefined ? '' : `; last read failed: ${lastError}`})`,
    );
  }
  if (last === undefined) throw new AgentWaitFailure(`${wait.description}: the action was never read`);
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
 * Poll the thread's message tree until exactly `assistantMessageId` carries a
 * committed `action` part. Actions on other messages never satisfy the wait.
 */
export async function waitForActionPart(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  threadId: string,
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
        const history = await readThreadMessages(request, serviceUrl, headers, threadId);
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
      `${wait.description}: thread ${threadId} expected assistant message ${assistantMessageId} did not commit `
      + `an action part within ${wait.timeout} ms (last observed ${lastCount} message(s); expected message: ${lastExpected}; `
      + `all committed action parts: ${lastActions.length === 0 ? 'none' : `[${lastActions.join(', ')}]`}`
      + `${lastError === undefined ? '' : `; last read failed: ${lastError}`})`,
    );
  }
  if (found === undefined) {
    throw new AgentWaitFailure(
      `${wait.description}: thread ${threadId} expected assistant message ${assistantMessageId} exposed no action part after the wait`,
    );
  }
  return found;
}

export function actionPartsOf(parts: readonly MessagePart[]): readonly ActionPart[] {
  return parts.filter((part): part is ActionPart => part.type === 'action');
}

export function selectionChoicePartsOf(parts: readonly MessagePart[]): readonly SelectionChoicePart[] {
  return parts.filter((part): part is SelectionChoicePart => part.type === 'selection_choice');
}

export function messageTextOf(message: MessageView): string {
  return message.parts.filter((part): part is TextPart => part.type === 'text').map((part) => part.text).join('');
}

export function messagesWithReply(messages: readonly MessageView[], replyId: string): readonly MessageView[] {
  return messages.filter((message) => message.reply_id === replyId);
}

/** Find the newest assistant message of a thread whose reply is still pending/running. */
export function activeReplyOf(messages: readonly MessageView[]): MessageView | undefined {
  return [...messages].reverse().find((message) => (
    message.role === 'assistant' && (message.status === 'pending' || message.status === 'running') && message.reply_id !== null
  ));
}
