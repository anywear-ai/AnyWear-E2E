// #559: the approved checkpoint-memory qualification contract, in pure Node.
//
// ADR-0059 and its checkpoint-memory contract (AnyWear-Meta PR #423, merged unchanged at
// 988a1ec4de23109a3bd2d6169653ebd8ca980aab) replace the clean-room Option S direction.
// The approved qualification tuple is Client compiled 28 / Agent chat floor 28 / Service
// global compiled floor 27, with the `durable-checkpoint-v1` protocol and
// `checkpoint_memory` v1 advertised at `min_client_version` 28.
//
// This module owns only the approved constants and the pure decision rules that both the
// offline tests and the deployed candidate scenarios read. It reads no environment, calls
// no HTTP endpoint and imports nothing: an observation is handed to a validator and the
// validator either returns the normalized observation or throws a named error. The
// request/DTO parser for the deployed HTTP wire lives in `tests/support/agent-chat.ts`;
// this file carries no route or DTO shape beyond the capability and migration contract.

/** The protocol name the Agent advertises after the #559 cutover. */
export const CHECKPOINT_MEMORY_PROTOCOL = 'durable-checkpoint-v1';

/** The two capability members the Agent advertises beside the protocol (settled v1 JSON). */
export const CHECKPOINT_MEMORY_CAPABILITY = 'checkpoint_memory';
export const DURABLE_CHECKPOINT_CAPABILITY = 'durable_checkpoint';
export const CHECKPOINT_MEMORY_CAPABILITY_VERSION = 1;

/** The approved tuple: Client compiled 28, Agent chat floor 28, Service global floor 27. */
export const CLIENT_COMPILED_VERSION = 28;
export const AGENT_CHAT_FLOOR = 28;
export const SERVICE_GLOBAL_FLOOR = 27;

/** Everything the new protocol advertises is at min_client_version 28. */
export const CHECKPOINT_MEMORY_MIN_CLIENT_VERSION = 28;

/** Agent Drizzle schema v8: two chat tables, no transcript and no checkpoint-table DDL. */
export const AGENT_CHAT_SCHEMA_VERSION = 8;
export const AGENT_CHAT_TABLES = Object.freeze(['chat.conversations', 'chat.reply_attempts']);
export const AGENT_RETIRED_CHAT_TABLES = Object.freeze([
  'chat.messages', 'chat.branches', 'chat.action_states', 'thread_nodes',
]);

/** Service Recovery-A target: schema 34 / journal 41 ending at 0040. */
export const SERVICE_SCHEMA_VERSION = 34;
export const SERVICE_JOURNAL_VERSION = 41;
export const SERVICE_LAST_MIGRATION = '0040_weather_snapshot_cache_leases';
export const SERVICE_RETIRED_MIGRATION = '0041_service_actions';

/** The official saver's exact pin, schema, four tables and six migration rows. */
export const SAVER_PACKAGE = '@langchain/langgraph-checkpoint-postgres';
export const SAVER_PACKAGE_VERSION = '1.2.0';
export const SAVER_SCHEMA = 'agent_checkpoints';
export const SAVER_TABLES = Object.freeze([
  'checkpoint_migrations', 'checkpoints', 'checkpoint_blobs', 'checkpoint_writes',
]);
export const SAVER_MIGRATION_ROWS = Object.freeze([0, 1, 2, 3, 4, 5]);

/** The closed reply-attempt status vocabulary (R-b). */
export const REPLY_ATTEMPT_STATUSES = Object.freeze([
  'pending', 'running', 'complete', 'failed', 'cancelled', 'expired',
]);
const ACTIVE_REPLY_STATUSES = Object.freeze(['pending', 'running']);

/** R-b's required columns and the columns that would make it a transcript, lease or budget. */
export const REPLY_ATTEMPT_REQUIRED_COLUMNS = Object.freeze([
  'assistant_message_id', 'owner_id', 'conversation_id', 'request_key',
  'request_fingerprint', 'status', 'execution_token', 'deadline_at',
]);
export const REPLY_ATTEMPT_FORBIDDEN_COLUMNS = Object.freeze([
  'text', 'content', 'body', 'parts', 'transcript', 'message_text', 'raw_tool_result',
  'lease', 'lease_owner', 'lease_expires_at', 'steps', 'output_tokens', 'token_budget',
]);

/** The immutable card lifecycle: open -> declined, or open -> allow_intent -> unknown -> submitted. */
export const CARD_STATES = Object.freeze(['open', 'declined', 'allow_intent', 'unknown', 'submitted']);

/** Service's existing ordinary idempotency window for one Allow request. */
export const SERVICE_IDEMPOTENCY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** VTO generation statuses that make `DELETE /vto/generations/{id}` refuse with 409. */
export const NON_TERMINAL_VTO_STATUSES = Object.freeze(['Pending', 'Processing']);

/** The retired Service action surface; no route below this prefix may exist after recovery. */
export const RETIRED_SERVICE_ACTION_PREFIX = '/chat/actions';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertObject(value, where, field = 'observation') {
  if (!isRecord(value)) throw new Error(`${where}: ${field} is not an object (${JSON.stringify(value)})`);
  return value;
}

function assertString(value, where, field) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${where}: ${field} is not a non-empty string (${JSON.stringify(value)})`);
  }
  return value;
}

function assertInteger(value, where, field, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${where}: ${field} is not a safe integer in [${min}, ${max}] (${JSON.stringify(value)})`);
  }
  return value;
}

function sortedUnique(values, where, field) {
  if (!Array.isArray(values) || !values.every((value) => typeof value === 'string' && value.length > 0)) {
    throw new Error(`${where}: ${field} is not an array of non-empty strings (${JSON.stringify(values)})`);
  }
  const sorted = [...values].sort();
  for (let index = 1; index < sorted.length; index += 1) {
    if (sorted[index] === sorted[index - 1]) {
      throw new Error(`${where}: ${field} repeats ${JSON.stringify(sorted[index])}`);
    }
  }
  return sorted;
}

// ---------------------------------------------------------------------------------------------
// Tuple and capability.
// ---------------------------------------------------------------------------------------------

/**
 * The exact top-level member set of the settled #559 capability JSON. The retired
 * Option S `durable_messages` capability and the retired `native_thread_tree` member
 * must be absent, never merely false.
 */
export const CHECKPOINT_CAPABILITY_KEYS = Object.freeze([
  'chat_protocol', 'min_client_version', 'durable_checkpoint', 'checkpoint_memory',
  'conversations', 'try_on_selection', 'image_input', 'image_output',
]);

function assertExactKeys(value, expected, where, field) {
  const keys = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (keys.length !== wanted.length || keys.some((key, index) => key !== wanted[index])) {
    throw new Error(
      `${where}: ${field} carries the keys [${keys.join(', ')}], not exactly [${wanted.join(', ')}]`,
    );
  }
}

function parseCapabilityGate(value, where, member) {
  const raw = assertObject(value, where, member);
  assertExactKeys(raw, ['version', 'min_client_version'], where, member);
  assertInteger(raw.version, where, `${member}.version`, { min: 1 });
  assertInteger(raw.min_client_version, where, `${member}.min_client_version`, { min: 1 });
  if (raw.version !== CHECKPOINT_MEMORY_CAPABILITY_VERSION) {
    throw new Error(
      `${where}: ${member}.version is ${raw.version}, expected ${CHECKPOINT_MEMORY_CAPABILITY_VERSION}`,
    );
  }
  if (raw.min_client_version !== CHECKPOINT_MEMORY_MIN_CLIENT_VERSION) {
    throw new Error(
      `${where}: ${member}.min_client_version is ${raw.min_client_version}, `
      + `expected ${CHECKPOINT_MEMORY_MIN_CLIENT_VERSION}`,
    );
  }
  return { version: raw.version, minClientVersion: raw.min_client_version };
}

/**
 * Validate the deployed `GET /chat/capabilities` advertisement against the settled #559
 * tuple. The protocol, `durable_checkpoint` v1 and `checkpoint_memory` v1 all state
 * `min_client_version` 28, the top-level member set is exact, and the retired Option S
 * `durable_messages` capability / `native_thread_tree` member are absent.
 */
export function validateCheckpointCapabilities(body, where = 'GET /chat/capabilities') {
  const value = assertObject(body, where);
  assertExactKeys(value, CHECKPOINT_CAPABILITY_KEYS, where, 'the capability body');
  if (value.chat_protocol !== CHECKPOINT_MEMORY_PROTOCOL) {
    throw new Error(
      `${where}: chat_protocol is ${JSON.stringify(value.chat_protocol)} instead of `
      + `${JSON.stringify(CHECKPOINT_MEMORY_PROTOCOL)}`,
    );
  }
  assertInteger(value.min_client_version, where, 'min_client_version', { min: 1 });
  if (value.min_client_version !== CHECKPOINT_MEMORY_MIN_CLIENT_VERSION) {
    throw new Error(
      `${where}: min_client_version is ${value.min_client_version}, expected ${CHECKPOINT_MEMORY_MIN_CLIENT_VERSION}`,
    );
  }
  const durableCheckpoint = parseCapabilityGate(value[DURABLE_CHECKPOINT_CAPABILITY], where, DURABLE_CHECKPOINT_CAPABILITY);
  const checkpointMemory = parseCapabilityGate(value[CHECKPOINT_MEMORY_CAPABILITY], where, CHECKPOINT_MEMORY_CAPABILITY);
  const conversations = assertObject(value.conversations, where, 'conversations');
  if (conversations.version !== 1 || conversations.enabled !== true) {
    throw new Error(`${where}: conversations is not {version: 1, enabled: true} (${JSON.stringify(conversations)})`);
  }
  const tryOnSelection = assertObject(value.try_on_selection, where, 'try_on_selection');
  if (tryOnSelection.version !== 1 || tryOnSelection.min_client_version !== 28) {
    throw new Error(`${where}: try_on_selection is not {version: 1, min_client_version: 28}`);
  }
  const imageInput = assertObject(value.image_input, where, 'image_input');
  if (imageInput.available !== true && imageInput.available !== false) {
    throw new Error(`${where}: image_input.available is not a boolean`);
  }
  const imageOutput = assertObject(value.image_output, where, 'image_output');
  if (imageOutput.max_images_per_message !== 4) {
    throw new Error(`${where}: image_output.max_images_per_message is not 4`);
  }
  return {
    chatProtocol: CHECKPOINT_MEMORY_PROTOCOL,
    minClientVersion: value.min_client_version,
    durableCheckpoint,
    checkpointMemory,
  };
}

/** A Client below the Agent chat floor is refused; the floor is the approved 28. */
export function clientMeetsAgentChatFloor(clientVersion) {
  return Number.isSafeInteger(clientVersion) && clientVersion >= AGENT_CHAT_FLOOR;
}

export { AGENT_CHAT_FLOOR as CHECKPOINT_CHAT_FLOOR };

/**
 * Validate the Agent's public `/chat/health` declaration: the chat floor 28, the
 * `durable-checkpoint-v1` protocol and Agent schema 8. The identity fields (`status`,
 * `agent_commit`, `agent_image_digest`, `service_contract`) are read by the deployed
 * wire parser.
 */
export function validateAgentCheckpointHealth(body, where = 'GET /chat/health') {
  const value = assertObject(body, where);
  assertInteger(value.minimum_client_version, where, 'minimum_client_version', { min: 1 });
  if (value.minimum_client_version !== AGENT_CHAT_FLOOR) {
    throw new Error(
      `${where}: minimum_client_version is ${value.minimum_client_version}, expected the Agent chat floor ${AGENT_CHAT_FLOOR}`,
    );
  }
  if (value.chat_protocol !== CHECKPOINT_MEMORY_PROTOCOL) {
    throw new Error(`${where}: chat_protocol is ${JSON.stringify(value.chat_protocol)}`);
  }
  if (value.schema_version !== AGENT_CHAT_SCHEMA_VERSION) {
    throw new Error(
      `${where}: schema_version is ${JSON.stringify(value.schema_version)}, expected ${AGENT_CHAT_SCHEMA_VERSION}`,
    );
  }
  return {
    minimumClientVersion: value.minimum_client_version,
    chatProtocol: CHECKPOINT_MEMORY_PROTOCOL,
    schemaVersion: value.schema_version,
  };
}

// ---------------------------------------------------------------------------------------------
// Agent artifact / migration declaration (settled with the Agent HTTP contract v1).
// ---------------------------------------------------------------------------------------------

/** The existing migrate task that owns saver setup; nothing else may call setup(). */
export const AGENT_MIGRATE_ENTRYPOINT = 'node dist/agent-migrate.js';
export const AGENT_SAVER_SETUP_DECLARATION = Object.freeze({
  packageName: SAVER_PACKAGE,
  packageVersion: SAVER_PACKAGE_VERSION,
  schema: SAVER_SCHEMA,
  tables: SAVER_TABLES,
  migrationRows: SAVER_MIGRATION_ROWS,
  setup: 'official PostgresSaver.setup() once, inside one serialized migrate one-shot',
  advisoryLock: 'PostgreSQL session advisory lock spanning official setup and verification',
  runtimeReplicasCallSetup: false,
});
export const AGENT_READINESS_SCHEMA_REASONS = Object.freeze([
  'checkpoint-schema-missing', 'checkpoint-schema-incomplete',
]);
export const AGENT_READINESS_ORDER = Object.freeze([
  'drizzle_journal_at_least_8_and_two_chat_tables',
  'official_saver_rows_0_through_5_and_four_tables',
]);
export const AGENT_DATABASE_ROLES = Object.freeze({
  runtime: 'USAGE on agent_checkpoints plus SELECT/INSERT/UPDATE/DELETE on its four tables (no DDL)',
  migrate: 'CREATE on database/schema, DDL on the saver tables, plus the same DML',
});

/**
 * Validate a deployed Agent readiness declaration for the saver boundary. The two
 * reasons are the closed failure vocabulary the Agent contract states; both must be
 * declared, and the readiness order checks the Drizzle boundary before the saver's.
 */
export function validateAgentSaverDeclaration(declaration, where = 'Agent saver declaration') {
  const value = assertObject(declaration, where);
  if (value.packageName !== SAVER_PACKAGE || value.version !== SAVER_PACKAGE_VERSION) {
    throw new Error(
      `${where}: saver pin is ${JSON.stringify(value.packageName)}@${JSON.stringify(value.version)}, `
      + `expected ${SAVER_PACKAGE}@${SAVER_PACKAGE_VERSION}`,
    );
  }
  if (value.setupVia !== AGENT_MIGRATE_ENTRYPOINT || value.runtimeReplicasCallSetup !== false) {
    throw new Error(`${where}: official setup must run only through ${AGENT_MIGRATE_ENTRYPOINT} in the migrate one-shot`);
  }
  if (value.advisoryLockSpansSetupAndVerify !== true) {
    throw new Error(`${where}: the migrate advisory lock must span official setup and verification`);
  }
  if (!Array.isArray(value.readinessReasons)) {
    throw new Error(`${where}: readinessReasons is not an array`);
  }
  for (const reason of AGENT_READINESS_SCHEMA_REASONS) {
    if (!value.readinessReasons.includes(reason)) {
      throw new Error(`${where}: readiness reason ${JSON.stringify(reason)} is not declared`);
    }
  }
  return value;
}

// ---------------------------------------------------------------------------------------------
// Official saver readiness.
// ---------------------------------------------------------------------------------------------

/**
 * Validate the deployed saver readiness declaration: the official `agent_checkpoints`
 * schema, exactly the four official tables and exactly the migration rows `0..5`.
 *
 * Missing, extra, gapped, duplicated or divergent state is a named refusal — the saver's
 * `setup()` is the only writer and runtime replicas never run DDL.
 */
export function validateSaverReadiness(observation, where = 'saver readiness') {
  const value = assertObject(observation, where);
  if (value.schema !== SAVER_SCHEMA) {
    throw new Error(`${where}: schema is ${JSON.stringify(value.schema)} instead of ${JSON.stringify(SAVER_SCHEMA)}`);
  }
  const tables = sortedUnique(value.tables, where, 'tables');
  const expectedTables = [...SAVER_TABLES].sort();
  const missing = expectedTables.filter((table) => !tables.includes(table));
  const extra = tables.filter((table) => !expectedTables.includes(table));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `${where}: tables are [${tables.join(', ')}]; missing [${missing.join(', ')}], extra [${extra.join(', ')}]. `
      + `Official setup creates exactly [${expectedTables.join(', ')}]`,
    );
  }
  if (!Array.isArray(value.migrationRows) || !value.migrationRows.every((row) => Number.isSafeInteger(row))) {
    throw new Error(`${where}: migrationRows is not an array of integers (${JSON.stringify(value.migrationRows)})`);
  }
  const rows = [...value.migrationRows];
  if (new Set(rows).size !== rows.length) {
    throw new Error(`${where}: migrationRows repeats a version: [${rows.join(', ')}]`);
  }
  const sortedRows = [...rows].sort((left, right) => left - right);
  const expectedRows = [...SAVER_MIGRATION_ROWS];
  if (sortedRows.length !== expectedRows.length || sortedRows.some((row, index) => row !== expectedRows[index])) {
    const missingRows = expectedRows.filter((row) => !sortedRows.includes(row));
    const extraRows = sortedRows.filter((row) => !expectedRows.includes(row));
    throw new Error(
      `${where}: migrationRows are [${rows.join(', ')}]; missing [${missingRows.join(', ')}], extra [${extraRows.join(', ')}]. `
      + `The official 1.2.0 setup owns exactly [${expectedRows.join(', ')}]`,
    );
  }
  return { schema: value.schema, tables: expectedTables, migrationRows: expectedRows };
}

/** The official saver pin the tuple qualifies; any other version is a named refusal. */
export function validateSaverPackagePin(observation, where = 'saver pin') {
  const value = assertObject(observation, where);
  if (value.packageName !== SAVER_PACKAGE) {
    throw new Error(`${where}: packageName is ${JSON.stringify(value.packageName)} instead of ${JSON.stringify(SAVER_PACKAGE)}`);
  }
  if (value.version !== SAVER_PACKAGE_VERSION) {
    throw new Error(`${where}: version is ${JSON.stringify(value.version)} instead of ${JSON.stringify(SAVER_PACKAGE_VERSION)}`);
  }
  return { packageName: value.packageName, version: value.version };
}

// ---------------------------------------------------------------------------------------------
// Service Recovery-A and schema-34 target.
// ---------------------------------------------------------------------------------------------

/**
 * Recovery-A preconditions: the partial #554 state is schema 35 / journal 42 and must hold
 * exactly zero `service_actions` rows of any status and zero non-null `service_action_id`
 * links. Any row, any status, blocks the reverse for separate disposition.
 */
export function validateServiceRecoveryPreconditions(observation, where = 'Recovery-A preconditions') {
  const value = assertObject(observation, where);
  assertInteger(value.schemaVersion, where, 'schemaVersion', { min: 1 });
  assertInteger(value.journalVersion, where, 'journalVersion', { min: 1 });
  assertInteger(value.actionRowCount, where, 'actionRowCount');
  assertInteger(value.actionLinkCount, where, 'actionLinkCount');
  if (value.schemaVersion !== 35 || value.journalVersion !== 42) {
    throw new Error(
      `${where}: the state to reverse is schema 35 / journal 42, observed `
      + `${value.schemaVersion} / ${value.journalVersion}; this is not the #554 partial state`,
    );
  }
  if (value.actionRowCount !== 0) {
    throw new Error(
      `${where}: service_actions holds ${value.actionRowCount} row(s); every row of any status blocks the reverse `
      + 'and requires separately reviewed disposition. Nothing may be deleted to satisfy this gate',
    );
  }
  if (value.actionLinkCount !== 0) {
    throw new Error(
      `${where}: ${value.actionLinkCount} non-null service_action_id link(s) remain; the reverse requires exactly zero`,
    );
  }
  return { schemaVersion: 35, journalVersion: 42, actionRowCount: 0, actionLinkCount: 0 };
}

/**
 * The Service target after Recovery-A: schema 34, journal 41, ending at
 * `0040_weather_snapshot_cache_leases`, with no `service_actions` table and no
 * `service_action_id` column. Leaving schema 35 is not compliant.
 */
export function validateServiceRecoveryTarget(observation, where = 'Service recovery target') {
  const value = assertObject(observation, where);
  if (value.schemaVersion !== SERVICE_SCHEMA_VERSION || value.journalVersion !== SERVICE_JOURNAL_VERSION) {
    throw new Error(
      `${where}: schema/journal is ${value.schemaVersion}/${value.journalVersion}, expected `
      + `${SERVICE_SCHEMA_VERSION}/${SERVICE_JOURNAL_VERSION}`,
    );
  }
  if (value.lastMigration !== SERVICE_LAST_MIGRATION) {
    throw new Error(
      `${where}: lastMigration is ${JSON.stringify(value.lastMigration)}, expected ${JSON.stringify(SERVICE_LAST_MIGRATION)}`,
    );
  }
  if (Array.isArray(value.tables) && value.tables.includes('service_actions')) {
    throw new Error(`${where}: the service_actions table is still present after Recovery-A`);
  }
  if (Array.isArray(value.actionLinkColumns) && value.actionLinkColumns.length > 0) {
    throw new Error(
      `${where}: service_action_id columns remain: [${value.actionLinkColumns.join(', ')}]`,
    );
  }
  if (Array.isArray(value.migrations) && value.migrations.includes(SERVICE_RETIRED_MIGRATION)) {
    throw new Error(`${where}: the ${SERVICE_RETIRED_MIGRATION} journal row is still present`);
  }
  return {
    schemaVersion: SERVICE_SCHEMA_VERSION,
    journalVersion: SERVICE_JOURNAL_VERSION,
    lastMigration: SERVICE_LAST_MIGRATION,
  };
}

// ---------------------------------------------------------------------------------------------
// Agent Drizzle schema v8 and slim R-b reply controls.
// ---------------------------------------------------------------------------------------------

/**
 * Agent chat schema v8 declares exactly `chat.conversations` and `chat.reply_attempts`
 * (plus any non-chat app tables the observation lists separately); the retired transcript
 * and mirror tables must be absent.
 */
export function validateAgentChatSchema(observation, where = 'Agent chat schema') {
  const value = assertObject(observation, where);
  if (value.schemaVersion !== AGENT_CHAT_SCHEMA_VERSION) {
    throw new Error(
      `${where}: schemaVersion is ${JSON.stringify(value.schemaVersion)} instead of ${AGENT_CHAT_SCHEMA_VERSION}`,
    );
  }
  const tables = sortedUnique(value.chatTables, where, 'chatTables');
  for (const retired of AGENT_RETIRED_CHAT_TABLES) {
    if (tables.includes(retired)) throw new Error(`${where}: the retired ${retired} table still exists`);
  }
  const expected = [...AGENT_CHAT_TABLES].sort();
  if (tables.length !== expected.length || tables.some((table, index) => table !== expected[index])) {
    throw new Error(
      `${where}: chat tables are [${tables.join(', ')}], expected exactly [${expected.join(', ')}]`,
    );
  }
  return { schemaVersion: AGENT_CHAT_SCHEMA_VERSION, chatTables: expected };
}

/** The two chat tables must not contain any saver table: Drizzle never owns checkpoint DDL. */
export function validateNoSaverTablesInAgentSchema(tables, where = 'Agent Drizzle tables') {
  const names = sortedUnique(tables, where, 'tables');
  const offenders = names.filter((name) => SAVER_TABLES.includes(name) || name.startsWith(`${SAVER_SCHEMA}.`));
  if (offenders.length > 0) {
    throw new Error(`${where}: Drizzle declares saver table(s) [${offenders.join(', ')}]; the official saver owns them`);
  }
  return names;
}

/** A reply-attempt row is active only while pending or running. */
export function isActiveReplyStatus(status) {
  return ACTIVE_REPLY_STATUSES.includes(status);
}

export function isTerminalReplyStatus(status) {
  return REPLY_ATTEMPT_STATUSES.includes(status) && !isActiveReplyStatus(status);
}

/** At most one pending/running reply exists per (owner, conversation). */
export function assertSingleActiveReply(statuses, where = 'reply attempts') {
  if (!Array.isArray(statuses)) throw new Error(`${where}: statuses is not an array`);
  for (const status of statuses) {
    if (!REPLY_ATTEMPT_STATUSES.includes(status)) {
      throw new Error(`${where}: ${JSON.stringify(status)} is not one of the six reply-attempt statuses`);
    }
  }
  const active = statuses.filter(isActiveReplyStatus);
  if (active.length > 1) {
    throw new Error(`${where}: ${active.length} active replies [${active.join(', ')}] for one conversation; at most one is allowed`);
  }
  return active.length;
}

/** The slim execution table's columns: owner/reply control only, no content, lease or budget. */
export function validateReplyAttemptColumns(columns, where = 'chat.reply_attempts') {
  const names = sortedUnique(columns, where, 'columns');
  const missing = REPLY_ATTEMPT_REQUIRED_COLUMNS.filter((column) => !names.includes(column));
  if (missing.length > 0) {
    throw new Error(`${where}: missing required R-b columns [${missing.join(', ')}]`);
  }
  const forbidden = names.filter((name) => REPLY_ATTEMPT_FORBIDDEN_COLUMNS.includes(name));
  if (forbidden.length > 0) {
    throw new Error(
      `${where}: transcript, lease or budget column(s) [${forbidden.join(', ')}] are not part of the slim R-b table`,
    );
  }
  return names;
}

// ---------------------------------------------------------------------------------------------
// Owner-wide reply request key (R-b).
// ---------------------------------------------------------------------------------------------

/**
 * Decide what an owner-wide `(owner_id, request_key)` lookup does for one admission.
 *
 * `existing` is the row found for that owner/key, or null. `request` is the incoming
 * conversation and canonical fingerprint. The original receipt is replayed only when the
 * existing row belongs to the same conversation AND the same fingerprint; a different
 * fingerprint in the same conversation is 409, and a row in another conversation is 409
 * regardless of fingerprint and never replays the original receipt.
 */
export function classifyReplyKeyReuse(existing, request) {
  assertObject(request, 'reply request key', 'request');
  const conversationId = assertString(request.conversationId, 'reply request key', 'request.conversationId');
  const fingerprint = assertString(request.fingerprint, 'reply request key', 'request.fingerprint');
  if (existing === null || existing === undefined) return { outcome: 'admit' };
  const found = assertObject(existing, 'reply request key', 'existing');
  const existingConversationId = assertString(found.conversationId, 'reply request key', 'existing.conversationId');
  const existingFingerprint = assertString(found.fingerprint, 'reply request key', 'existing.fingerprint');
  if (existingConversationId !== conversationId) {
    return { outcome: 'conflict', status: 409, reason: 'key_used_in_another_conversation' };
  }
  if (existingFingerprint !== fingerprint) {
    return { outcome: 'conflict', status: 409, reason: 'fingerprint_mismatch' };
  }
  return { outcome: 'replay' };
}

// ---------------------------------------------------------------------------------------------
// Immutable API cards, ordinary Service idempotency and the narrowed replay guarantee.
// ---------------------------------------------------------------------------------------------

/**
 * `open -> declined` or `open -> allow_intent -> unknown -> submitted`; a verified
 * owner-bound Service acceptance may record `submitted` from `allow_intent` or `unknown`,
 * and a definite pre-commit refusal proving zero write and zero charge may reopen to
 * `open` only when no delivery can still be outstanding. Terminal states never reopen.
 * Replaying the current state is allowed (same-decision replay is safe).
 */
export function classifyCardTransition(from, to, evidence = {}) {
  if (!CARD_STATES.includes(from) || !CARD_STATES.includes(to)) {
    return { allowed: false, reason: 'unknown_state' };
  }
  if (from === to) return { allowed: true, reason: 'idempotent_replay' };
  if (from === 'open' && (to === 'declined' || to === 'allow_intent')) return { allowed: true };
  if ((from === 'allow_intent' || from === 'unknown') && to === 'submitted'
    && evidence.verifiedOwnerBoundAcceptance === true) {
    return { allowed: true };
  }
  if ((from === 'allow_intent' || from === 'unknown') && to === 'open'
    && evidence.definitePreCommitRefusalZeroEffect === true
    && evidence.noDeliveryOutstanding === true) {
    return { allowed: true };
  }
  if (from === 'allow_intent' && to === 'unknown') return { allowed: true };
  if (from === 'declined' || from === 'submitted') return { allowed: false, reason: 'terminal' };
  return { allowed: false, reason: 'not_in_lifecycle' };
}

/**
 * Within Service's existing ordinary seven-day `idempotency_records` window a duplicate
 * Allow follows Service's normal replay/conflict behaviour. Once the receipt has expired
 * or been cleaned up, a retained or replayed Allow may be treated as new and charge again
 * — the explicitly narrowed guarantee. A surviving receipt inside the window never
 * promises more than Service's ordinary replay/conflict answer.
 */
export function classifyAllowReplay({ receiptPresent, ageMs }) {
  if (!Number.isFinite(ageMs) || ageMs < 0) throw new Error(`allow replay ageMs is not a non-negative finite number (${ageMs})`);
  if (!receiptPresent) return 'may_charge_again';
  return ageMs < SERVICE_IDEMPOTENCY_WINDOW_MS ? 'service_replay_or_conflict_within_window' : 'may_charge_again';
}

/** The Allow request carries an ordinary Service Idempotency-Key, not a chat namespace. */
export function isOrdinaryServiceIdempotencyKey(key) {
  return typeof key === 'string' && key.length > 0 && key.length <= 128 && !key.startsWith('chat-action:v1:');
}

/** VTO DELETE stays terminal-only: Pending/Processing refuse with 409 and nothing changes. */
export function classifyGenerationDelete(status) {
  if (typeof status !== 'string' || status.length === 0) return 'unknown_status';
  return NON_TERMINAL_VTO_STATUSES.includes(status) ? 'refused_in_progress' : 'allowed_terminal_only';
}

/** The Service action surface is removed by Recovery-A; every path under it is gone. */
export function isRetiredServiceActionPath(pathname) {
  if (typeof pathname !== 'string') return false;
  return pathname === RETIRED_SERVICE_ACTION_PREFIX || pathname.startsWith(`${RETIRED_SERVICE_ACTION_PREFIX}/`);
}

// ---------------------------------------------------------------------------------------------
// Deletion (D1) and the v7 -> v8 import limitation.
// ---------------------------------------------------------------------------------------------

/** A tombstoned, foreign, unknown or malformed conversation is the same flat not-found. */
export function isFlatNotFound(status, body) {
  if (status !== 404 || !isRecord(body)) return false;
  const keys = Object.keys(body);
  return keys.length === 1 && keys[0] === 'error' && body.error === 'not_found';
}

/**
 * D1, accepted: deletion is visible-only. A tombstone returns the flat not-found
 * immediately, official `deleteThread` is best-effort with verification at that moment,
 * hidden zombie writes and checkpoint growth until whole-thread deletion are accepted,
 * and no physical-erasure, bounded-storage or per-checkpoint-GC promise is made.
 * Service effects survive conversation deletion.
 */
export const D1_DELETION_LIMITS = Object.freeze({
  visibleTombstone: 'flat_not_found',
  eraseWholeThread: 'official_deleteThread_best_effort_verified_at_that_moment',
  physicalErasurePromise: false,
  boundedStoragePromise: false,
  perCheckpointGc: false,
  serviceEffectsSurvive: true,
});

/**
 * v7 -> v8 import preserves visible history through official public state APIs; active v7
 * replies become terminal (cancelled/migrated) and are not resumed; legacy action parts
 * stay inert; migrated model memory is reconstructed from visible plain text only.
 */
export function migratedV7ReplyStatus(status) {
  if (ACTIVE_REPLY_STATUSES.includes(status)) return 'cancelled';
  if (isTerminalReplyStatus(status)) return status;
  throw new Error(`v7 reply status ${JSON.stringify(status)} is not a known reply attempt status`);
}

/** Migrated model memory carries visible plain-text messages only. */
export function validateMigratedMemoryMessages(messages, where = 'v7 migrated memory') {
  if (!Array.isArray(messages)) throw new Error(`${where}: messages is not an array`);
  for (const [index, message] of messages.entries()) {
    const entry = assertObject(message, `${where} message ${index}`);
    if (entry.role !== 'user' && entry.role !== 'assistant') {
      throw new Error(`${where} message ${index}: role ${JSON.stringify(entry.role)} is not visible user/assistant text`);
    }
    if (typeof entry.text !== 'string') {
      throw new Error(`${where} message ${index}: text is not a string; only visible plain text is recoverable`);
    }
  }
  return messages;
}

/** The approved v7 import limitation: hidden state is unrecoverable and never silently restored. */
export const V7_IMPORT_LIMITS = Object.freeze({
  memoryReconstructedFrom: 'visible_plain_text_only',
  hiddenReasoningRecoverable: false,
  toolStateRecoverable: false,
  compactedContextRecoverable: false,
  activeRepliesResumed: false,
  legacyActionParts: 'inert',
  oldV7Rows: 'frozen_until_verification_and_separate_drop_approval',
});

/** The sparse manifest is a non-content, non-reply-control overlay of the same saver. */
export const MANIFEST_FORBIDDEN_KEYS = Object.freeze([
  'messages', 'message_body', 'parts', 'text', 'prompt', 'reasoning', 'raw_tool_result',
  'child_transcript', 'request_key', 'request_fingerprint', 'execution_token', 'deadline_at',
]);
