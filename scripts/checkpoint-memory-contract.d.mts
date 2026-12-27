// #559 approved checkpoint-memory qualification contract (pure Node).

export const CHECKPOINT_MEMORY_PROTOCOL: 'durable-checkpoint-v1';
export const CHECKPOINT_MEMORY_CAPABILITY: 'checkpoint_memory';
export const DURABLE_CHECKPOINT_CAPABILITY: 'durable_checkpoint';
export const STRUCTURED_PROPOSALS_CAPABILITY: 'structured_proposals';
export const TASK_ACTIVITY_CAPABILITY: 'task_activity';
export const CHECKPOINT_MEMORY_CAPABILITY_VERSION: 1;
export const CLIENT_COMPILED_VERSION: 28;
export const AGENT_CHAT_FLOOR: 28;
export const SERVICE_GLOBAL_FLOOR: 27;
export const CHECKPOINT_MEMORY_MIN_CLIENT_VERSION: 28;
export const AGENT_CHAT_SCHEMA_VERSION: 9;
export const AGENT_CHAT_MINIMUM_SCHEMA_VERSION: 9;
export const AGENT_CHAT_MIGRATION_COUNT: 9;
export const AGENT_CHAT_PREVIOUS_SCHEMA_VERSION: 8;
export const AGENT_CHAT_TABLES: readonly ['chat.conversations', 'chat.reply_attempts'];
export const AGENT_RETIRED_CHAT_TABLES: readonly string[];
export const SERVICE_SCHEMA_VERSION: 34;
export const SERVICE_JOURNAL_VERSION: 41;
export const SERVICE_LAST_MIGRATION: '0040_weather_snapshot_cache_leases';
export const SERVICE_RETIRED_MIGRATION: '0041_service_actions';
export const SAVER_PACKAGE: '@langchain/langgraph-checkpoint-postgres';
export const SAVER_PACKAGE_VERSION: '1.2.0';
export const SAVER_SCHEMA: 'agent_checkpoints';
export const SAVER_TABLES: readonly string[];
export const SAVER_MIGRATION_ROWS: readonly number[];
export const REPLY_ATTEMPT_STATUSES: readonly string[];
export const REPLY_ATTEMPT_REQUIRED_COLUMNS: readonly string[];
export const REPLY_ATTEMPT_CHECKPOINT_POINTER_COLUMNS: readonly ['claim_checkpoint_id', 'candidate_checkpoint_id'];
export const REPLY_ATTEMPT_FORBIDDEN_COLUMNS: readonly string[];
export const CARD_STATES: readonly ['open', 'declined', 'allow_intent', 'unknown', 'submitted'];
export const SERVICE_IDEMPOTENCY_WINDOW_MS: number;
export const NON_TERMINAL_VTO_STATUSES: readonly ['Pending', 'Processing'];
export const RETIRED_SERVICE_ACTION_PREFIX: '/chat/actions';
export const CHECKPOINT_CAPABILITY_KEYS: readonly string[];
export const CHECKPOINTER_PROTOCOL: 'durable-checkpoint-v1';
export const CHECKPOINTER_SETUP_ENTRYPOINT: readonly ['node', 'dist/agent-migrate.js'];
export const CHECKPOINTER_SETUP_LOCK_KIND: 'pg_advisory_lock';
export const CHECKPOINTER_SETUP_LOCK_KEY: 559005590001;
export const CHECKPOINTER_READINESS_ROUTES: readonly ['/readyz', '/chat/readyz'];
export const CHECKPOINTER_READINESS_CHECKS: readonly ['drizzle-journal', 'checkpoint-migrations', 'checkpoint-tables'];
export const CHECKPOINTER_READINESS_FAILURE_REASONS: readonly ['checkpoint-schema-missing', 'checkpoint-schema-incomplete'];
export const CHECKPOINT_DATABASE_ROLE_WAIVER: Readonly<{
  decision: string; issue: string; approved: boolean;
  waived_verification_item: string; limitation: string;
}>;
export const CHECKPOINTER_ROLES: Readonly<Record<'runtime' | 'migrate', Readonly<Record<string, unknown>>>>;
export const CHECKPOINTER_DECLARATION: Readonly<Record<string, unknown>>;
export const CHECKPOINTER_DECLARATION_FIELDS: readonly string[];

export interface CheckpointCapabilityGate {
  readonly version: number;
  readonly minClientVersion: number;
}

export interface CheckpointCapabilities {
  readonly chatProtocol: 'durable-checkpoint-v1';
  readonly minClientVersion: number;
  readonly durableCheckpoint: CheckpointCapabilityGate;
  readonly checkpointMemory: CheckpointCapabilityGate;
  readonly structuredProposals: CheckpointCapabilityGate;
  readonly taskActivity: CheckpointCapabilityGate;
}

export interface AgentCheckpointHealth {
  readonly minimumClientVersion: number;
  readonly chatProtocol: 'durable-checkpoint-v1';
  readonly schemaVersion: number;
}

export interface SaverReadiness {
  readonly schema: string;
  readonly tables: readonly string[];
  readonly migrationRows: readonly number[];
}

export interface ReplyKeyReuseInput {
  readonly conversationId: string;
  readonly fingerprint: string;
}

export type ReplyKeyReuseOutcome =
  | { readonly outcome: 'admit' }
  | { readonly outcome: 'replay' }
  | { readonly outcome: 'conflict'; readonly status: 409; readonly reason: string };

export interface CardTransitionEvidence {
  readonly verifiedOwnerBoundAcceptance?: boolean;
  readonly definitePreCommitRefusalZeroEffect?: boolean;
  readonly noDeliveryOutstanding?: boolean;
}

export type CardTransitionOutcome =
  | { readonly allowed: true; readonly reason?: string }
  | { readonly allowed: false; readonly reason: string };

export type AllowReplayOutcome = 'service_replay_or_conflict_within_window' | 'may_charge_again';
export type GenerationDeleteOutcome = 'refused_in_progress' | 'allowed_terminal_only' | 'unknown_status';

export function validateCheckpointCapabilities(body: unknown, where?: string): CheckpointCapabilities;
export function clientMeetsAgentChatFloor(clientVersion: number): boolean;
export function validateAgentCheckpointHealth(body: unknown, where?: string): AgentCheckpointHealth;
export function validateCheckpointTupleDeclaration(
  health: unknown, capabilities: unknown, where?: string,
): { serviceFloor: number; chatFloor: number; chatProtocol: 'durable-checkpoint-v1'; schemaVersion: number };
export function validateCheckpointerDeclaration(declaration: unknown, where?: string): Record<string, unknown>;
export function validateCheckpointerRoleWaiver(declaration: unknown, where?: string): Record<string, unknown>;
export function validateSaverReadiness(observation: unknown, where?: string): SaverReadiness;
export function validateSaverPackagePin(observation: unknown, where?: string): { packageName: string; version: string };
export function validateServiceRecoveryPreconditions(
  observation: unknown, where?: string,
): { schemaVersion: 35; journalVersion: 42; actionRowCount: 0; actionLinkCount: 0 };
export function validateServiceRecoveryTarget(
  observation: unknown, where?: string,
): { schemaVersion: 34; journalVersion: 41; lastMigration: '0040_weather_snapshot_cache_leases' };
export function validateAgentChatSchema(
  observation: unknown, where?: string,
): { schemaVersion: 9; chatTables: readonly string[] };
export function validateAgentSchemaAsset(
  observation: unknown, where?: string,
): { currentVersion: 9; minimumVersion: 9; minimumMigrationCount: 9 };
export function validateNoSaverTablesInAgentSchema(tables: readonly string[], where?: string): readonly string[];
export function isActiveReplyStatus(status: string): boolean;
export function isTerminalReplyStatus(status: string): boolean;
export function assertSingleActiveReply(statuses: readonly string[], where?: string): number;
export function validateReplyAttemptColumns(columns: readonly string[], where?: string): readonly string[];
export function classifyReplyKeyReuse(existing: ReplyKeyReuseInput | null | undefined, request: ReplyKeyReuseInput): ReplyKeyReuseOutcome;
export function classifyCardTransition(from: string, to: string, evidence?: CardTransitionEvidence): CardTransitionOutcome;
export function classifyAllowReplay(input: { receiptPresent: boolean; ageMs: number }): AllowReplayOutcome;
export function isOrdinaryServiceIdempotencyKey(key: unknown): boolean;
export function classifyGenerationDelete(status: unknown): GenerationDeleteOutcome;
export function isRetiredServiceActionPath(pathname: unknown): boolean;
export function isFlatNotFound(status: number, body: unknown): boolean;
export const D1_DELETION_LIMITS: Readonly<Record<string, unknown>>;
export function migratedV7ReplyStatus(status: string): string;
export function validateMigratedMemoryMessages(messages: readonly unknown[], where?: string): readonly unknown[];
export const V7_IMPORT_LIMITS: Readonly<Record<string, unknown>>;
export const MANIFEST_FORBIDDEN_KEYS: readonly string[];

export const VTO_OUTCOME_ACTION_KIND: 'vto.start';
export const VTO_OUTCOME_POLL_INTERVAL_MS: 10000;
export const VTO_OUTCOME_STATUSES: readonly ['Pending', 'Processing', 'Complete', 'Failed'];
export const VTO_OUTCOME_TERMINAL_STATUSES: readonly ['Complete', 'Failed'];
export const VTO_OUTCOME_PHASES: readonly ['loading', 'pending', 'processing', 'complete', 'failed', 'unavailable', 'not_found'];
export const VTO_OUTCOME_TERMINAL_PHASES: readonly ['complete', 'failed', 'not_found'];
export const VTO_OUTCOME_RETRYABLE_PHASES: readonly ['loading', 'pending', 'processing', 'unavailable'];
export function classifyVtoOutcomeStatus(status: unknown): 'in_progress' | 'complete' | 'failed' | 'unknown';
export function isTerminalVtoOutcomeStatus(status: unknown): boolean;
export function vtoOutcomePhaseForStatus(status: unknown): 'pending' | 'processing' | 'complete' | 'failed' | 'unavailable';
export function shouldPollVtoOutcome(input: {
  kind: unknown; agentState: unknown; effectId: unknown; phase: unknown; documentVisible: unknown;
}): boolean;
export function validatePublicActionEffectId(action: unknown, where?: string): string | null;
export const VTO_OUTCOME_PROJECTION_RULES: Readonly<Record<string, unknown>>;

export const STRUCTURED_PROPOSAL_TOOL_NAMES: readonly ['anywear_propose_vto_outfit', 'anywear_propose_vto_items', 'anywear_propose_wardrobe_add_item'];
export function isReservedProposalToolName(name: unknown): boolean;
export const LEGACY_MACHINE_FORMATTED_TEXT_DISCLOSURE: 'Legacy machine-formatted text was omitted. Saved action cards are authoritative.';
export const STRUCTURED_PROPOSAL_RULES: Readonly<Record<string, unknown>>;

export const TASK_ACTIVITY_VERSION: 1;
export const TASK_ACTIVITY_ARTIFACT_KEY: 'anywear_task_activity_v1';
export const TASK_ACTIVITY_TOOL_NAMES: readonly ['query_wardrobe', 'get_weather'];
export const TASK_ACTIVITY_ACCEPTED_STATES: readonly ['done', 'failed'];
export const TASK_ACTIVITY_LIVE_STATES: readonly ['running', 'done', 'failed'];
export const TASK_ACTIVITY_MAX_PER_TASK: 16;
export const TASK_ACTIVITY_MAX_PER_REPLY: 64;
export const TASK_ACTIVITY_MAX_ENVELOPE_BYTES: 8192;
export const TASK_ACTIVITY_SSE_EVENT: 'task_activity';
export const TASK_ACTIVITY_RULES: Readonly<Record<string, unknown>>;
export const A2_STOP_SEMANTICS: Readonly<Record<string, unknown>>;
export function selectA2StopPromotionTarget(input: {
  candidateCheckpointId: unknown; claimCheckpointId: unknown;
}): {
  kind: 'candidate_checkpoint' | 'claim_checkpoint_empty_cancelled' | 'existing_pending_cancellation_fallback';
  checkpointId: string | null;
};
