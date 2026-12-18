/**
 * Pure evidence predicate for the positive #508 I+B committed-prefix visibility proof.
 *
 * The E2E helper gathers `text` from one committed `aui_assistant-message-root` using the
 * same root-scoped `.aui-md` extraction as `renderedRootReplies` (nested task, tool,
 * reasoning and image content excluded), and gathers visibility from Playwright's
 * `locator.isVisible()` plus the rendered root-text node itself.
 *
 * Whole-body `innerText` is deliberately NOT used for this positive proof: an inline image
 * caption or task label between root text parts can split the root-scoped text in body text
 * while the committed reply is fully visible. Body text outside the pending slot is kept for
 * negative absence checks only (withheld old target/tail text must not appear there).
 *
 * This predicate is the one decision: a missing reply, a hidden root, hidden root text or a
 * root-scoped text mismatch all fail.
 */
export interface CommittedReplyVisibilityEvidence {
  /** Root-scoped text of the committed reply (nested task/image/etc. content excluded). */
  readonly text: string;
  /** Whether the committed `aui_assistant-message-root` element is actually visible. */
  readonly rootVisible: boolean;
  /** Whether a root-scoped `.aui-md` text node of that reply is actually visible. */
  readonly rootTextVisible: boolean;
}

/** Whether this committed root reply proves `expectedText` is actually visible. */
export function committedReplyShowsExpectedText(
  evidence: CommittedReplyVisibilityEvidence | undefined,
  expectedText: string,
): boolean {
  return evidence !== undefined
    && evidence.rootVisible
    && evidence.rootTextVisible
    && evidence.text === expectedText;
}
