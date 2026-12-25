import {
  assistantMarkdownAsRenderedText,
  normalizeTranscriptWhitespace,
} from './agent-chat.ts';
import type { ImageDescriptor } from './agent-chat-images.ts';

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The child-to-parent-task links a root assistant record may carry for TaskCard restore:
 * `metadata.custom.agui.subagentParentToolCallIds[childRunId] = parentTaskToolCallId`.
 * This is metadata, not child attribution; only a record's top-level `subagentRunId` makes
 * its own content child-scoped.
 */
export function subagentParentToolCallIdsOf(
  message: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string>> | undefined {
  const metadata = message.metadata;
  if (!isRecord(metadata) || !isRecord(metadata.custom)) return undefined;
  const agui = metadata.custom.agui;
  if (!isRecord(agui) || !isRecord(agui.subagentParentToolCallIds)) return undefined;
  const links: Record<string, string> = {};
  for (const [childRunId, parentToolCallId] of Object.entries(agui.subagentParentToolCallIds)) {
    const parent = textOf(parentToolCallId);
    if (parent !== undefined) links[childRunId] = parent;
  }
  return links;
}

/**
 * The root-owned rendered assistant text of one history run, joined per entry the way the UI
 * joins them. A persisted child transcript uses the standard optional `subagentRunId` on its
 * records inside the same assistant node; those records are not root reply text and are skipped,
 * matching `expectedAssistantTranscript`.
 */
export function historyReplyText(
  history: { readonly entries: readonly { readonly runId: string; readonly message: Record<string, unknown> }[] },
  runId: string,
): string {
  const rendered: string[] = [];
  for (const entry of history.entries) {
    if (entry.runId !== runId) continue;
    if (entry.message.role !== 'assistant') continue;
    if (textOf(entry.message.subagentRunId) !== undefined) continue;
    if (typeof entry.message.content !== 'string') continue;
    const text = assistantMarkdownAsRenderedText(entry.message.content);
    if (text.length > 0) rendered.push(text);
  }
  return normalizeTranscriptWhitespace(rendered.join(' '));
}

/**
 * The root-owned history image-activity descriptors of one run, in history order. A child
 * activity record persisted in the same assistant node carries `subagentRunId` and is skipped;
 * the delegated task card owns that child content, not the root history image list.
 */
export function historyDescriptorsOf(
  history: { readonly entries: readonly { readonly runId: string; readonly message: Record<string, unknown> }[] },
  runId: string,
  activityOf: (entry: { readonly runId: string; readonly message: Record<string, unknown> }) => { readonly descriptors: readonly ImageDescriptor[] } | undefined,
): readonly ImageDescriptor[] {
  const descriptors: ImageDescriptor[] = [];
  for (const entry of history.entries) {
    if (entry.runId !== runId) continue;
    if (textOf(entry.message.subagentRunId) !== undefined) continue;
    const activity = activityOf(entry);
    if (activity !== undefined) descriptors.push(...activity.descriptors);
  }
  return descriptors;
}
