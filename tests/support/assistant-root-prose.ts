/**
 * Slots nested inside an assistant root whose visible text is rich-part chrome, not
 * committed root prose. Both the committed-reply reader and the rendered transcript
 * reader exclude this one boundary.
 */
export const ASSISTANT_CHROME_SLOTS = [
  'stylist-task',
  'reasoning-root',
  'tool-fallback-root',
  'tool-group-root',
  'anywear-image-activity',
] as const;

/** One selector for every excluded assistant chrome slot. */
export const ASSISTANT_CHROME_SELECTOR = ASSISTANT_CHROME_SLOTS
  .map((slot) => `[data-slot="${slot}"]`)
  .join(', ');

/** Normalize rendered transcript whitespace without changing visible word boundaries. */
export function normalizeTranscriptWhitespace(value: string): string {
  return value
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n+/g, ' ')
    .trim();
}

/** One content-slot `.aui-md` node read from an assistant message root. */
export interface AssistantRootProseNode {
  readonly text: string;
  /** The closest excluded chrome slot, or `null` for root-owned Markdown. */
  readonly chromeSlot: string | null;
}

/**
 * Derive comparable assistant prose from content-slot `.aui-md` nodes.
 *
 * Raw assistant-root `textContent` is not comparable prose: task, reasoning, tool and
 * image chrome can sit between root prose runs. Keep only root-owned nodes, join them
 * in DOM order and normalize whitespace exactly as the transcript comparator does.
 */
export function assistantRootProse(nodes: readonly AssistantRootProseNode[]): string {
  return normalizeTranscriptWhitespace(nodes
    .filter((node) => node.chromeSlot === null)
    .map((node) => node.text)
    .join('\n'));
}
