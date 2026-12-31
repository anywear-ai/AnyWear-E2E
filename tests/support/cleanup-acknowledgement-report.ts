import type { TestInfo } from '@playwright/test';

/** The two runner-visible attachments of the bounded acknowledgement protocol. */
export type CleanupAcknowledgementAttachmentName =
  | 'cleanup-acknowledgement-request'
  | 'cleanup-acknowledgement-outcome';

/** Closed failure vocabulary; an unresolved acknowledgement reports exactly one. */
export const CLEANUP_ACKNOWLEDGEMENT_FAILURE_CODES = [
  'acknowledgement_refused',
  'acknowledgement_state_unavailable',
  'acknowledgement_state_conflict',
  'acknowledgement_retry_budget_exhausted',
  'acknowledgement_not_persisted',
] as const;

export type CleanupAcknowledgementFailureCode = typeof CLEANUP_ACKNOWLEDGEMENT_FAILURE_CODES[number];

/** The seven-field request frozen once and replayed byte-for-byte. */
export interface CleanupAcknowledgementRequestRecord {
  schema_version: 1;
  record_type: 'anywear_e2e_cleanup_acknowledgement_request';
  operation_id: string;
  lease_generation: number;
  recorded_state_version: number;
  acknowledgement_body: string;
  body_sha256: string;
}

/** The sanitized outcome of one acknowledgement attempt. */
export interface CleanupAcknowledgementOutcomeRecord {
  schema_version: 1;
  record_type: 'anywear_e2e_cleanup_acknowledgement_outcome';
  operation_id: string;
  lease_generation: number;
  outcome: 'confirmed_by_state' | 'committed_after_replay' | 'unresolved';
  post_attempts: number;
  state_reads: number;
  failure_code: CleanupAcknowledgementFailureCode | null;
  last_phase: string | null;
  last_state_version: number | null;
  last_active_tasks: number | null;
  last_pending_outbox: number | null;
  business_cleanup: 'closed' | 'left_open';
}

export type CleanupAcknowledgementAttachment =
  | { name: 'cleanup-acknowledgement-request'; record: CleanupAcknowledgementRequestRecord }
  | { name: 'cleanup-acknowledgement-outcome'; record: CleanupAcknowledgementOutcomeRecord };

/**
 * The compile-time seam `DirectTeardown` calls after a non-confirmed POST.
 *
 * `DirectTeardown` knows only this callback; the Playwright `TestInfo` object never
 * enters it. The adapter below is the only production implementation.
 */
export type ReportAcknowledgement = (attachment: CleanupAcknowledgementAttachment) => Promise<void>;

/**
 * Playwright report adapter for the two acknowledgement attachments.
 *
 * The records are already allowlisted, schema-closed JSON values. This adapter
 * serializes them as inline `application/json` attachments and reports an attach
 * failure to its caller; the protocol decides whether that failure only forbids a
 * replay or is best-effort for an outcome.
 */
export function createAcknowledgementReporter(
  testInfo: Pick<TestInfo, 'attach'>,
): ReportAcknowledgement {
  return async ({ name, record }) => {
    await testInfo.attach(name, {
      body: JSON.stringify(record, null, 2),
      contentType: 'application/json',
    });
  };
}
