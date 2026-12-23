/** One public AG-UI journal event relevant to the Retry anchor derivation. */
export interface RootReplyWireEvent {
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/**
 * The wire message id of the newest visible root reply after the Client's terminal journal fold.
 *
 * The delivered Client's `foldJournalMessages` creates a root assistant row from every
 * `TEXT_MESSAGE_CONTENT` with a non-empty delta (no trimming), excluding child-scoped rows.
 * `fromAgUiSnapshotMessages` treats every text part as text-bearing, and its adjacent-row fold
 * uses the final text-bearing row's message id. This helper intentionally mirrors the Client's
 * non-empty-string test so a trailing whitespace-only root text block is the anchor the Client
 * sends as `retryTarget.targetAssistantId`.
 */
export function newestRootVisibleReplyWireId(
  events: readonly RootReplyWireEvent[],
  where = 'The newest visible root reply journal',
): string {
  const order: string[] = [];
  const byId = new Map<string, string>();
  for (const event of events) {
    if (event.type !== 'TEXT_MESSAGE_CONTENT') continue;
    const subagentRunId = event.payload.subagentRunId;
    if (typeof subagentRunId === 'string' && subagentRunId.length > 0) continue;
    const messageId = event.payload.messageId;
    const delta = event.payload.delta;
    if (typeof messageId !== 'string' || messageId.length === 0
      || typeof delta !== 'string' || delta.length === 0) continue;
    if (!byId.has(messageId)) order.push(messageId);
    byId.set(messageId, `${byId.get(messageId) ?? ''}${delta}`);
  }
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const messageId = order[index];
    if ((byId.get(messageId)?.length ?? 0) > 0) return messageId;
  }
  throw new Error(
    `${where}: the journal exposes no root assistant text-bearing messageId for the rebuilt reply anchor`,
  );
}
