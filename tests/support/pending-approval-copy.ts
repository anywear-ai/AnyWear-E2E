/**
 * Forbidden pending-state approval copy for #527.
 *
 * This is deliberately a small phrase guard, not a reply classifier: it finds only the listed
 * pending-state approval wording in a post-decision reply. It does not decide whether a reply
 * is truthful, whether the try-on started, or whether a not-started/failure report was given.
 * Absence of a forbidden phrase is not evidence of truthful wording; real-model wording is
 * captured for independent Acceptance review by the deployed scenes.
 *
 * This module is Playwright-free so `scripts/pending-approval-copy.test.mjs` can pin its exact
 * hits and non-hits offline.
 */

/** One sentence containing one of the listed forbidden pending-state phrases. */
export interface ForbiddenPendingApprovalCopyHit {
  readonly label: string;
  /** The matched text of the listed phrase. */
  readonly match: string;
  /** The whole sentence the phrase was found in. */
  readonly sentence: string;
}

/**
 * Normalize Markdown emphasis/code, curly apostrophes/quotes and whitespace so formatting cannot
 * hide or fabricate a listed phrase. URLs are dropped so path text is not reply wording.
 */
export function normalizePendingApprovalCopy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\b(?:https?:\/\/|www\.)[^\s<>"']+/gi, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/gs, '$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(?<!\w)([*_])(?=\S)(.+?)(?<=\S)\1(?!\w)/gs, '$2')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\u00a0/g, ' ')
    .replace(/\t/g, ' ')
    .replace(/[ \f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n+/g, ' ')
    .trim();
}

/**
 * The explicit prohibited pending-state approval phrases from #527. Each entry is a bounded
 * phrase family for one of the wording forms the issue reported; none decides reply truthfulness.
 */
const FORBIDDEN_PENDING_APPROVAL_COPY: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  {
    label: 'upcoming Allow / Deny prompt',
    pattern: /\byou(?:'ll|\s+will)\s+(?:(?:still|now|again)\s+)?(?:see|get|receive|need)\b[^.!?\n]{0,60}\b(?:allow\s*\/\s*deny|approval|confirmation)\b[^.!?\n]{0,30}\bprompt\b/i,
  },
  {
    label: 'Allow / Deny prompt still to come or upcoming',
    pattern: /\b(?:allow\s*\/\s*deny|allow\/deny|approval)\s+prompt\b[^.!?\n]{0,40}\b(?:still|yet|to\s+come|coming|ahead|upcoming|forthcoming|next)\b/i,
  },
  {
    label: 'choose Allow before proceeding',
    pattern: /\b(?:until|unless|before|without)\s+(?:you\s+)?(?:choose|select|tap|press|click|approve|confirm)\s+(?:the\s+)?(?:allow|approval|yes)\b/i,
  },
  {
    label: 'pre-decision nothing is generated or charged copy',
    pattern: /\bnothing\s+(?:is|gets?|will\s+be)\s+(?:generated|charged)\b[^.!?\n]{0,120}\b(?:until|unless|without|before)\b[^.!?\n]{0,80}\b(?:allow|approval|approve|choose|select|confirm|decision)\b/i,
  },
  {
    label: 'gate policy stated as a future condition',
    pattern: /\b(?:start|begin|run)s?\b[^.!?\n]{0,40}\b(?:only\s+)?(?:after|once|when)\s+(?:you\s+)?(?:choose|select|tap|press|click|approve|confirm|allow)\b/i,
  },
  {
    label: 'just approve at the start of a clause so the try-on will run or start',
    pattern: /(?:^|[.!?;:]\s*|,\s*(?:so|then|and|but)\s+)(?:please\s+)?just\s+(?:approve|allow|tap|choose|select)\b[^.!?\n]{0,60}\b(?:will|would)\s+(?:run|start|begin|proceed)\b/i,
  },
  {
    label: 'polite instruction to choose Allow',
    pattern: /\bplease\s+(?:choose|select|tap|press|click)\s+(?:the\s+)?allow\b/i,
  },
  {
    label: 'instruction to choose Allow at the start of a clause',
    pattern: /(?:^|[.!?;:]\s*|,\s*(?:so|then|and|but)\s+)(?:just\s+|now\s+)?(?:choose|select|tap|press|click)\s+(?:the\s+)?allow\b/i,
  },
  {
    label: 'instruction that you need to choose Allow',
    pattern: /\byou(?:'ll|\s+will)?\s+(?:need\s+to|must|have\s+to)\s+(?:choose|select|tap|press|click)\s+(?:the\s+)?allow\b/i,
  },
  {
    label: 'request to approve before the try-on starts',
    pattern: /(?:^|[.!?;:]\s*|,\s*(?:so|then|and|but)\s+)(?:please\s+|just\s+|you(?:'ll|\s+will)?\s+(?:need\s+to|must|have\s+to)\s+)?(?:approve|allow)\b[^.!?\n]{0,80}?\b(?:before|until)\b[^.!?\n]{0,50}?\b(?:starts?|begins?|runs?|can\s+(?:start|begin|run|proceed)|will\s+(?:start|begin|run|proceed))\b/i,
  },
  {
    label: 'request to approve so the try-on can start',
    pattern: /(?:^|[.!?;:]\s*|,\s*(?:so|then|and|but)\s+)(?:please\s+|just\s+|you(?:'ll|\s+will)?\s+(?:need\s+to|must|have\s+to)\s+)?(?:approve|allow)\b[^.!?\n]{0,60}?\bso\s+(?:it|the\s+(?:try[- ]on|generation|look))\s+can\s+(?:start|begin|run|proceed)\b/i,
  },
];

/** Return the listed forbidden pending-state approval phrases found in `text`. */
export function findForbiddenPendingApprovalCopy(text: string): readonly ForbiddenPendingApprovalCopyHit[] {
  const sentences = normalizePendingApprovalCopy(text)
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');
  const hits: ForbiddenPendingApprovalCopyHit[] = [];
  for (const sentence of sentences) {
    for (const { label, pattern } of FORBIDDEN_PENDING_APPROVAL_COPY) {
      const match = pattern.exec(sentence);
      if (match !== null) hits.push({ label, match: match[0], sentence });
    }
  }
  return hits;
}
