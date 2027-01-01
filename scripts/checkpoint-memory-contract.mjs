// The checkpoint-memory qualification contract, in pure Node. The #559 contract facts
// (protocol, capability, Agent chat floor 28 and Service global compiled floor 27) remain
// the approved provenance; the tuple pins below follow the delivered release under
// qualification (#575).
//
// ADR-0059 and its checkpoint-memory contract (AnyWear-Meta PR #423, merged unchanged at
// 988a1ec4de23109a3bd2d6169653ebd8ca980aab) replace the clean-room Option S direction.
// The current qualification tuple is Client compiled 29 / Agent chat floor 28 / Service
// global compiled floor 27, with the `durable-checkpoint-v1` protocol and
// `checkpoint_memory` v1 advertised at `min_client_version` 28. The delivered Service
// under qualification reports schema 35 / journal 42 ending at
// `0041_e2e_cleanup_protocol_removal`; the journal and catalog are Service/Infra-owned
// evidence and the delivered Service has no action surface (#559 removed it and #566 did
// not restore it).
//
// This module owns only the approved constants and the pure decision rules that both the
// offline tests and the deployed candidate scenarios read. It reads no environment, calls
// no HTTP endpoint and imports nothing: an observation is handed to a validator and the
// validator either returns the normalized observation or throws a named error. The
// request/DTO parser for the deployed HTTP wire lives in `tests/support/agent-chat.ts`;
// this file carries no route or DTO shape beyond the capability and migration contract.
//
// These helpers are E2E-owned OFFLINE CONTRACT PINS, not implementation evidence. Only
// the capability and `/chat/health` validators are wired into the deployed candidate
// scenarios (through the HTTP DTO parser). The saver declaration, readiness, delivered
// Service schema, Agent schema and v7-import validators pin the reviewed cross-repository
// contract for `pnpm test:core`; the deployed gate downloads no Agent artifact bytes and
// reads no database row, so no deployed E2E scenario claims to have observed those states.

/** The protocol name the Agent advertises after the #559 cutover. */
export const CHECKPOINT_MEMORY_PROTOCOL = 'durable-checkpoint-v1';

/** The two capability members the Agent advertises beside the protocol (settled v1 JSON). */
export const CHECKPOINT_MEMORY_CAPABILITY = 'checkpoint_memory';
export const DURABLE_CHECKPOINT_CAPABILITY = 'durable_checkpoint';
export const STRUCTURED_PROPOSALS_CAPABILITY = 'structured_proposals';
export const TASK_ACTIVITY_CAPABILITY = 'task_activity';
export const CHECKPOINT_MEMORY_CAPABILITY_VERSION = 1;

/** The current qualification tuple: Client compiled 29, Agent chat floor 28, Service global floor 27. */
export const CLIENT_COMPILED_VERSION = 29;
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

/** The delivered Service schema under qualification: schema 35 / journal 42 ending at 0041_e2e_cleanup_protocol_removal. */
export const SERVICE_SCHEMA_VERSION = 35;
export const SERVICE_JOURNAL_VERSION = 42;
export const SERVICE_LAST_MIGRATION = '0041_e2e_cleanup_protocol_removal';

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
 * Option S `durable_messages` capability, the retired `native_thread_tree` member and
 * the cancelled #529 `try_on_selection` capability must be absent, never merely false.
 */
export const CHECKPOINT_CAPABILITY_KEYS = Object.freeze([
  'chat_protocol', 'min_client_version', 'durable_checkpoint', 'checkpoint_memory',
  'structured_proposals', 'task_activity',
  'conversations', 'image_input',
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
 * `durable_messages` / `native_thread_tree` members and the cancelled #529
 * `try_on_selection` capability are absent.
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
  const structuredProposals = parseCapabilityGate(
    value[STRUCTURED_PROPOSALS_CAPABILITY], where, STRUCTURED_PROPOSALS_CAPABILITY,
  );
  const taskActivity = parseCapabilityGate(value[TASK_ACTIVITY_CAPABILITY], where, TASK_ACTIVITY_CAPABILITY);
  const conversations = assertObject(value.conversations, where, 'conversations');
  if (conversations.version !== 1 || conversations.enabled !== true) {
    throw new Error(`${where}: conversations is not {version: 1, enabled: true} (${JSON.stringify(conversations)})`);
  }
  const imageInput = assertObject(value.image_input, where, 'image_input');
  assertExactKeys(imageInput, ['available'], where, 'image_input');
  if (imageInput.available !== true && imageInput.available !== false) {
    throw new Error(`${where}: image_input.available is not a boolean`);
  }
  return {
    chatProtocol: CHECKPOINT_MEMORY_PROTOCOL,
    minClientVersion: value.min_client_version,
    durableCheckpoint,
    checkpointMemory,
    structuredProposals,
    taskActivity,
  };
}

/** A Client below the Agent chat floor is refused; the floor is 28. */
export function clientMeetsAgentChatFloor(clientVersion) {
  return Number.isSafeInteger(clientVersion) && clientVersion >= AGENT_CHAT_FLOOR;
}

export { AGENT_CHAT_FLOOR as CHECKPOINT_CHAT_FLOOR };

/**
 * Validate the Agent's public `/chat/health` declaration.
 *
 * The existing health contract keeps `minimum_client_version` as the Service global
 * compiled floor — the identity's sealed `service_contract.client_version`, 27 —
 * NOT the Agent chat floor. The Agent chat floor 28 is advertised only through
 * `GET /chat/capabilities` (`min_client_version: 28` and the `durable_checkpoint` /
 * `checkpoint_memory` v1 gates at 28) and enforced on stateful `/chat/**` requests.
 * `/chat/health` still adds `chat_protocol: durable-checkpoint-v1` and Agent
 * `schema_version: 8`; the identity fields (`status`, `agent_commit`,
 * `agent_image_digest`, `service_contract`) are read by the deployed wire parser.
 */
export function validateAgentCheckpointHealth(body, where = 'GET /chat/health') {
  const value = assertObject(body, where);
  assertInteger(value.minimum_client_version, where, 'minimum_client_version', { min: 1 });
  if (value.minimum_client_version !== SERVICE_GLOBAL_FLOOR) {
    throw new Error(
      `${where}: minimum_client_version is ${value.minimum_client_version}, expected the Service global compiled floor `
      + `${SERVICE_GLOBAL_FLOOR} (the existing health contract field; the Agent chat floor ${AGENT_CHAT_FLOOR} is advertised by /chat/capabilities, not here)`,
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

/**
 * The paired gating check: `/chat/health.minimum_client_version` is the Service
 * global floor 27 while the Agent chat floor 28 comes from the enrolled
 * `/chat/capabilities` JSON (protocol + both v1 capability gates at 28). A health
 * value of 28 or a capability floor below 28, a missing capability member or the
 * retired protocol refuses by name.
 */
export function validateCheckpointTupleDeclaration(health, capabilities, where = 'Agent checkpoint tuple declaration') {
  const healthValue = validateAgentCheckpointHealth(health, `${where} /chat/health`);
  const capabilityValue = validateCheckpointCapabilities(capabilities, `${where} /chat/capabilities`);
  return {
    serviceFloor: healthValue.minimumClientVersion,
    chatFloor: capabilityValue.minClientVersion,
    chatProtocol: capabilityValue.chatProtocol,
    schemaVersion: healthValue.schemaVersion,
  };
}

// ---------------------------------------------------------------------------------------------
// Agent-owned sealed checkpointer declaration.
//
// This is the exact `checkpointer` object the Agent ships in its
// `checkpointer-contract.json` and in the sealed `agent-schema.json`, which Infra
// validates before any deploy/setup gate. The E2E copy is an OFFLINE contract pin:
// the deployed gate does not download the Agent artifact bytes, so no deployed
// E2E scenario claims to have observed this declaration.
// ---------------------------------------------------------------------------------------------

export const CHECKPOINTER_PROTOCOL = CHECKPOINT_MEMORY_PROTOCOL;
export const CHECKPOINTER_SETUP_ENTRYPOINT = Object.freeze(['node', 'dist/agent-migrate.js']);
export const CHECKPOINTER_SETUP_LOCK_KIND = 'pg_advisory_lock';
export const CHECKPOINTER_SETUP_LOCK_KEY = 559005590001;
export const CHECKPOINTER_READINESS_ROUTES = Object.freeze(['/readyz', '/chat/readyz']);
export const CHECKPOINTER_READINESS_CHECKS = Object.freeze([
  'drizzle-journal', 'checkpoint-migrations', 'checkpoint-tables',
]);
export const CHECKPOINTER_READINESS_FAILURE_REASONS = Object.freeze([
  'checkpoint-schema-missing', 'checkpoint-schema-incomplete',
]);

/**
 * Approved Option A Beta waiver (AnyWear #559 decision, recorded 2026-12-26): the
 * single existing `anywear_agent` database-owner login/secret is shared by the
 * runtime task family and the `agent-migrate` one-shot. There is no second runtime
 * DB role/secret. `ddl`/`calls_setup` describe the task family and code path only —
 * runtime false/false, migrate true/true — NOT PostgreSQL grant separation. Runtime
 * is NOT DML-only at the grant layer; the contract item "runtime role DML-only
 * tests" is waived as a Beta limitation and is never claimed as satisfied.
 */
export const CHECKPOINT_DATABASE_ROLE_WAIVER = Object.freeze({
  decision: 'anywear-issue-559-option-a-beta-deviation',
  issue: 'anywear-ai/AnyWear#559',
  approved: true,
  waived_verification_item: 'runtime role DML-only tests',
  limitation: 'one database-owner login anywear_agent is shared by the runtime and agent-migrate task families; only separate ECS task roles and code paths split DDL/setup. Runtime is NOT DML-only at the PostgreSQL grant layer.',
});

/** The exact honest roles object both repositories ship (login, booleans, strings, notes). */
export const CHECKPOINTER_ROLES = Object.freeze({
  runtime: Object.freeze({
    login: 'anywear_agent',
    ddl: false,
    calls_setup: false,
    schema_privileges: 'single_database_owner_login_runtime_code_dml_only',
    note: 'existing single database-owner login shared with migrate; runtime ECS task family and code path perform only read-only/DML SQL and never call setup()/DDL',
  }),
  migrate: Object.freeze({
    login: 'anywear_agent',
    ddl: true,
    calls_setup: true,
    schema_privileges: 'single_database_owner_login',
    note: 'existing single database-owner login; only the agent-migrate one-shot task family performs DDL and calls official setup() once under the advisory lock',
  }),
});

/** The exact sealed `checkpointer` declaration shape (10 top-level members). */
export const CHECKPOINTER_DECLARATION = Object.freeze({
  protocol: CHECKPOINTER_PROTOCOL,
  package: SAVER_PACKAGE,
  version: SAVER_PACKAGE_VERSION,
  schema: SAVER_SCHEMA,
  tables: [...SAVER_TABLES],
  migration_rows: [...SAVER_MIGRATION_ROWS],
  setup_entrypoint: [...CHECKPOINTER_SETUP_ENTRYPOINT],
  setup_lock: Object.freeze({ kind: CHECKPOINTER_SETUP_LOCK_KIND, key: CHECKPOINTER_SETUP_LOCK_KEY }),
  roles: CHECKPOINTER_ROLES,
  readiness: Object.freeze({
    routes: [...CHECKPOINTER_READINESS_ROUTES],
    checks: [...CHECKPOINTER_READINESS_CHECKS],
    failure_reasons: [...CHECKPOINTER_READINESS_FAILURE_REASONS],
    fail_closed: true,
  }),
});

export const CHECKPOINTER_DECLARATION_FIELDS = Object.freeze([
  'protocol', 'package', 'version', 'schema', 'tables', 'migration_rows',
  'setup_entrypoint', 'setup_lock', 'roles', 'readiness',
]);
const CHECKPOINTER_ROLE_FIELDS = Object.freeze(['login', 'ddl', 'calls_setup', 'schema_privileges', 'note']);
const CHECKPOINTER_READINESS_FIELDS = Object.freeze(['routes', 'checks', 'failure_reasons', 'fail_closed']);

function exactKeys(value, expected, where, field) {
  const keys = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (keys.length !== wanted.length || keys.some((key, index) => key !== wanted[index])) {
    throw new Error(`${where}: ${field} carries the keys [${keys.join(', ')}], not exactly [${wanted.join(', ')}]`);
  }
}

function exactStringArray(value, expected, where, field) {
  if (!Array.isArray(value) || value.length !== expected.length
    || value.some((entry, index) => entry !== expected[index])) {
    throw new Error(`${where}: ${field} is ${JSON.stringify(value)}, not exactly ${JSON.stringify([...expected])}`);
  }
  return value;
}

/**
 * Validate the exact Agent/Infra checkpointer declaration shape. This mirrors the
 * values the Agent ships and Infra consumes: same package/version/schema/tables/
 * rows, the `node dist/agent-migrate.js` setup vector, the exact advisory lock key,
 * the exact `anywear_agent` shared-login roles (including the honest Option A
 * `schema_privileges` strings and notes) and the exact readiness routes/checks/
 * failure reasons with `fail_closed: true`. A distinct runtime login or a
 * "runtime DML-only" grant claim refuses by name.
 */
export function validateCheckpointerDeclaration(declaration, where = 'Agent checkpointer declaration') {
  const value = assertObject(declaration, where);
  exactKeys(value, CHECKPOINTER_DECLARATION_FIELDS, where, 'the checkpointer declaration');
  if (value.protocol !== CHECKPOINTER_PROTOCOL) {
    throw new Error(`${where}: protocol is ${JSON.stringify(value.protocol)}, expected ${JSON.stringify(CHECKPOINTER_PROTOCOL)}`);
  }
  if (value.package !== SAVER_PACKAGE || value.version !== SAVER_PACKAGE_VERSION) {
    throw new Error(
      `${where}: saver is ${JSON.stringify(value.package)}@${JSON.stringify(value.version)}, expected `
      + `${SAVER_PACKAGE}@${SAVER_PACKAGE_VERSION}`,
    );
  }
  if (value.schema !== SAVER_SCHEMA) {
    throw new Error(`${where}: schema is ${JSON.stringify(value.schema)} instead of ${JSON.stringify(SAVER_SCHEMA)}`);
  }
  const tables = sortedUnique(value.tables, where, 'tables');
  const expectedTables = [...SAVER_TABLES].sort();
  if (tables.length !== expectedTables.length || tables.some((table, index) => table !== expectedTables[index])) {
    throw new Error(`${where}: tables are [${tables.join(', ')}], expected exactly [${expectedTables.join(', ')}]`);
  }
  exactStringArray(value.migration_rows, SAVER_MIGRATION_ROWS, where, 'migration_rows');
  exactStringArray(value.setup_entrypoint, CHECKPOINTER_SETUP_ENTRYPOINT, where, 'setup_entrypoint');
  const lock = assertObject(value.setup_lock, where, 'setup_lock');
  exactKeys(lock, ['kind', 'key'], where, 'setup_lock');
  if (lock.kind !== CHECKPOINTER_SETUP_LOCK_KIND) {
    throw new Error(`${where}: setup_lock.kind is ${JSON.stringify(lock.kind)}, expected ${JSON.stringify(CHECKPOINTER_SETUP_LOCK_KIND)}`);
  }
  assertInteger(lock.key, where, 'setup_lock.key', { min: 1 });
  if (lock.key !== CHECKPOINTER_SETUP_LOCK_KEY) {
    throw new Error(`${where}: setup_lock.key is ${lock.key}, expected ${CHECKPOINTER_SETUP_LOCK_KEY}`);
  }
  const roles = assertObject(value.roles, where, 'roles');
  exactKeys(roles, ['runtime', 'migrate'], where, 'roles');
  for (const roleName of ['runtime', 'migrate']) {
    const role = assertObject(roles[roleName], where, `roles.${roleName}`);
    exactKeys(role, CHECKPOINTER_ROLE_FIELDS, where, `roles.${roleName}`);
    const expected = CHECKPOINTER_ROLES[roleName];
    for (const field of CHECKPOINTER_ROLE_FIELDS) {
      if (role[field] !== expected[field]) {
        throw new Error(
          `${where}: roles.${roleName}.${field} is ${JSON.stringify(role[field])}, expected ${JSON.stringify(expected[field])}; `
          + `the approved Option A Beta waiver is the single anywear_agent login with honest schema_privileges `
          + `(${CHECKPOINT_DATABASE_ROLE_WAIVER.decision})`,
        );
      }
    }
  }
  if (roles.runtime.login !== roles.migrate.login) {
    throw new Error(`${where}: roles.runtime.login and roles.migrate.login differ; the approved waiver shares the single anywear_agent login`);
  }
  const readiness = assertObject(value.readiness, where, 'readiness');
  exactKeys(readiness, CHECKPOINTER_READINESS_FIELDS, where, 'readiness');
  exactStringArray(readiness.routes, CHECKPOINTER_READINESS_ROUTES, where, 'readiness.routes');
  exactStringArray(readiness.checks, CHECKPOINTER_READINESS_CHECKS, where, 'readiness.checks');
  exactStringArray(readiness.failure_reasons, CHECKPOINTER_READINESS_FAILURE_REASONS, where, 'readiness.failure_reasons');
  if (readiness.fail_closed !== true) {
    throw new Error(`${where}: readiness.fail_closed is ${JSON.stringify(readiness.fail_closed)}, expected true`);
  }
  return value;
}

/** Return the recorded Option A waiver facts after validating the exact declaration. */
export function validateCheckpointerRoleWaiver(declaration, where = 'Agent checkpointer declaration') {
  const value = validateCheckpointerDeclaration(declaration, where);
  return {
    ...CHECKPOINT_DATABASE_ROLE_WAIVER,
    runtime_login: value.roles.runtime.login,
    migrate_login: value.roles.migrate.login,
    shared_login: true,
    runtime: { ddl: value.roles.runtime.ddl, calls_setup: value.roles.runtime.calls_setup },
    migrate: { ddl: value.roles.migrate.ddl, calls_setup: value.roles.migrate.calls_setup },
  };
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
// Delivered Service schema and action-surface boundary.
// ---------------------------------------------------------------------------------------------

// The rejected #554 action migration, not the delivered index-41 cleanup migration
// `0041_e2e_cleanup_protocol_removal`; it must never occur in the delivered journal.
const SERVICE_FORBIDDEN_ACTION_MIGRATION = '0041_service_actions';

/** Unique non-empty strings in their original order; uniqueness never sorts or reorders. */
function uniqueStrings(values, where, field) {
  if (!Array.isArray(values) || !values.every((value) => typeof value === 'string' && value.length > 0)) {
    throw new Error(`${where}: ${field} is not an array of non-empty strings (${JSON.stringify(values)})`);
  }
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) throw new Error(`${where}: ${field} repeats ${JSON.stringify(value)}`);
    seen.add(value);
  }
  return values;
}

/**
 * Validate the delivered Service schema tuple and its bounded no-service-action surface.
 *
 * Required evidence: `schemaVersion` 35 and `journalVersion` 42, `lastMigration`
 * `0041_e2e_cleanup_protocol_removal`, a required `tables` array of unique non-empty
 * strings without `service_actions`, a required `actionLinkColumns` array of unique
 * non-empty strings that must be empty, and a required non-empty `migrations` array of
 * unique non-empty strings whose original ordered last element is the delivered tag and
 * which never contains the rejected #554 `0041_service_actions` tag. Uniqueness and the
 * tail check never reorder the supplied arrays. The supplied migration list need not
 * contain all 42 entries; journal 42 is the count pin.
 *
 * The guarantee is deliberately bounded: the delivered tuple plus the named
 * no-service-action surface. Complete #566 cleanup DDL remains Service/Infra-owned
 * evidence and is not checked here.
 */
export function validateDeliveredServiceSchema(observation, where = 'delivered Service schema') {
  const value = assertObject(observation, where);
  if (value.schemaVersion !== SERVICE_SCHEMA_VERSION || value.journalVersion !== SERVICE_JOURNAL_VERSION) {
    throw new Error(
      `${where}: schema/journal is ${JSON.stringify(value.schemaVersion)}/${JSON.stringify(value.journalVersion)}, `
      + `expected ${SERVICE_SCHEMA_VERSION}/${SERVICE_JOURNAL_VERSION}`,
    );
  }
  if (value.lastMigration !== SERVICE_LAST_MIGRATION) {
    throw new Error(
      `${where}: lastMigration is ${JSON.stringify(value.lastMigration)}, expected ${JSON.stringify(SERVICE_LAST_MIGRATION)}`,
    );
  }
  const tables = uniqueStrings(value.tables, where, 'tables');
  if (tables.includes('service_actions')) {
    throw new Error(
      `${where}: the service_actions table is present; the delivered Service has no action surface`,
    );
  }
  const actionLinkColumns = uniqueStrings(value.actionLinkColumns, where, 'actionLinkColumns');
  if (actionLinkColumns.length > 0) {
    throw new Error(
      `${where}: service_action_id columns are present: [${actionLinkColumns.join(', ')}]; `
      + 'the delivered Service has no action surface',
    );
  }
  const migrations = uniqueStrings(value.migrations, where, 'migrations');
  if (migrations.length === 0) {
    throw new Error(`${where}: migrations is empty; the delivered journal is not empty`);
  }
  if (migrations.includes(SERVICE_FORBIDDEN_ACTION_MIGRATION)) {
    throw new Error(
      `${where}: the ${SERVICE_FORBIDDEN_ACTION_MIGRATION} migration is the rejected #554 action migration `
      + 'and must never occur in the delivered journal',
    );
  }
  const tail = migrations[migrations.length - 1];
  if (tail !== SERVICE_LAST_MIGRATION) {
    throw new Error(
      `${where}: the ordered migrations tail is ${JSON.stringify(tail)}, `
      + `expected ${JSON.stringify(SERVICE_LAST_MIGRATION)}`,
    );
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

/** The retired Service action surface: #559 removed it and #566 did not restore it, so every path under it is gone. */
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

// ---------------------------------------------------------------------------------------------
// Approved VTO outcome-projection amendment (Meta PR #424 at 61dd9fc, contract 6.1 / 9.1).
//
// After Allow the existing immutable card reads the existing owner-scoped Service
// generation GET (read-time projection only). The public history DTO gains a typed
// `effect_id: UUID | null` on the action part: non-null only for a submitted
// `vto.start` card (the accepted generation id), null for every non-submitted VTO
// state, a legacy card and every wardrobe action. The Agent card state stays
// terminal `submitted` for every VTO outcome; no outcome enters checkpoints,
// the manifest or action state, no new assistant message or model run is created,
// and no Service route/schema/DDL is added. Polling is Client display only:
// visible + nonterminal -> about every 10s; stop terminal, 404, hidden or unmounted.
// Failed is bounded and shows no refund badge; unknown/timeout/5xx stays submitted
// and temporary-unavailable; 404 shows no-longer-available. Wardrobe add remains
// accepted-only with no outcome projection or polling.
// ---------------------------------------------------------------------------------------------

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const VTO_OUTCOME_ACTION_KIND = 'vto.start';
export const VTO_OUTCOME_POLL_INTERVAL_MS = 10_000;
export const VTO_OUTCOME_STATUSES = Object.freeze(['Pending', 'Processing', 'Complete', 'Failed']);
export const VTO_OUTCOME_TERMINAL_STATUSES = Object.freeze(['Complete', 'Failed']);

/** Client projection phases; only complete/failed/not_found stop the ~10s visible poll. */
export const VTO_OUTCOME_PHASES = Object.freeze([
  'loading', 'pending', 'processing', 'complete', 'failed', 'unavailable', 'not_found',
]);
export const VTO_OUTCOME_TERMINAL_PHASES = Object.freeze(['complete', 'failed', 'not_found']);
export const VTO_OUTCOME_RETRYABLE_PHASES = Object.freeze(['loading', 'pending', 'processing', 'unavailable']);

/** Classify the existing Service generation GET status; an unknown value is never a terminal outcome. */
export function classifyVtoOutcomeStatus(status) {
  if (status === 'Pending' || status === 'Processing') return 'in_progress';
  if (status === 'Complete') return 'complete';
  if (status === 'Failed') return 'failed';
  return 'unknown';
}

export function isTerminalVtoOutcomeStatus(status) {
  return VTO_OUTCOME_TERMINAL_STATUSES.includes(status);
}

/**
 * Map a Service status (or an unknown status) to the Client projection phase.
 * An unknown status is temporary-unavailable and stays retryable — never Failed
 * and never terminal. 404/deleted/foreign maps to the separate `not_found` stop.
 */
export function vtoOutcomePhaseForStatus(status) {
  if (status === 'Pending') return 'pending';
  if (status === 'Processing') return 'processing';
  if (status === 'Complete') return 'complete';
  if (status === 'Failed') return 'failed';
  return 'unavailable';
}

/**
 * The approved polling gate: a submitted VTO action with a non-null UUID effect_id
 * polls about every 10s only while the document is visible and the projection phase
 * is nonterminal. Terminal is only complete/failed; a 404/deleted/foreign read is
 * `not_found` and stops; unknown status, timeout and 5xx are `unavailable` and are
 * retried while visible. Hidden/unmounted states stop the loop.
 */
export function shouldPollVtoOutcome({ kind, agentState, effectId, phase, documentVisible }) {
  return kind === VTO_OUTCOME_ACTION_KIND
    && agentState === 'submitted'
    && typeof effectId === 'string'
    && UUID_PATTERN.test(effectId)
    && documentVisible === true
    && VTO_OUTCOME_PHASES.includes(phase)
    && !VTO_OUTCOME_TERMINAL_PHASES.includes(phase);
}

/**
 * Validate the public action part's new typed `effect_id` member.
 *
 * The field is required (`UUID | null`). A non-null value is only legal for a
 * `vto.start` action part whose Agent decision state is `submitted`; every
 * non-submitted VTO state, legacy card and every wardrobe action must carry null.
 * The value is a client-reported Service reference, shape-checked by the Agent
 * only; it is not proof of ownership or existence (the later owner-scoped Service
 * GET establishes the current outcome and ownership).
 */
export function validatePublicActionEffectId(action, where = 'public action part') {
  const value = assertObject(action, where);
  if (value.type !== 'action') throw new Error(`${where}: type is ${JSON.stringify(value.type)}, not "action"`);
  if (!Object.hasOwn(value, 'effect_id')) {
    throw new Error(`${where}: the action part has no effect_id member (it must be UUID | null)`);
  }
  const effectId = value.effect_id;
  if (effectId === null) return null;
  if (typeof effectId !== 'string' || !UUID_PATTERN.test(effectId)) {
    throw new Error(`${where}: effect_id is neither null nor a UUID (${JSON.stringify(effectId)})`);
  }
  if (value.legacy === true) {
    throw new Error(`${where}: a migrated legacy action part must carry effect_id null (no accepted Service reference is claimed)`);
  }
  if (value.kind !== VTO_OUTCOME_ACTION_KIND) {
    throw new Error(
      `${where}: a non-null effect_id is only exposed for a vto.start action part; `
      + `${JSON.stringify(value.kind)} actions (wardrobe add included) must carry null`,
    );
  }
  if (value.state !== 'submitted') {
    throw new Error(
      `${where}: a non-null effect_id is only exposed for a submitted vto.start action part; `
      + `state ${JSON.stringify(value.state)} must carry null`,
    );
  }
  return effectId;
}

/** The approved read-time projection scope, pinned for offline tests only. */
export const VTO_OUTCOME_PROJECTION_RULES = Object.freeze({
  readPath: '/vto/generations/{generation_id}',
  readBearer: 'current_in_memory_owner_bearer',
  readTriggers: Object.freeze(['mount', 'reload', 'new_device', 'focus', 'reconnect']),
  pollIntervalMs: VTO_OUTCOME_POLL_INTERVAL_MS,
  pollOnlyWhileVisibleAndNonterminal: true,
  terminalPhases: VTO_OUTCOME_TERMINAL_PHASES,
  retryablePhases: VTO_OUTCOME_RETRYABLE_PHASES,
  unknownStatusPhase: 'unavailable',
  stopOn: Object.freeze(['Complete', 'Failed', '404_deleted_foreign', 'hidden', 'unmounted']),
  complete: 'result_image_in_same_existing_card_memory_only_signed_url',
  failed: 'bounded_safe_error_no_refund_badge',
  unknownTimeout5xx: 'temporary_unavailable_agent_state_stays_submitted',
  notFound: 'no_longer_available_stops_polling_never_reposts_allow',
  refundBadge: false,
  newAssistantMessage: false,
  newCheckpointPublication: false,
  newModelRun: false,
  outcomeStoredInAgentState: false,
  staleBranchShowsCurrentServiceOutcome: true,
  splitRetryWithAcceptedEffect: 'agent_submitted_only_never_allow_repost',
  unresolvedRetry: 'existing_same_frozen_key_and_body_manual_retry',
  wardrobeOutcomeProjection: false,
  wardrobePolling: false,
  wardrobeDisplay: 'accepted_only_check_wardrobe',
  newServiceRoute: false,
  newServiceDdl: false,
  agentSse: false,
});

// ---------------------------------------------------------------------------------------------
// Structured native proposals (Meta #427/#428 approved contract; E2E offline pins only).
// ---------------------------------------------------------------------------------------------

/** The only three reserved proposal tool names; all are root-only and never public records. */
export const STRUCTURED_PROPOSAL_TOOL_NAMES = Object.freeze([
  'anywear_propose_vto_outfit',
  'anywear_propose_vto_items',
  'anywear_propose_wardrobe_add_item',
]);

export function isReservedProposalToolName(name) {
  return typeof name === 'string' && STRUCTURED_PROPOSAL_TOOL_NAMES.includes(name);
}

/** Fixed legacy-only disclosure text (the sanitizer never parses the omitted blocks). */
export const LEGACY_MACHINE_FORMATTED_TEXT_DISCLOSURE =
  'Legacy machine-formatted text was omitted. Saved action cards are authoritative.';

/**
 * Pure offline pins for the structured-proposal transport, settlement and rollout.
 * These are not deployed proof: the candidate capability assertion only reads the
 * positive capability; the suppression/settlement details are Client/Agent-tested.
 */
export const STRUCTURED_PROPOSAL_RULES = Object.freeze({
  proposalTransport: 'native_tool_calls',
  reservedToolNames: STRUCTURED_PROPOSAL_TOOL_NAMES,
  publicHistorySuppressed: true,
  publicStreamSuppressed: true,
  genericToolUiSuppressed: true,
  sourceArgumentsOrAcksNeverPublic: true,
  noPendingProposalPlaceholder: true,
  acceptedCardOnlyAfterGuardedSettlement: true,
  acceptedCardsFromManifestOnly: true,
  actionPartUnchanged: true,
  invalidProposalSettlement: 'complete_zero_cards_no_error_no_notice',
  invalidProposalStatus: 'complete',
  invalidProposalCardCount: 0,
  invalidProposalErrorCode: null,
  invalidProposalNotice: false,
  ordinaryInvalidProposalUsesProposalNotRegistered: false,
  newProseFenceProducesCard: false,
  legacyAcceptedTextMayBeOmitted: true,
  legacyOmissionDisclosure: LEGACY_MACHINE_FORMATTED_TEXT_DISCLOSURE,
  legacyIncompleteNoticeMayFollowDisclosure: true,
  legacySanitizerDisplayOnly: true,
  requiresPositiveCapability: STRUCTURED_PROPOSALS_CAPABILITY,
  newClientRefusesOldFenceProducingAgent: true,
  oldClientNewAgentCompatibleOnSameDto: true,
  drainOldWritersBeforeNativeAdmission: true,
  oldWriterRollbackAfterNativeTurns: false,
  newServiceDdlOrEndpoint: false,
  newPublicProposalEvent: false,
});

// ---------------------------------------------------------------------------------------------
// O7 compact task tool activity (approved companion amendment; offline pins only).
// ---------------------------------------------------------------------------------------------

export const TASK_ACTIVITY_VERSION = 1;
export const TASK_ACTIVITY_ARTIFACT_KEY = 'anywear_task_activity_v1';
export const TASK_ACTIVITY_TOOL_NAMES = Object.freeze(['query_wardrobe', 'get_weather']);
export const TASK_ACTIVITY_ACCEPTED_STATES = Object.freeze(['done', 'failed']);
export const TASK_ACTIVITY_LIVE_STATES = Object.freeze(['running', 'done', 'failed']);
export const TASK_ACTIVITY_MAX_PER_TASK = 16;
export const TASK_ACTIVITY_MAX_PER_REPLY = 64;
export const TASK_ACTIVITY_MAX_ENVELOPE_BYTES = 8 * 1024;
export const TASK_ACTIVITY_SSE_EVENT = 'task_activity';

export const TASK_ACTIVITY_RULES = Object.freeze({
  acceptedField: 'TaskCardPart.tool_activity',
  artifactKey: TASK_ACTIVITY_ARTIFACT_KEY,
  acceptedStates: TASK_ACTIVITY_ACCEPTED_STATES,
  liveStates: TASK_ACTIVITY_LIVE_STATES,
  toolNames: TASK_ACTIVITY_TOOL_NAMES,
  maxPerTask: TASK_ACTIVITY_MAX_PER_TASK,
  maxPerReply: TASK_ACTIVITY_MAX_PER_REPLY,
  maxEnvelopeBytes: TASK_ACTIVITY_MAX_ENVELOPE_BYTES,
  eventFields: Object.freeze([
    'reply_id', 'task_id', 'activity_id', 'tool_name', 'state', 'order',
  ]),
  eventOptionalRootFields: Object.freeze(['title', 'subagent_type', 'description']),
  summaryOnlyFallback: true,
  fullChildTranscript: false,
  newManifestField: false,
  newServiceChange: false,
  newDatabaseChange: false,
  newChildTool: false,
  entriesCarryNoArgumentsOrResults: true,
});

/**
 * A2 Stop semantics accepted as a companion amendment: the cancelled snapshot may
 * preserve the latest durably checkpointed partial; an uncheckpointed tail (including
 * an entire first response) may be lost. No new public status or error is added.
 */
export const A2_STOP_SEMANTICS = Object.freeze({
  immediateTokenStreaming: true,
  sharedDurableControlState: true,
  cancelledSnapshotMayPreserveLatestDurablePartial: true,
  uncheckpointedFirstResponseTailMayBeLost: true,
  newPublicStatus: false,
  newPublicStatuses: Object.freeze([]),
  newPublicErrorCode: false,
  newPublicErrorCodes: Object.freeze([]),
  dedicatedPublicField: false,
  acceptedTerminalStatus: 'cancelled',
  acceptedTerminalErrorCode: 'stopped',
});

// ---------------------------------------------------------------------------------------------
// #563 garment preview on try-on approval/action cards. Offline E2E pins only.
// ---------------------------------------------------------------------------------------------

export const GARMENT_PREVIEW_MAX_ITEMS = 5;
export const GARMENT_PREVIEW_NAME_MAX_CODE_POINTS = 120;
export const GARMENT_PREVIEW_MAX_SERIALIZED_UTF8_BYTES = 4096;
export const GARMENT_PREVIEW_ITEM_KEYS = Object.freeze(['item_id', 'name', 'image_id']);

/**
 * The optional preview is a data-only, immutable, proposal-time snapshot on new
 * nonlegacy vto.start cards. Its read parser is tolerant/all-or-nothing: only the
 * whole preview is dropped when malformed or over-bound; the action stays readable.
 * It adds no request/service call, capability, manifest version, route, SSE, status
 * or outcome, and revives no #529 chooser or selection capability.
 */
export const GARMENT_PREVIEW_RULES = Object.freeze({
  field: 'preview',
  itemKeys: GARMENT_PREVIEW_ITEM_KEYS,
  itemCountMin: 1,
  itemCountMax: GARMENT_PREVIEW_MAX_ITEMS,
  distinctItemId: true,
  repeatedImageIdAllowed: true,
  canonicalLowercaseUuidItemIdAndImageId: true,
  nameMaxCodePoints: GARMENT_PREVIEW_NAME_MAX_CODE_POINTS,
  maxSerializedUtf8Bytes: GARMENT_PREVIEW_MAX_SERIALIZED_UTF8_BYTES,
  onlyOn: 'nonlegacy_vto_start_action_part',
  legacyWardrobeOldInvalidNoPreview: true,
  exactClosedKeys: true,
  publicWireOmitsWhenAbsent: true,
  tolerantRead: 'drop_whole_preview_only_action_remains_readable',
  strictWrite: 'closed_schema_mint',
  dataOnly: true,
  immutableAcrossStates: true,
  noExtraAllowRequest: true,
  noExtraServiceCall: true,
  noNewManifestVersion: true,
  noNewCapability: true,
  noNewServiceRouteOrDdl: true,
  noNewAgentSse: true,
  noNewOutcomeField: true,
  noNewAssistantMessage: true,
  noNewCheckpointPublication: true,
  clientResolvesFrozenImageIdsViaExistingImagesUrls: true,
  memoryOnlySignedUrls: true,
  persistedSignedUrl: false,
  chooserOrSelectionChoice: false,
  tryOnSelectionCapability: false,
});
