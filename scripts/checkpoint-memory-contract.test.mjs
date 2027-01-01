import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGENT_CHAT_FLOOR,
  AGENT_CHAT_SCHEMA_VERSION,
  AGENT_CHAT_TABLES,
  A2_STOP_SEMANTICS,
  CARD_STATES,
  CHECKPOINT_CAPABILITY_KEYS,
  CHECKPOINT_DATABASE_ROLE_WAIVER,
  CHECKPOINT_MEMORY_PROTOCOL,
  CHECKPOINTER_DECLARATION,
  CHECKPOINTER_DECLARATION_FIELDS,
  CHECKPOINTER_PROTOCOL,
  CHECKPOINTER_READINESS_CHECKS,
  CHECKPOINTER_READINESS_FAILURE_REASONS,
  CHECKPOINTER_READINESS_ROUTES,
  CHECKPOINTER_ROLES,
  CHECKPOINTER_SETUP_ENTRYPOINT,
  CHECKPOINTER_SETUP_LOCK_KEY,
  CLIENT_COMPILED_VERSION,
  D1_DELETION_LIMITS,
  GARMENT_PREVIEW_ITEM_KEYS,
  GARMENT_PREVIEW_MAX_ITEMS,
  GARMENT_PREVIEW_MAX_SERIALIZED_UTF8_BYTES,
  GARMENT_PREVIEW_NAME_MAX_CODE_POINTS,
  GARMENT_PREVIEW_RULES,
  LEGACY_MACHINE_FORMATTED_TEXT_DISCLOSURE,
  MANIFEST_FORBIDDEN_KEYS,
  REPLY_ATTEMPT_FORBIDDEN_COLUMNS,
  REPLY_ATTEMPT_REQUIRED_COLUMNS,
  REPLY_ATTEMPT_STATUSES,
  SAVER_MIGRATION_ROWS,
  SAVER_PACKAGE,
  SAVER_PACKAGE_VERSION,
  SAVER_SCHEMA,
  SAVER_TABLES,
  SERVICE_GLOBAL_FLOOR,
  SERVICE_JOURNAL_VERSION,
  SERVICE_LAST_MIGRATION,
  SERVICE_SCHEMA_VERSION,
  STRUCTURED_PROPOSAL_RULES,
  STRUCTURED_PROPOSAL_TOOL_NAMES,
  TASK_ACTIVITY_ACCEPTED_STATES,
  TASK_ACTIVITY_ARTIFACT_KEY,
  TASK_ACTIVITY_LIVE_STATES,
  TASK_ACTIVITY_MAX_ENVELOPE_BYTES,
  TASK_ACTIVITY_MAX_PER_REPLY,
  TASK_ACTIVITY_MAX_PER_TASK,
  TASK_ACTIVITY_RULES,
  TASK_ACTIVITY_SSE_EVENT,
  TASK_ACTIVITY_TOOL_NAMES,
  TASK_ACTIVITY_VERSION,
  V7_IMPORT_LIMITS,
  VTO_OUTCOME_PHASES,
  VTO_OUTCOME_POLL_INTERVAL_MS,
  VTO_OUTCOME_PROJECTION_RULES,
  VTO_OUTCOME_RETRYABLE_PHASES,
  VTO_OUTCOME_STATUSES,
  VTO_OUTCOME_TERMINAL_PHASES,
  VTO_OUTCOME_TERMINAL_STATUSES,
  assertSingleActiveReply,
  classifyVtoOutcomeStatus,
  isTerminalVtoOutcomeStatus,
  shouldPollVtoOutcome,
  validatePublicActionEffectId,
  vtoOutcomePhaseForStatus,
  classifyAllowReplay,
  classifyCardTransition,
  classifyGenerationDelete,
  classifyReplyKeyReuse,
  clientMeetsAgentChatFloor,
  isActiveReplyStatus,
  isFlatNotFound,
  isOrdinaryServiceIdempotencyKey,
  isReservedProposalToolName,
  isRetiredServiceActionPath,
  isTerminalReplyStatus,
  migratedV7ReplyStatus,
  validateAgentChatSchema,
  validateAgentCheckpointHealth,
  validateCheckpointCapabilities,
  validateCheckpointTupleDeclaration,
  validateCheckpointerDeclaration,
  validateCheckpointerRoleWaiver,
  validateDeliveredServiceSchema,
  validateMigratedMemoryMessages,
  validateNoSaverTablesInAgentSchema,
  validateReplyAttemptColumns,
  validateSaverPackagePin,
  validateSaverReadiness,
} from './checkpoint-memory-contract.mjs';

// Offline contract tests. These pin the current qualification tuple (Client compiled 29,
// Agent chat floor 28, Service global compiled floor 27, delivered Service schema 35 /
// journal 42 ending at 0041_e2e_cleanup_protocol_removal) and the pure decision rules the
// deployed candidate scenarios will assert. They read no deployed system and stand in for
// no deployed result.

const CAPABILITIES = {
  chat_protocol: 'durable-checkpoint-v1',
  min_client_version: 28,
  durable_checkpoint: { version: 1, min_client_version: 28 },
  checkpoint_memory: { version: 1, min_client_version: 28 },
  structured_proposals: { version: 1, min_client_version: 28 },
  task_activity: { version: 1, min_client_version: 28 },
  conversations: { version: 1, enabled: true },
  image_input: { available: true },
};

test('current qualification tuple is Client 29 / Agent chat floor 28 / Service global floor 27', () => {
  assert.equal(CLIENT_COMPILED_VERSION, 29);
  assert.equal(AGENT_CHAT_FLOOR, 28);
  assert.equal(SERVICE_GLOBAL_FLOOR, 27);
  assert.equal(CHECKPOINT_MEMORY_PROTOCOL, 'durable-checkpoint-v1');
  assert.equal(AGENT_CHAT_SCHEMA_VERSION, 8);
  assert.equal(SERVICE_SCHEMA_VERSION, 35);
  assert.equal(SERVICE_JOURNAL_VERSION, 42);
  assert.equal(SERVICE_LAST_MIGRATION, '0041_e2e_cleanup_protocol_removal');
  assert.deepEqual(AGENT_CHAT_TABLES, ['chat.conversations', 'chat.reply_attempts']);
});

test('#559 capability JSON is exactly the settled durable-checkpoint-v1 tuple', () => {
  const parsed = validateCheckpointCapabilities(CAPABILITIES, 'fixture');
  assert.equal(parsed.chatProtocol, 'durable-checkpoint-v1');
  assert.equal(parsed.minClientVersion, 28);
  assert.deepEqual(parsed.durableCheckpoint, { version: 1, minClientVersion: 28 });
  assert.deepEqual(parsed.checkpointMemory, { version: 1, minClientVersion: 28 });
  assert.deepEqual(parsed.structuredProposals, { version: 1, minClientVersion: 28 });
  assert.deepEqual(parsed.taskActivity, { version: 1, minClientVersion: 28 });
  assert.deepEqual([...CHECKPOINT_CAPABILITY_KEYS].sort(), Object.keys(CAPABILITIES).sort());
});

test('#559 capability JSON rejects the retired Option S members and any changed gate', () => {
  assert.throws(
    () => validateCheckpointCapabilities({ ...CAPABILITIES, durable_messages: { version: 1, min_client_version: 26 } }, 'fixture'),
    /not exactly/,
  );
  assert.throws(
    () => validateCheckpointCapabilities({ ...CAPABILITIES, native_thread_tree: { version: 1 } }, 'fixture'),
    /not exactly/,
  );
  const missingDurable = { ...CAPABILITIES };
  delete missingDurable.durable_checkpoint;
  assert.throws(() => validateCheckpointCapabilities(missingDurable, 'fixture'), /not exactly/);
  const missingMemory = { ...CAPABILITIES };
  delete missingMemory.checkpoint_memory;
  assert.throws(() => validateCheckpointCapabilities(missingMemory, 'fixture'), /not exactly/);
  for (const member of ['structured_proposals', 'task_activity']) {
    const missing = { ...CAPABILITIES };
    delete missing[member];
    assert.throws(() => validateCheckpointCapabilities(missing, 'fixture'), /not exactly/, member);
    assert.throws(
      () => validateCheckpointCapabilities({ ...CAPABILITIES, [member]: { version: 1, min_client_version: 27 } }, 'fixture'),
      new RegExp(`${member}\\.min_client_version`),
      `${member} floor`,
    );
    assert.throws(
      () => validateCheckpointCapabilities({ ...CAPABILITIES, [member]: { version: 2, min_client_version: 28 } }, 'fixture'),
      new RegExp(`${member}\\.version`),
      `${member} version`,
    );
  }
  assert.throws(
    () => validateCheckpointCapabilities({ ...CAPABILITIES, chat_protocol: 'durable-messages-v1' }, 'fixture'),
    /chat_protocol/,
  );
  assert.throws(
    () => validateCheckpointCapabilities({ ...CAPABILITIES, min_client_version: 27 }, 'fixture'),
    /min_client_version/,
  );
  assert.throws(
    () => validateCheckpointCapabilities({
      ...CAPABILITIES,
      checkpoint_memory: { version: 1, min_client_version: 27 },
    }, 'fixture'),
    /checkpoint_memory\.min_client_version/,
  );
  assert.throws(
    () => validateCheckpointCapabilities({
      ...CAPABILITIES,
      durable_checkpoint: { version: 2, min_client_version: 28 },
    }, 'fixture'),
    /durable_checkpoint\.version/,
  );
  // #529 was cancelled: the former try_on_selection capability is no longer part
  // of the Agent contract and is rejected as an unknown extra key, never required.
  assert.equal(CHECKPOINT_CAPABILITY_KEYS.includes('try_on_selection'), false);
  assert.throws(
    () => validateCheckpointCapabilities({ ...CAPABILITIES, try_on_selection: { version: 1, min_client_version: 28 } }, 'fixture'),
    /not exactly/,
  );
});

test('#559 image_input is exactly its availability gate and rejects an extra nested member', () => {
  assert.throws(
    () => validateCheckpointCapabilities({
      ...CAPABILITIES,
      image_input: { available: true, future_limit: 4 },
    }, 'fixture'),
    /image_input carries the keys \[available, future_limit\], not exactly \[available\]/,
  );
});

test('#559 /chat/health keeps the Service floor 27 while /chat/capabilities gates the chat floor 28', () => {
  // The existing health contract field is the sealed Service contract client_version
  // (Service global compiled floor 27); it is NOT the Agent chat floor.
  const healthBody = { minimum_client_version: 27, chat_protocol: 'durable-checkpoint-v1', schema_version: 8 };
  const health = validateAgentCheckpointHealth(healthBody, 'fixture');
  assert.deepEqual(health, { minimumClientVersion: 27, chatProtocol: 'durable-checkpoint-v1', schemaVersion: 8 });
  assert.equal(health.minimumClientVersion, SERVICE_GLOBAL_FLOOR);
  assert.throws(
    () => validateAgentCheckpointHealth({ ...healthBody, minimum_client_version: 28 }, 'fixture'),
    /Service global compiled floor 27.*chat floor 28 is advertised by \/chat\/capabilities/,
  );
  assert.throws(
    () => validateAgentCheckpointHealth({ ...healthBody, minimum_client_version: 26 }, 'fixture'),
    /minimum_client_version/,
  );
  assert.throws(
    () => validateAgentCheckpointHealth({ ...healthBody, chat_protocol: 'durable-messages-v1' }, 'fixture'),
    /chat_protocol/,
  );
  assert.throws(
    () => validateAgentCheckpointHealth({ ...healthBody, schema_version: 7 }, 'fixture'),
    /schema_version/,
  );

  // Pairing: health floor 27 + capabilities chat floor 28 is accepted; the chat
  // floor is read from the capabilities gate, never from /chat/health.
  assert.deepEqual(validateCheckpointTupleDeclaration(healthBody, CAPABILITIES, 'fixture'), {
    serviceFloor: 27,
    chatFloor: 28,
    chatProtocol: 'durable-checkpoint-v1',
    schemaVersion: 8,
  });
  assert.throws(
    () => validateCheckpointTupleDeclaration(healthBody, { ...CAPABILITIES, min_client_version: 27 }, 'fixture'),
    /min_client_version/,
  );
  const missingCheckpointMemory = { ...CAPABILITIES };
  delete missingCheckpointMemory.checkpoint_memory;
  assert.throws(
    () => validateCheckpointTupleDeclaration(healthBody, missingCheckpointMemory, 'fixture'),
    /not exactly/,
  );
  assert.throws(
    () => validateCheckpointTupleDeclaration(healthBody, {
      ...CAPABILITIES, checkpoint_memory: { version: 1, min_client_version: 27 },
    }, 'fixture'),
    /checkpoint_memory\.min_client_version/,
  );
  assert.throws(
    () => validateCheckpointTupleDeclaration(healthBody, { ...CAPABILITIES, chat_protocol: 'durable-messages-v1' }, 'fixture'),
    /chat_protocol/,
  );
  assert.throws(
    () => validateCheckpointTupleDeclaration({ ...healthBody, schema_version: 7 }, CAPABILITIES, 'fixture'),
    /schema_version/,
  );
  assert.throws(
    () => validateCheckpointTupleDeclaration({ ...healthBody, minimum_client_version: 28 }, CAPABILITIES, 'fixture'),
    /Service global compiled floor 27/,
  );
  assert.equal(clientMeetsAgentChatFloor(28), true);
  assert.equal(clientMeetsAgentChatFloor(27), false);
  assert.equal(clientMeetsAgentChatFloor(26), false);
  assert.equal(clientMeetsAgentChatFloor(Number.NaN), false);
});

test('#559 official saver readiness accepts exactly schema agent_checkpoints, four tables and rows 0..5', () => {
  const readiness = {
    schema: 'agent_checkpoints',
    tables: ['checkpoint_writes', 'checkpoint_blobs', 'checkpoint_migrations', 'checkpoints'],
    migrationRows: [0, 1, 2, 3, 4, 5],
  };
  assert.deepEqual(validateSaverReadiness(readiness, 'fixture'), {
    schema: 'agent_checkpoints',
    tables: ['checkpoint_blobs', 'checkpoint_migrations', 'checkpoint_writes', 'checkpoints'],
    migrationRows: [0, 1, 2, 3, 4, 5],
  });
  assert.equal(SAVER_SCHEMA, 'agent_checkpoints');
  assert.deepEqual(SAVER_TABLES, ['checkpoint_migrations', 'checkpoints', 'checkpoint_blobs', 'checkpoint_writes']);
  assert.deepEqual(SAVER_MIGRATION_ROWS, [0, 1, 2, 3, 4, 5]);
});

test('#559 saver readiness fails closed on missing, extra, gapped, duplicated or divergent state', () => {
  assert.throws(() => validateSaverReadiness({
    schema: 'agent_checkpoints', tables: ['checkpoint_migrations', 'checkpoints', 'checkpoint_writes'], migrationRows: [0, 1, 2, 3, 4, 5],
  }, 'fixture'), /missing \[checkpoint_blobs\]/);
  assert.throws(() => validateSaverReadiness({
    schema: 'agent_checkpoints', tables: [...SAVER_TABLES, 'extra_table'], migrationRows: [0, 1, 2, 3, 4, 5],
  }, 'fixture'), /extra \[extra_table\]/);
  assert.throws(() => validateSaverReadiness({
    schema: 'agent_checkpoints', tables: SAVER_TABLES, migrationRows: [0, 1, 2, 4, 5],
  }, 'fixture'), /missing \[3\]/);
  assert.throws(() => validateSaverReadiness({
    schema: 'agent_checkpoints', tables: SAVER_TABLES, migrationRows: [0, 1, 2, 3, 4, 5, 6],
  }, 'fixture'), /extra \[6\]/);
  assert.throws(() => validateSaverReadiness({
    schema: 'agent_checkpoints', tables: SAVER_TABLES, migrationRows: [0, 1, 2, 3, 4, 5, 5],
  }, 'fixture'), /repeats|extra/);
  assert.throws(() => validateSaverReadiness({
    schema: 'public', tables: SAVER_TABLES, migrationRows: [0, 1, 2, 3, 4, 5],
  }, 'fixture'), /schema/);
});

test('#559 checkpointer declaration is the exact Agent/Infra shape, setup lock and readiness vocabulary', () => {
  const declaration = CHECKPOINTER_DECLARATION;
  assert.equal(validateCheckpointerDeclaration(declaration, 'fixture'), declaration);
  assert.deepEqual(Object.keys(declaration).sort(), [...CHECKPOINTER_DECLARATION_FIELDS].sort());
  assert.equal(CHECKPOINTER_PROTOCOL, 'durable-checkpoint-v1');
  assert.equal(declaration.package, '@langchain/langgraph-checkpoint-postgres');
  assert.equal(declaration.version, '1.2.0');
  assert.equal(declaration.schema, 'agent_checkpoints');
  assert.deepEqual([...declaration.tables].sort(),
    ['checkpoint_blobs', 'checkpoint_migrations', 'checkpoint_writes', 'checkpoints']);
  assert.deepEqual(declaration.migration_rows, [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(CHECKPOINTER_SETUP_ENTRYPOINT, ['node', 'dist/agent-migrate.js']);
  assert.deepEqual(declaration.setup_lock, { kind: 'pg_advisory_lock', key: 559005590001 });
  assert.equal(CHECKPOINTER_SETUP_LOCK_KEY, 559005590001);
  assert.deepEqual(CHECKPOINTER_READINESS_ROUTES, ['/readyz', '/chat/readyz']);
  assert.deepEqual(CHECKPOINTER_READINESS_CHECKS, ['drizzle-journal', 'checkpoint-migrations', 'checkpoint-tables']);
  assert.deepEqual([...CHECKPOINTER_READINESS_FAILURE_REASONS].sort(),
    ['checkpoint-schema-incomplete', 'checkpoint-schema-missing']);
  assert.equal(declaration.readiness.fail_closed, true);

  assert.throws(() => validateCheckpointerDeclaration({ ...declaration, protocol: 'durable-messages-v1' }, 'fixture'), /protocol/);
  assert.throws(() => validateCheckpointerDeclaration({ ...declaration, version: '1.1.4' }, 'fixture'), /1\.2\.0/);
  assert.throws(() => validateCheckpointerDeclaration({ ...declaration, schema: 'chat' }, 'fixture'), /schema/);
  assert.throws(() => validateCheckpointerDeclaration({ ...declaration, tables: [...SAVER_TABLES, 'extra'] }, 'fixture'), /tables/);
  assert.throws(() => validateCheckpointerDeclaration({ ...declaration, migration_rows: [0, 1, 2, 3, 4] }, 'fixture'), /migration_rows/);
  assert.throws(() => validateCheckpointerDeclaration({ ...declaration, setup_entrypoint: ['node', 'dist/agent.js'] }, 'fixture'), /setup_entrypoint/);
  assert.throws(() => validateCheckpointerDeclaration({ ...declaration, setup_lock: { ...declaration.setup_lock, kind: 'none' } }, 'fixture'), /setup_lock\.kind/);
  assert.throws(() => validateCheckpointerDeclaration({ ...declaration, setup_lock: { ...declaration.setup_lock, key: 1 } }, 'fixture'), /setup_lock\.key/);
  assert.throws(() => validateCheckpointerDeclaration({ ...declaration, readiness: { ...declaration.readiness, fail_closed: false } }, 'fixture'), /fail_closed/);
  assert.throws(() => validateCheckpointerDeclaration({ ...declaration, readiness: { ...declaration.readiness, routes: ['/readyz'] } }, 'fixture'), /readiness\.routes/);
  assert.throws(() => validateCheckpointerDeclaration({ ...declaration, readiness: { ...declaration.readiness, checks: ['drizzle-journal'] } }, 'fixture'), /readiness\.checks/);
  assert.throws(() => validateCheckpointerDeclaration({ ...declaration, extra: true }, 'fixture'), /not exactly/);
});

test('#559 Option A Beta waiver: one shared anywear_agent login, runtime not DML-only at the grant layer', () => {
  assert.equal(CHECKPOINTER_ROLES.runtime.login, 'anywear_agent');
  assert.equal(CHECKPOINTER_ROLES.migrate.login, 'anywear_agent');
  assert.deepEqual(
    { ddl: CHECKPOINTER_ROLES.runtime.ddl, calls_setup: CHECKPOINTER_ROLES.runtime.calls_setup },
    { ddl: false, calls_setup: false },
  );
  assert.deepEqual(
    { ddl: CHECKPOINTER_ROLES.migrate.ddl, calls_setup: CHECKPOINTER_ROLES.migrate.calls_setup },
    { ddl: true, calls_setup: true },
  );
  assert.equal(CHECKPOINTER_ROLES.runtime.schema_privileges, 'single_database_owner_login_runtime_code_dml_only');
  assert.equal(CHECKPOINTER_ROLES.migrate.schema_privileges, 'single_database_owner_login');
  assert.match(CHECKPOINTER_ROLES.runtime.note, /single database-owner login shared with migrate/);
  assert.match(CHECKPOINTER_ROLES.runtime.note, /perform only read-only\/DML SQL and never call setup\(\)\/DDL/);
  assert.equal(CHECKPOINT_DATABASE_ROLE_WAIVER.approved, true);
  assert.equal(CHECKPOINT_DATABASE_ROLE_WAIVER.waived_verification_item, 'runtime role DML-only tests');
  assert.match(CHECKPOINT_DATABASE_ROLE_WAIVER.limitation, /Runtime is NOT DML-only at the PostgreSQL grant layer/);

  const waiver = validateCheckpointerRoleWaiver(CHECKPOINTER_DECLARATION, 'fixture');
  assert.equal(waiver.shared_login, true);
  assert.equal(waiver.runtime_login, 'anywear_agent');
  assert.equal(waiver.migrate_login, 'anywear_agent');
  assert.deepEqual(waiver.runtime, { ddl: false, calls_setup: false });
  assert.deepEqual(waiver.migrate, { ddl: true, calls_setup: true });

  const withRuntime = (changes) => ({
    ...CHECKPOINTER_DECLARATION,
    roles: {
      ...CHECKPOINTER_DECLARATION.roles,
      runtime: { ...CHECKPOINTER_DECLARATION.roles.runtime, ...changes },
    },
  });
  const withMigrate = (changes) => ({
    ...CHECKPOINTER_DECLARATION,
    roles: {
      ...CHECKPOINTER_DECLARATION.roles,
      migrate: { ...CHECKPOINTER_DECLARATION.roles.migrate, ...changes },
    },
  });
  // Any invented runtime login or "runtime DML-only" grant claim refuses by name.
  assert.throws(() => validateCheckpointerDeclaration(withRuntime({ login: 'anywear_agent_runtime_dml' }), 'fixture'), /roles\.runtime\.login/);
  assert.throws(() => validateCheckpointerDeclaration(withRuntime({ schema_privileges: 'runtime_dml_only' }), 'fixture'), /roles\.runtime\.schema_privileges/);
  assert.throws(() => validateCheckpointerDeclaration(withRuntime({ schema_privileges: 'single_database_owner_login' }), 'fixture'), /roles\.runtime\.schema_privileges/);
  assert.throws(() => validateCheckpointerDeclaration(withRuntime({ ddl: true }), 'fixture'), /roles\.runtime\.ddl/);
  assert.throws(() => validateCheckpointerDeclaration(withRuntime({ calls_setup: true }), 'fixture'), /roles\.runtime\.calls_setup/);
  assert.throws(() => validateCheckpointerDeclaration(withMigrate({ login: 'anywear_agent_migrate' }), 'fixture'), /roles\.migrate\.login/);
  assert.throws(() => validateCheckpointerDeclaration(withMigrate({ ddl: false }), 'fixture'), /roles\.migrate\.ddl/);
  assert.throws(() => validateCheckpointerDeclaration(withMigrate({ calls_setup: false }), 'fixture'), /roles\.migrate\.calls_setup/);
  assert.throws(() => validateCheckpointerDeclaration(withMigrate({ schema_privileges: 'runtime_dml_only' }), 'fixture'), /roles\.migrate\.schema_privileges/);
  assert.throws(
    () => validateCheckpointerDeclaration(withRuntime({ note: 'runtime role DML-only' }), 'fixture'),
    /roles\.runtime\.note/,
  );
  // The saver package pin validator stays exact.
  assert.deepEqual(validateSaverPackagePin({ packageName: SAVER_PACKAGE, version: '1.2.0' }, 'fixture'), {
    packageName: '@langchain/langgraph-checkpoint-postgres', version: '1.2.0',
  });
  assert.throws(() => validateSaverPackagePin({ packageName: SAVER_PACKAGE, version: '1.1.4' }, 'fixture'), /1\.2\.0/);
  assert.equal(SAVER_PACKAGE_VERSION, '1.2.0');
});

const DELIVERED_SERVICE_SCHEMA = {
  schemaVersion: 35,
  journalVersion: 42,
  lastMigration: '0041_e2e_cleanup_protocol_removal',
  tables: ['wardrobe_items', 'outfit_generations', 'users'],
  actionLinkColumns: [],
  migrations: [
    '0040_weather_snapshot_cache_leases',
    '0041_e2e_cleanup_protocol_removal',
  ],
};

const deliveredSchemaWith = (changes) => ({ ...DELIVERED_SERVICE_SCHEMA, ...changes });
const DELIVERED_SCHEMA_RESULT = {
  schemaVersion: 35,
  journalVersion: 42,
  lastMigration: '0041_e2e_cleanup_protocol_removal',
};

test('delivered Service schema 35 / journal 42 ending at 0041_e2e_cleanup_protocol_removal is accepted', () => {
  assert.deepEqual(validateDeliveredServiceSchema(DELIVERED_SERVICE_SCHEMA, 'fixture'), DELIVERED_SCHEMA_RESULT);
  // actionLinkColumns: [] is the delivered empty action-link set.
  assert.equal(DELIVERED_SERVICE_SCHEMA.actionLinkColumns.length, 0);
  // The supplied migration list need not contain all 42 entries; journal 42 is the count pin.
  assert.deepEqual(
    validateDeliveredServiceSchema(deliveredSchemaWith({ migrations: ['0041_e2e_cleanup_protocol_removal'] }), 'fixture'),
    DELIVERED_SCHEMA_RESULT,
  );
  // Unsorted input keeps its original order: the delivered tag is the ordered tail even
  // though 0042_synthetic_later sorts after it. A sorted-copy tail check would refuse.
  assert.deepEqual(
    validateDeliveredServiceSchema(deliveredSchemaWith({
      migrations: ['0042_synthetic_later', '0039_previous', '0041_e2e_cleanup_protocol_removal'],
    }), 'fixture'),
    DELIVERED_SCHEMA_RESULT,
  );
});

test('delivered Service schema refuses 34 / 41 and every other wrong schema or journal value', () => {
  for (const [schemaVersion, journalVersion] of [
    [34, 41], [34, 42], [35, 41], [36, 42], [35, 43], [0, 42], ['35', 42], [35, null],
  ]) {
    assert.throws(
      () => validateDeliveredServiceSchema(deliveredSchemaWith({ schemaVersion, journalVersion }), 'fixture'),
      /schema\/journal/,
      `${schemaVersion}/${journalVersion}`,
    );
  }
  assert.throws(
    () => validateDeliveredServiceSchema(deliveredSchemaWith({ schemaVersion: 34, journalVersion: 41 }), 'fixture'),
    /schema\/journal is 34\/41, expected 35\/42/,
  );
});

test('delivered Service schema refuses a wrong last migration, the action surface and the forbidden tag', () => {
  for (const lastMigration of ['0040_weather_snapshot_cache_leases', '0041_service_actions', '0041_other']) {
    assert.throws(
      () => validateDeliveredServiceSchema(deliveredSchemaWith({ lastMigration }), 'fixture'),
      /lastMigration/,
      lastMigration,
    );
  }
  assert.throws(
    () => validateDeliveredServiceSchema(
      deliveredSchemaWith({ tables: ['wardrobe_items', 'outfit_generations', 'service_actions'] }),
      'fixture',
    ),
    /service_actions table is present/,
  );
  assert.throws(
    () => validateDeliveredServiceSchema(
      deliveredSchemaWith({ actionLinkColumns: ['outfit_generations.service_action_id'] }),
      'fixture',
    ),
    /service_action_id columns are present/,
  );
  // The rejected #554 tag is refused anywhere in the migration array, even when the
  // delivered tag is the tail and lastMigration names it.
  assert.throws(
    () => validateDeliveredServiceSchema(
      deliveredSchemaWith({
        migrations: ['0041_service_actions', '0039_previous', '0041_e2e_cleanup_protocol_removal'],
      }),
      'fixture',
    ),
    /0041_service_actions.*rejected #554 action migration/,
  );
  // The delivered tag must be the original ordered tail, not merely present: the first
  // fixture has the delivered tag earlier and a later-sorting tag last, and the second
  // sorts the delivered tag to the tail, so a sorted-copy check would wrongly accept it.
  for (const migrations of [
    ['0041_e2e_cleanup_protocol_removal', '0042_synthetic_later'],
    ['0041_e2e_cleanup_protocol_removal', '0039_previous'],
    ['0040_weather_snapshot_cache_leases'],
  ]) {
    assert.throws(
      () => validateDeliveredServiceSchema(deliveredSchemaWith({ migrations }), 'fixture'),
      /ordered migrations tail/,
      JSON.stringify(migrations),
    );
  }
});

test('delivered Service schema requires unique non-empty tables, actionLinkColumns and migrations arrays', () => {
  for (const field of ['tables', 'actionLinkColumns', 'migrations']) {
    const missing = { ...DELIVERED_SERVICE_SCHEMA };
    delete missing[field];
    assert.throws(
      () => validateDeliveredServiceSchema(missing, 'fixture'),
      /is not an array of non-empty strings/,
      `missing ${field}`,
    );
    for (const malformed of ['wardrobe_items', 42, null, [42], [''], ['wardrobe_items', null]]) {
      assert.throws(
        () => validateDeliveredServiceSchema(deliveredSchemaWith({ [field]: malformed }), 'fixture'),
        /is not an array of non-empty strings/,
        `${field}=${JSON.stringify(malformed)}`,
      );
    }
  }
  assert.throws(
    () => validateDeliveredServiceSchema(
      deliveredSchemaWith({ actionLinkColumns: ['users.service_action_id'] }),
      'fixture',
    ),
    /service_action_id columns are present/,
  );
  // Duplicates are refused in original order, without sorting the array first.
  assert.throws(
    () => validateDeliveredServiceSchema(
      deliveredSchemaWith({ tables: ['wardrobe_items', 'outfit_generations', 'wardrobe_items'] }),
      'fixture',
    ),
    /tables repeats "wardrobe_items"/,
  );
  assert.throws(
    () => validateDeliveredServiceSchema(
      deliveredSchemaWith({ actionLinkColumns: ['users.service_action_id', 'users.service_action_id'] }),
      'fixture',
    ),
    /actionLinkColumns repeats/,
  );
  assert.throws(
    () => validateDeliveredServiceSchema(
      deliveredSchemaWith({
        migrations: ['0041_e2e_cleanup_protocol_removal', '0039_previous', '0039_previous'],
      }),
      'fixture',
    ),
    /migrations repeats/,
  );
  // actionLinkColumns: [] passes while empty migrations fails.
  assert.deepEqual(
    validateDeliveredServiceSchema(deliveredSchemaWith({ actionLinkColumns: [] }), 'fixture'),
    DELIVERED_SCHEMA_RESULT,
  );
  assert.throws(
    () => validateDeliveredServiceSchema(deliveredSchemaWith({ migrations: [] }), 'fixture'),
    /migrations is empty/,
  );
});

test('#559 Agent schema v8 has exactly two chat tables and no retired transcript or saver DDL', () => {
  assert.deepEqual(validateAgentChatSchema({
    schemaVersion: 8, chatTables: ['chat.conversations', 'chat.reply_attempts'],
  }, 'fixture'), { schemaVersion: 8, chatTables: ['chat.conversations', 'chat.reply_attempts'] });
  assert.throws(() => validateAgentChatSchema({ schemaVersion: 7, chatTables: AGENT_CHAT_TABLES }, 'fixture'), /schemaVersion/);
  assert.throws(() => validateAgentChatSchema({
    schemaVersion: 8, chatTables: ['chat.conversations', 'chat.messages', 'chat.reply_attempts'],
  }, 'fixture'), /retired chat\.messages/);
  assert.throws(() => validateAgentChatSchema({
    schemaVersion: 8, chatTables: ['chat.conversations', 'chat.reply_attempts', 'thread_nodes'],
  }, 'fixture'), /retired thread_nodes/);
  assert.throws(() => validateAgentChatSchema({ schemaVersion: 8, chatTables: ['chat.conversations'] }, 'fixture'), /expected exactly/);
  assert.deepEqual(validateNoSaverTablesInAgentSchema(['chat.conversations', 'chat.reply_attempts'], 'fixture'),
    ['chat.conversations', 'chat.reply_attempts']);
  assert.throws(() => validateNoSaverTablesInAgentSchema(['chat.conversations', 'agent_checkpoints.checkpoints'], 'fixture'), /saver table/);
  assert.throws(() => validateNoSaverTablesInAgentSchema(['chat.conversations', 'checkpoint_migrations'], 'fixture'), /saver table/);
});

test('#559 slim R-b keeps one active reply and refuses transcript, lease or budget columns', () => {
  assert.deepEqual([...REPLY_ATTEMPT_STATUSES].sort(),
    ['cancelled', 'complete', 'expired', 'failed', 'pending', 'running']);
  assert.equal(isActiveReplyStatus('pending'), true);
  assert.equal(isActiveReplyStatus('running'), true);
  assert.equal(isActiveReplyStatus('complete'), false);
  assert.equal(isTerminalReplyStatus('cancelled'), true);
  assert.equal(isTerminalReplyStatus('pending'), false);
  assert.equal(assertSingleActiveReply(['complete', 'pending', 'failed', 'cancelled'], 'fixture'), 1);
  assert.equal(assertSingleActiveReply(['complete', 'failed'], 'fixture'), 0);
  assert.throws(() => assertSingleActiveReply(['pending', 'running'], 'fixture'), /2 active replies/);
  assert.throws(() => assertSingleActiveReply(['unknown'], 'fixture'), /six reply-attempt statuses/);
  const validColumns = [
    'assistant_message_id', 'owner_id', 'conversation_id', 'request_key', 'request_fingerprint',
    'status', 'execution_token', 'deadline_at', 'created_at', 'terminal_at',
  ];
  assert.deepEqual(validateReplyAttemptColumns(validColumns, 'fixture'), [...validColumns].sort());
  assert.throws(() => validateReplyAttemptColumns(validColumns.filter((column) => column !== 'deadline_at'), 'fixture'), /deadline_at/);
  for (const forbidden of [...REPLY_ATTEMPT_FORBIDDEN_COLUMNS].filter((column) => column !== 'message_text')) {
    assert.throws(() => validateReplyAttemptColumns([...validColumns, forbidden], 'fixture'), /slim R-b table/, forbidden);
  }
  assert.ok(REPLY_ATTEMPT_REQUIRED_COLUMNS.includes('request_key'));
});

test('#559 owner-wide reply key replay is same-conversation+same-fingerprint only; every other reuse is 409', () => {
  const request = { conversationId: 'conversation-a', fingerprint: 'fingerprint-1' };
  assert.deepEqual(classifyReplyKeyReuse(null, request), { outcome: 'admit' });
  assert.deepEqual(classifyReplyKeyReuse({ conversationId: 'conversation-a', fingerprint: 'fingerprint-1' }, request), { outcome: 'replay' });
  assert.deepEqual(classifyReplyKeyReuse({ conversationId: 'conversation-a', fingerprint: 'fingerprint-2' }, request), {
    outcome: 'conflict', status: 409, reason: 'fingerprint_mismatch',
  });
  assert.deepEqual(classifyReplyKeyReuse({ conversationId: 'conversation-b', fingerprint: 'fingerprint-1' }, request), {
    outcome: 'conflict', status: 409, reason: 'key_used_in_another_conversation',
  });
  assert.deepEqual(classifyReplyKeyReuse({ conversationId: 'conversation-b', fingerprint: 'fingerprint-2' }, request), {
    outcome: 'conflict', status: 409, reason: 'key_used_in_another_conversation',
  });
  assert.throws(() => classifyReplyKeyReuse(null, { conversationId: 'conversation-a', fingerprint: '' }), /fingerprint/);
});

test('#559 card lifecycle is immutable, terminal states never reopen and incompatible transitions conflict', () => {
  assert.deepEqual([...CARD_STATES], ['open', 'declined', 'allow_intent', 'unknown', 'submitted']);
  assert.equal(classifyCardTransition('open', 'declined').allowed, true);
  assert.equal(classifyCardTransition('open', 'allow_intent').allowed, true);
  assert.equal(classifyCardTransition('allow_intent', 'unknown').allowed, true);
  assert.equal(classifyCardTransition('allow_intent', 'submitted').allowed, false);
  assert.equal(classifyCardTransition('allow_intent', 'submitted', { verifiedOwnerBoundAcceptance: true }).allowed, true);
  assert.equal(classifyCardTransition('unknown', 'submitted', { verifiedOwnerBoundAcceptance: true }).allowed, true);
  assert.equal(classifyCardTransition('declined', 'allow_intent').allowed, false);
  assert.equal(classifyCardTransition('submitted', 'open').allowed, false);
  assert.equal(classifyCardTransition('allow_intent', 'declined').allowed, false);
  assert.equal(classifyCardTransition('allow_intent', 'open', { definitePreCommitRefusalZeroEffect: true }).allowed, false);
  assert.equal(classifyCardTransition('allow_intent', 'open', {
    definitePreCommitRefusalZeroEffect: true, noDeliveryOutstanding: true,
  }).allowed, true);
  assert.equal(classifyCardTransition('unknown', 'open', {
    definitePreCommitRefusalZeroEffect: true, noDeliveryOutstanding: true,
  }).allowed, true);
  assert.equal(classifyCardTransition('open', 'open').allowed, true);
  assert.equal(classifyCardTransition('open', 'cancelled').allowed, false);
  assert.equal(classifyCardTransition('open', 'closed').allowed, false);
  assert.ok(!CARD_STATES.includes('expired'));
  assert.ok(!CARD_STATES.includes('cancelled'));
});

test('#559 Allow replay uses only the ordinary seven-day Service window; afterwards it may charge again', () => {
  const day = 24 * 60 * 60 * 1000;
  assert.equal(classifyAllowReplay({ receiptPresent: true, ageMs: 0 }), 'service_replay_or_conflict_within_window');
  assert.equal(classifyAllowReplay({ receiptPresent: true, ageMs: 7 * day - 1 }), 'service_replay_or_conflict_within_window');
  assert.equal(classifyAllowReplay({ receiptPresent: true, ageMs: 7 * day }), 'may_charge_again');
  assert.equal(classifyAllowReplay({ receiptPresent: false, ageMs: 0 }), 'may_charge_again');
  assert.throws(() => classifyAllowReplay({ receiptPresent: true, ageMs: -1 }), /ageMs/);
  assert.equal(isOrdinaryServiceIdempotencyKey('9f6c4b3e-ordinary-service-key'), true);
  assert.equal(isOrdinaryServiceIdempotencyKey('chat-action:v1:abc'), false);
  assert.equal(isOrdinaryServiceIdempotencyKey(''), false);
  assert.equal(isOrdinaryServiceIdempotencyKey('x'.repeat(129)), false);
  assert.equal(isOrdinaryServiceIdempotencyKey(undefined), false);
});

test('#559 DELETE /vto/generations stays terminal-only and the old Service action surface is removed', () => {
  assert.equal(classifyGenerationDelete('Pending'), 'refused_in_progress');
  assert.equal(classifyGenerationDelete('Processing'), 'refused_in_progress');
  assert.equal(classifyGenerationDelete('Complete'), 'allowed_terminal_only');
  assert.equal(classifyGenerationDelete('Failed'), 'allowed_terminal_only');
  assert.equal(classifyGenerationDelete(''), 'unknown_status');
  assert.equal(isRetiredServiceActionPath('/chat/actions'), true);
  assert.equal(isRetiredServiceActionPath('/chat/actions/abc/cancel'), true);
  assert.equal(isRetiredServiceActionPath('/chat/threads/abc/actions/abc/allow'), false);
  assert.equal(isRetiredServiceActionPath('/chat/actionsX'), false);
  assert.equal(isRetiredServiceActionPath(undefined), false);
});

test('#559 flat not-found is the single indistinguishable 404 body', () => {
  assert.equal(isFlatNotFound(404, { error: 'not_found' }), true);
  assert.equal(isFlatNotFound(404, { error: 'not_found', detail: 'deleted' }), false);
  assert.equal(isFlatNotFound(200, { error: 'not_found' }), false);
  assert.equal(isFlatNotFound(404, { error: 'other' }), false);
  assert.equal(isFlatNotFound(404, null), false);
});

test('#559 v7 import terminalises active replies, is inert for legacy actions and rebuilds plain-text-only memory', () => {
  assert.equal(migratedV7ReplyStatus('pending'), 'cancelled');
  assert.equal(migratedV7ReplyStatus('running'), 'cancelled');
  assert.equal(migratedV7ReplyStatus('complete'), 'complete');
  assert.equal(migratedV7ReplyStatus('failed'), 'failed');
  assert.throws(() => migratedV7ReplyStatus('unknown'), /not a known reply attempt status/);
  assert.deepEqual(validateMigratedMemoryMessages([
    { role: 'user', text: 'Show me a weekend look.' },
    { role: 'assistant', text: 'Try the saved linen outfit.' },
  ], 'fixture').length, 2);
  assert.throws(() => validateMigratedMemoryMessages([{ role: 'system', text: 'hidden' }], 'fixture'), /visible user\/assistant text/);
  assert.throws(() => validateMigratedMemoryMessages([{ role: 'assistant', parts: [{ type: 'text', text: 'x' }] }], 'fixture'), /plain text/);
  assert.equal(V7_IMPORT_LIMITS.hiddenReasoningRecoverable, false);
  assert.equal(V7_IMPORT_LIMITS.toolStateRecoverable, false);
  assert.equal(V7_IMPORT_LIMITS.compactedContextRecoverable, false);
  assert.equal(V7_IMPORT_LIMITS.activeRepliesResumed, false);
  assert.equal(V7_IMPORT_LIMITS.legacyActionParts, 'inert');
  assert.equal(V7_IMPORT_LIMITS.memoryReconstructedFrom, 'visible_plain_text_only');
});

test('#559 D1 accepts visible-only deletion limits and the manifest stays non-content', () => {
  assert.equal(D1_DELETION_LIMITS.visibleTombstone, 'flat_not_found');
  assert.equal(D1_DELETION_LIMITS.physicalErasurePromise, false);
  assert.equal(D1_DELETION_LIMITS.boundedStoragePromise, false);
  assert.equal(D1_DELETION_LIMITS.perCheckpointGc, false);
  assert.equal(D1_DELETION_LIMITS.serviceEffectsSurvive, true);
  assert.match(D1_DELETION_LIMITS.eraseWholeThread, /deleteThread_best_effort/);
  assert.ok(MANIFEST_FORBIDDEN_KEYS.includes('messages'));
  assert.ok(MANIFEST_FORBIDDEN_KEYS.includes('request_key'));
  assert.ok(MANIFEST_FORBIDDEN_KEYS.includes('execution_token'));
  assert.ok(MANIFEST_FORBIDDEN_KEYS.includes('deadline_at'));
});

const GENERATION_ID = '55555555-5555-4555-8555-555555555555';

test('#559 VTO outcome-projection amendment: public action effect_id is UUID|null only for submitted vto.start', () => {
  const base = {
    type: 'action', action_id: '44444444-4444-4444-8444-444444444444',
    kind: 'vto.start', state: 'submitted', effect_id: GENERATION_ID,
  };
  assert.equal(validatePublicActionEffectId(base, 'fixture'), GENERATION_ID);
  // null is legal for every state/non-submitted vto.start.
  for (const state of ['open', 'declined', 'allow_intent', 'unknown']) {
    assert.equal(validatePublicActionEffectId({ ...base, state, effect_id: null }, 'fixture'), null);
    assert.throws(
      () => validatePublicActionEffectId({ ...base, state }, 'fixture'),
      /only exposed for a submitted vto\.start/,
    );
  }
  assert.equal(validatePublicActionEffectId({ ...base, effect_id: null }, 'fixture'), null);
  // Wardrobe add (the only other action kind) never exposes a non-null effect id,
  // whether its Agent state is submitted or not.
  for (const state of ['open', 'submitted']) {
    assert.throws(
      () => validatePublicActionEffectId({ ...base, kind: 'wardrobe.add_item', state }, 'fixture'),
      /only exposed for a vto\.start action part/,
    );
    assert.equal(validatePublicActionEffectId({ ...base, kind: 'wardrobe.add_item', state, effect_id: null }, 'fixture'), null);
  }
  // Required member, typed UUID.
  const withoutField = { ...base };
  delete withoutField.effect_id;
  assert.throws(() => validatePublicActionEffectId(withoutField, 'fixture'), /no effect_id member/);
  assert.throws(() => validatePublicActionEffectId({ ...base, effect_id: 'generation-1' }, 'fixture'), /neither null nor a UUID/);
  assert.throws(() => validatePublicActionEffectId({ ...base, effect_id: 42 }, 'fixture'), /neither null nor a UUID/);
  // A migrated legacy card is history-only and never exposes a non-null effect id.
  assert.equal(validatePublicActionEffectId({ ...base, legacy: true, effect_id: null }, 'fixture'), null);
  assert.throws(
    () => validatePublicActionEffectId({ ...base, legacy: true }, 'fixture'),
    /migrated legacy action part must carry effect_id null/,
  );
});

test('#559 VTO outcome polling gate: terminal is complete/failed only; 404 stops; unknown/timeout/5xx retry while visible', () => {
  assert.equal(VTO_OUTCOME_POLL_INTERVAL_MS, 10_000);
  assert.deepEqual([...VTO_OUTCOME_STATUSES], ['Pending', 'Processing', 'Complete', 'Failed']);
  assert.deepEqual([...VTO_OUTCOME_TERMINAL_STATUSES], ['Complete', 'Failed']);
  assert.deepEqual([...VTO_OUTCOME_PHASES], [
    'loading', 'pending', 'processing', 'complete', 'failed', 'unavailable', 'not_found',
  ]);
  assert.deepEqual([...VTO_OUTCOME_TERMINAL_PHASES], ['complete', 'failed', 'not_found']);
  assert.deepEqual([...VTO_OUTCOME_RETRYABLE_PHASES], ['loading', 'pending', 'processing', 'unavailable']);
  assert.equal(classifyVtoOutcomeStatus('Pending'), 'in_progress');
  assert.equal(classifyVtoOutcomeStatus('Processing'), 'in_progress');
  assert.equal(classifyVtoOutcomeStatus('Complete'), 'complete');
  assert.equal(classifyVtoOutcomeStatus('Failed'), 'failed');
  assert.equal(classifyVtoOutcomeStatus('Queued'), 'unknown');
  assert.equal(isTerminalVtoOutcomeStatus('Complete'), true);
  assert.equal(isTerminalVtoOutcomeStatus('Failed'), true);
  assert.equal(isTerminalVtoOutcomeStatus('Pending'), false);
  assert.equal(isTerminalVtoOutcomeStatus('Unknown'), false);
  // Unknown status is temporary-unavailable (retryable), never Failed/terminal.
  assert.equal(classifyVtoOutcomeStatus('Unknown'), 'unknown');
  assert.equal(vtoOutcomePhaseForStatus('Pending'), 'pending');
  assert.equal(vtoOutcomePhaseForStatus('Processing'), 'processing');
  assert.equal(vtoOutcomePhaseForStatus('Complete'), 'complete');
  assert.equal(vtoOutcomePhaseForStatus('Failed'), 'failed');
  assert.equal(vtoOutcomePhaseForStatus('Unknown'), 'unavailable');
  assert.equal(vtoOutcomePhaseForStatus('not-a-status'), 'unavailable');
  assert.equal(vtoOutcomePhaseForStatus(undefined), 'unavailable');

  const submitted = {
    kind: 'vto.start', agentState: 'submitted', effectId: GENERATION_ID, phase: 'processing', documentVisible: true,
  };
  for (const phase of ['loading', 'pending', 'processing', 'unavailable']) {
    assert.equal(shouldPollVtoOutcome({ ...submitted, phase }), true, phase);
  }
  for (const phase of ['complete', 'failed', 'not_found', 'unknown-phase', undefined]) {
    assert.equal(shouldPollVtoOutcome({ ...submitted, phase }), false, String(phase));
  }
  assert.equal(shouldPollVtoOutcome({ ...submitted, documentVisible: false }), false);
  for (const agentState of ['open', 'declined', 'allow_intent', 'unknown']) {
    assert.equal(shouldPollVtoOutcome({ ...submitted, agentState }), false);
  }
  assert.equal(shouldPollVtoOutcome({ ...submitted, kind: 'wardrobe.add_item' }), false);
  assert.equal(shouldPollVtoOutcome({ ...submitted, effectId: null }), false);
  assert.equal(shouldPollVtoOutcome({ ...submitted, effectId: 'generation-1' }), false);
});

test('#559 VTO outcome projection is read-time only: no outcome in Agent state, no refund badge, no wardrobe polling', () => {
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.readPath, '/vto/generations/{generation_id}');
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.pollIntervalMs, 10_000);
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.pollOnlyWhileVisibleAndNonterminal, true);
  assert.deepEqual([...VTO_OUTCOME_PROJECTION_RULES.terminalPhases], ['complete', 'failed', 'not_found']);
  assert.deepEqual([...VTO_OUTCOME_PROJECTION_RULES.retryablePhases], ['loading', 'pending', 'processing', 'unavailable']);
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.unknownStatusPhase, 'unavailable');
  assert.deepEqual([...VTO_OUTCOME_PROJECTION_RULES.readTriggers], ['mount', 'reload', 'new_device', 'focus', 'reconnect']);
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.refundBadge, false);
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.newAssistantMessage, false);
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.newCheckpointPublication, false);
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.newModelRun, false);
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.outcomeStoredInAgentState, false);
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.staleBranchShowsCurrentServiceOutcome, true);
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.wardrobeOutcomeProjection, false);
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.wardrobePolling, false);
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.wardrobeDisplay, 'accepted_only_check_wardrobe');
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.newServiceRoute, false);
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.newServiceDdl, false);
  assert.equal(VTO_OUTCOME_PROJECTION_RULES.agentSse, false);
  assert.match(VTO_OUTCOME_PROJECTION_RULES.failed, /no_refund_badge/);
  assert.match(VTO_OUTCOME_PROJECTION_RULES.splitRetryWithAcceptedEffect, /never_allow_repost/);
});

test('#559 structured proposals: native-only transport, fixed legacy disclosure, invalid settles complete zero cards', () => {
  assert.deepEqual([...STRUCTURED_PROPOSAL_TOOL_NAMES], [
    'anywear_propose_vto_outfit', 'anywear_propose_vto_items', 'anywear_propose_wardrobe_add_item',
  ]);
  for (const name of STRUCTURED_PROPOSAL_TOOL_NAMES) assert.equal(isReservedProposalToolName(name), true, name);
  for (const name of ['anywear_proposal', 'anywear_propose_vto_outfitx', 'Anywear_propose_vto_outfit', 'get_weather', '', null]) {
    assert.equal(isReservedProposalToolName(name), false, String(name));
  }
  assert.equal(STRUCTURED_PROPOSAL_RULES.proposalTransport, 'native_tool_calls');
  assert.equal(STRUCTURED_PROPOSAL_RULES.publicHistorySuppressed, true);
  assert.equal(STRUCTURED_PROPOSAL_RULES.publicStreamSuppressed, true);
  assert.equal(STRUCTURED_PROPOSAL_RULES.genericToolUiSuppressed, true);
  assert.equal(STRUCTURED_PROPOSAL_RULES.noPendingProposalPlaceholder, true);
  assert.equal(STRUCTURED_PROPOSAL_RULES.acceptedCardOnlyAfterGuardedSettlement, true);
  assert.equal(STRUCTURED_PROPOSAL_RULES.actionPartUnchanged, true);
  assert.equal(STRUCTURED_PROPOSAL_RULES.invalidProposalSettlement, 'complete_zero_cards_no_error_no_notice');
  assert.equal(STRUCTURED_PROPOSAL_RULES.invalidProposalStatus, 'complete');
  assert.equal(STRUCTURED_PROPOSAL_RULES.invalidProposalCardCount, 0);
  assert.equal(STRUCTURED_PROPOSAL_RULES.invalidProposalErrorCode, null);
  assert.equal(STRUCTURED_PROPOSAL_RULES.invalidProposalNotice, false);
  assert.equal(STRUCTURED_PROPOSAL_RULES.ordinaryInvalidProposalUsesProposalNotRegistered, false);
  assert.equal(STRUCTURED_PROPOSAL_RULES.newProseFenceProducesCard, false);
  assert.equal(STRUCTURED_PROPOSAL_RULES.legacyAcceptedTextMayBeOmitted, true);
  assert.equal(
    LEGACY_MACHINE_FORMATTED_TEXT_DISCLOSURE,
    'Legacy machine-formatted text was omitted. Saved action cards are authoritative.',
  );
  assert.equal(STRUCTURED_PROPOSAL_RULES.legacyOmissionDisclosure, LEGACY_MACHINE_FORMATTED_TEXT_DISCLOSURE);
  assert.equal(STRUCTURED_PROPOSAL_RULES.legacyIncompleteNoticeMayFollowDisclosure, true);
  assert.equal(STRUCTURED_PROPOSAL_RULES.requiresPositiveCapability, 'structured_proposals');
  assert.equal(STRUCTURED_PROPOSAL_RULES.newClientRefusesOldFenceProducingAgent, true);
  assert.equal(STRUCTURED_PROPOSAL_RULES.oldClientNewAgentCompatibleOnSameDto, true);
  assert.equal(STRUCTURED_PROPOSAL_RULES.drainOldWritersBeforeNativeAdmission, true);
  assert.equal(STRUCTURED_PROPOSAL_RULES.oldWriterRollbackAfterNativeTurns, false);
  assert.equal(STRUCTURED_PROPOSAL_RULES.newServiceDdlOrEndpoint, false);
  assert.equal(STRUCTURED_PROPOSAL_RULES.newPublicProposalEvent, false);
});

test('#559 O7 task activity pins compact allowlisted shape and caps', () => {
  assert.equal(TASK_ACTIVITY_VERSION, 1);
  assert.equal(TASK_ACTIVITY_ARTIFACT_KEY, 'anywear_task_activity_v1');
  assert.equal(TASK_ACTIVITY_SSE_EVENT, 'task_activity');
  assert.deepEqual([...TASK_ACTIVITY_TOOL_NAMES], ['query_wardrobe', 'get_weather']);
  assert.deepEqual([...TASK_ACTIVITY_ACCEPTED_STATES], ['done', 'failed']);
  assert.deepEqual([...TASK_ACTIVITY_LIVE_STATES], ['running', 'done', 'failed']);
  assert.equal(TASK_ACTIVITY_MAX_PER_TASK, 16);
  assert.equal(TASK_ACTIVITY_MAX_PER_REPLY, 64);
  assert.equal(TASK_ACTIVITY_MAX_ENVELOPE_BYTES, 8192);
  assert.equal(TASK_ACTIVITY_RULES.acceptedField, 'TaskCardPart.tool_activity');
  assert.deepEqual([...TASK_ACTIVITY_RULES.eventFields], [
    'reply_id', 'task_id', 'activity_id', 'tool_name', 'state', 'order',
  ]);
  assert.deepEqual([...TASK_ACTIVITY_RULES.eventOptionalRootFields], ['title', 'subagent_type', 'description']);
  assert.equal(TASK_ACTIVITY_RULES.summaryOnlyFallback, true);
  assert.equal(TASK_ACTIVITY_RULES.fullChildTranscript, false);
  assert.equal(TASK_ACTIVITY_RULES.newManifestField, false);
  assert.equal(TASK_ACTIVITY_RULES.newServiceChange, false);
  assert.equal(TASK_ACTIVITY_RULES.newDatabaseChange, false);
  assert.equal(TASK_ACTIVITY_RULES.entriesCarryNoArgumentsOrResults, true);
});

test('#559 A2 Stop semantics: durable partial allowed, uncheckpointed tail may be lost, no new public statuses/errors', () => {
  assert.equal(A2_STOP_SEMANTICS.immediateTokenStreaming, true);
  assert.equal(A2_STOP_SEMANTICS.sharedDurableControlState, true);
  assert.equal(A2_STOP_SEMANTICS.cancelledSnapshotMayPreserveLatestDurablePartial, true);
  assert.equal(A2_STOP_SEMANTICS.uncheckpointedFirstResponseTailMayBeLost, true);
  assert.equal(A2_STOP_SEMANTICS.newPublicStatus, false);
  assert.deepEqual([...A2_STOP_SEMANTICS.newPublicStatuses], []);
  assert.equal(A2_STOP_SEMANTICS.newPublicErrorCode, false);
  assert.deepEqual([...A2_STOP_SEMANTICS.newPublicErrorCodes], []);
  assert.equal(A2_STOP_SEMANTICS.dedicatedPublicField, false);
  assert.equal(A2_STOP_SEMANTICS.acceptedTerminalStatus, 'cancelled');
  assert.equal(A2_STOP_SEMANTICS.acceptedTerminalErrorCode, 'stopped');
});

test('#563 garment preview pins: optional data-only immutable snapshot, no call/capability/chooser', () => {
  assert.deepEqual([...GARMENT_PREVIEW_ITEM_KEYS], ['item_id', 'name', 'image_id']);
  assert.equal(GARMENT_PREVIEW_MAX_ITEMS, 5);
  assert.equal(GARMENT_PREVIEW_NAME_MAX_CODE_POINTS, 120);
  assert.equal(GARMENT_PREVIEW_MAX_SERIALIZED_UTF8_BYTES, 4096);
  assert.equal(GARMENT_PREVIEW_RULES.field, 'preview');
  assert.deepEqual([...GARMENT_PREVIEW_RULES.itemKeys], ['item_id', 'name', 'image_id']);
  assert.equal(GARMENT_PREVIEW_RULES.itemCountMin, 1);
  assert.equal(GARMENT_PREVIEW_RULES.itemCountMax, 5);
  assert.equal(GARMENT_PREVIEW_RULES.distinctItemId, true);
  assert.equal(GARMENT_PREVIEW_RULES.repeatedImageIdAllowed, true);
  assert.equal(GARMENT_PREVIEW_RULES.canonicalLowercaseUuidItemIdAndImageId, true);
  assert.equal(GARMENT_PREVIEW_RULES.nameMaxCodePoints, 120);
  assert.equal(GARMENT_PREVIEW_RULES.maxSerializedUtf8Bytes, 4096);
  assert.equal(GARMENT_PREVIEW_RULES.onlyOn, 'nonlegacy_vto_start_action_part');
  assert.equal(GARMENT_PREVIEW_RULES.legacyWardrobeOldInvalidNoPreview, true);
  assert.equal(GARMENT_PREVIEW_RULES.exactClosedKeys, true);
  assert.equal(GARMENT_PREVIEW_RULES.publicWireOmitsWhenAbsent, true);
  assert.equal(GARMENT_PREVIEW_RULES.tolerantRead, 'drop_whole_preview_only_action_remains_readable');
  assert.equal(GARMENT_PREVIEW_RULES.strictWrite, 'closed_schema_mint');
  assert.equal(GARMENT_PREVIEW_RULES.dataOnly, true);
  assert.equal(GARMENT_PREVIEW_RULES.immutableAcrossStates, true);
  assert.equal(GARMENT_PREVIEW_RULES.noExtraAllowRequest, true);
  assert.equal(GARMENT_PREVIEW_RULES.noExtraServiceCall, true);
  assert.equal(GARMENT_PREVIEW_RULES.noNewManifestVersion, true);
  assert.equal(GARMENT_PREVIEW_RULES.noNewCapability, true);
  assert.equal(GARMENT_PREVIEW_RULES.noNewServiceRouteOrDdl, true);
  assert.equal(GARMENT_PREVIEW_RULES.noNewAgentSse, true);
  assert.equal(GARMENT_PREVIEW_RULES.noNewOutcomeField, true);
  assert.equal(GARMENT_PREVIEW_RULES.noNewAssistantMessage, true);
  assert.equal(GARMENT_PREVIEW_RULES.noNewCheckpointPublication, true);
  assert.equal(GARMENT_PREVIEW_RULES.clientResolvesFrozenImageIdsViaExistingImagesUrls, true);
  assert.equal(GARMENT_PREVIEW_RULES.memoryOnlySignedUrls, true);
  assert.equal(GARMENT_PREVIEW_RULES.persistedSignedUrl, false);
  assert.equal(GARMENT_PREVIEW_RULES.chooserOrSelectionChoice, false);
  assert.equal(GARMENT_PREVIEW_RULES.tryOnSelectionCapability, false);
});
