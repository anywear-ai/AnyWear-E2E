import { assistantMarkdownAsRenderedText } from './agent-chat.ts';
import { normalizeTranscriptWhitespace } from './assistant-root-prose.ts';

/** One canonical conversation-history entry as exposed by `readThreadHistory`. */
export interface CanonicalHistoryEntry {
  readonly runId: string;
  readonly message: Readonly<Record<string, unknown>>;
  readonly occurrenceId?: string;
}

/**
 * The retired assistant reply a successful leaf Retry must no longer present.
 */
export interface RetiredAssistantReply {
  /** The replaced assistant reply's run id; the retained parent user prompt also keeps it. */
  readonly runId: string;
  /** The rendered text of the replaced assistant reply. */
  readonly replyText: string;
  /**
   * Rendered replies that legitimately survive the Retry. Retry reuses the same parent prompt,
   * so its replacement reply can repeat the retired reply's text (the Beta run repeated its
   * token); text explained by one of these replies is not retired-reply evidence.
   */
  readonly survivingReplyTexts: readonly string[];
}

/**
 * Whether canonical history still presents the retired assistant reply outside its user prompt.
 *
 * Successful leaf Retry replaces only the newest assistant reply and reuses its parent prompt:
 * the retained canonical user occurrence must keep the retired run's id in its `runId` and
 * `occurrenceId`. This check therefore excludes every `user`-role entry and inspects only
 * assistant-owned representations (assistant replies, activity entries and any other non-user
 * entry). The retired run id must not appear anywhere in one of those entries, and the retired
 * reply's rendered text must not remain in their content unless a surviving reply legitimately
 * repeats it.
 */
export function assistantHistoryPresentsRetiredReply(
  history: { readonly entries: readonly CanonicalHistoryEntry[] },
  retired: RetiredAssistantReply,
): boolean {
  const assistantEntries = history.entries.filter((entry) => entry.message.role !== 'user');
  if (JSON.stringify(assistantEntries).includes(retired.runId)) return true;
  const retiredText = normalizeTranscriptWhitespace(retired.replyText);
  if (retiredText.length === 0) return false;
  if (retired.survivingReplyTexts
    .some((text) => normalizeTranscriptWhitespace(text).includes(retiredText))) return false;
  return assistantOwnedText(assistantEntries).includes(retiredText);
}

/** Every rendered string an assistant-owned history entry carries, whitespace-normalized. */
function assistantOwnedText(entries: readonly CanonicalHistoryEntry[]): string {
  const parts: string[] = [];
  for (const entry of entries) {
    const content = entry.message.content;
    if (entry.message.role === 'assistant' && typeof content === 'string') {
      parts.push(assistantMarkdownAsRenderedText(content));
    }
    const strings: string[] = [];
    collectStrings(entry.message, strings);
    for (const value of strings) {
      if (entry.message.role === 'assistant' && value === content) continue;
      parts.push(normalizeTranscriptWhitespace(value));
    }
  }
  return normalizeTranscriptWhitespace(parts.join(' '));
}

/** Collect every string leaf of one history message in traversal order. */
function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
}
