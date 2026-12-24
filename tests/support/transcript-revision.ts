/**
 * Canonical `transcript_revision` arithmetic for the two settled #528 transcript mutations.
 *
 * #528 "Revision bump rules": the revision increments once in the admission transaction that
 * changes canonical transcript rows and once more when a visible committed root step becomes
 * canonical on an ordinary/Edit run. Retry admission, pending/intermediate Retry steps and
 * failed/cancelled Retry candidates do not bump; only terminal Retry activation does.
 * The E2E turn helper consumes the whole SSE body, so a completed Edit can assert only the
 * settled total (admission plus terminal canonicalisation), never a race-prone intermediate.
 */
function revisionOf(token: string): number {
  if (!/^(0|[1-9][0-9]*)$/.test(token)) {
    throw new RangeError(`transcript_revision ${JSON.stringify(token)} is not a canonical decimal token`);
  }
  const revision = Number(token);
  if (!Number.isSafeInteger(revision)) {
    throw new RangeError(`transcript_revision ${JSON.stringify(token)} is outside the safe integer range`);
  }
  return revision;
}

/** Completed Edit total: one admission bump plus one visible-root canonicalisation bump. */
export function completedEditTranscriptRevision(beforeEdit: string): number {
  return revisionOf(beforeEdit) + 2;
}

/** Successful Retry total: exactly one terminal activation bump. */
export function successfulRetryTranscriptRevision(beforeRetry: string): number {
  return revisionOf(beforeRetry) + 1;
}
