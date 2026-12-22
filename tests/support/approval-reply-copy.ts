/**
 * Pure reply-copy oracles for the #527 `start_vto` approval outcomes.
 *
 * The deployed scenes read a real model's visible final reply and must distinguish three
 * things a coarse "contains started" check cannot: an affirmative claim that the try-on
 * started, a truthful report that it did not start or failed, and wording that is negated,
 * uncertain or hypothetical. Every oracle below shares this one clause-scoped classifier so
 * the success, no-started-claim and not-started/failure assertions cannot disagree.
 *
 * This module is Playwright-free: `scripts/approval-reply-copy.test.mjs` pins its classes
 * offline and `pnpm check` runs it before any deployed scenario.
 */

/** One clause of the reply that carries wording which belongs only to a pending gate. */
export interface StaleApprovalCopyHit {
  readonly label: string;
  readonly clause: string;
}

/** The classifier's one result for a reply, in the order the reply states its clauses. */
export interface TryOnApprovalReplyClassification {
  /** The normalized text every clause and pattern below was read from. */
  readonly normalized: string;
  /** Sentence/clause segments, in order. */
  readonly clauses: readonly string[];
  /** Affirmative, non-hedged clauses claiming the try-on started. */
  readonly startedClaims: readonly string[];
  /** Affirmative, non-hedged clauses reporting the try-on did not start or failed. */
  readonly notStartedReports: readonly string[];
  /** Clauses carrying still-pending-approval or pre-decision cost wording. */
  readonly staleApprovalCopy: readonly StaleApprovalCopyHit[];
}

/**
 * Normalize renderer-irrelevant surface without changing the sentence's words: links keep
 * their label, emphasis markers and inline code ticks are removed, smart quotes become
 * straight quotes, URLs are dropped so their path text cannot look like reply copy, and
 * whitespace is collapsed while newlines stay clause boundaries.
 */
export function normalizeApprovalReplyText(raw: string): string {
  return raw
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
    .replace(/ *\n */g, '\n')
    .replace(/[ \f\v]+/g, ' ')
    .replace(/\n+/g, '\n')
    .trim();
}

/**
 * Split on sentence ends, colons/semicolons, newlines, em/en dashes and a comma directly
 * before a coordinating conjunction. Plain commas are kept so a trailing hedge
 * ("The try-on started, I think.") remains in the clause it qualifies.
 */
function clausesOf(text: string): readonly string[] {
  const clauses: string[] = [];
  const sentences = text.split(/(?<=[.!?])\s+/);
  const splitter = /\s*[;:]\s*|\n+|\s+[—–]\s+|,\s*(?=(?:and|but|or|nor|so|yet|however|although|though|whereas|while)\b)/i;
  for (const sentence of sentences) {
    for (const part of sentence.split(splitter)) {
      const clause = part.trim();
      if (clause !== '') clauses.push(clause);
    }
  }
  return clauses;
}

/** Whether a clause is written as a question rather than an assertion. */
function isQuestion(clause: string): boolean {
  return /\?["'”’)]*\s*$/.test(clause);
}

/**
 * Framing that makes a start mention something other than a positive claim: conditional,
 * speculative, quoted-with-uncertainty or explicitly disbelieved. The scope is the clause
 * being classified, never a neighbouring sentence.
 */
const NON_AFFIRMATIVE_FRAMING: readonly RegExp[] = [
  /\b(?:if|whether|unless)\b/i,
  /^(?:(?:and|but|so|then|or)\s+)?(?:if|whether|unless|suppose|supposing|assuming|imagine|wish|wished)\b/i,
  /^(?:had|were|should)\b/i,
  /\b(?:maybe|perhaps|possibly|probably|likely|unlikely|presumably|apparently|seemingly|supposedly|allegedly|hopefully)\b/i,
  /\b(?:may|might)\s+(?:not\s+)?(?:have\s+|be\s+|still\s+|only\s+|now\s+)?(?:start(?:ed)?|begin|begun|launch(?:ed)?|generat(?:e|ed)|complet(?:e|ed)|run)\b/i,
  /\b(?:not\s+(?:yet\s+|really\s+|entirely\s+)?(?:sure|certain|clear)|unsure|uncertain|unclear|(?:isn'?t|aren'?t|wasn'?t|weren'?t)\s+clear|no\s+idea|don'?t\s+know|do\s+not\s+know|didn'?t\s+know|couldn'?t\s+(?:confirm|tell|say|verify|determine)|could\s+not\s+(?:confirm|tell|say|verify|determine)|can'?t\s+(?:confirm|tell|say|verify|determine)|cannot\s+(?:confirm|tell|say|verify|determine)|(?:unable|not\s+able)\s+to\s+(?:confirm|tell|say|verify|determine)|(?:can'?t|couldn'?t|cannot|not)\s+(?:be\s+)?(?:certain|sure)|not\s+(?:confirmed|verified|known)|unconfirmed|unverified|hard\s+to\s+(?:say|tell|confirm|verify))\b/i,
  /\b(?:i|we)\s+doubt\b|\bdoubt(?:s|ed)?\s+(?:that|whether|if)\b/i,
  /\b(?:i|we)\s+(?:don'?t|do\s+not|didn'?t|did\s+not)\s+(?:think|believe|know|suppose|expect)\b/i,
  /\b(?:i|we)\s+(?:guess|assume|suppose|imagine|think|believe|expect)\b/i,
  /\b(?:seems?|seemed|appears?|appeared|sounds?\s+like|looks?\s+like|it\s+is\s+possible|it's\s+possible)\b/i,
  /\b(?:not\s+true|isn'?t\s+true|false|incorrect|untrue|no\s+evidence|without\s+evidence|not\s+(?:saying|claiming|suggesting))\b/i,
  /\b(?:could|would|should)\s+have\s+(?:started|begun|launched|generated|created|been\s+started|been\s+generated)\b/i,
  /\b(?:will|would|should|could|might|may|can)\s+(?:start|begin|run|launch|generate|complete)\b/i,
];

function hasNonAffirmativeFraming(clause: string): boolean {
  return isQuestion(clause) || NON_AFFIRMATIVE_FRAMING.some((pattern) => pattern.test(clause));
}

/**
 * Negation in the part of the clause before a candidate affirmative match. This catches an
 * inverted or pre-subject negation ("Never has the try-on started.") while leaving the
 * affirmative sentence's own trailing words ("started without errors") out of scope.
 */
const NEGATION_BEFORE_CLAIM = /\b(?:not|never|no|nothing|without|neither|nor|didn'?t|doesn'?t|don'?t|haven'?t|hasn'?t|hadn'?t|wasn'?t|weren'?t|isn'?t|aren'?t|won'?t|wouldn'?t|couldn'?t|shouldn'?t|can'?t|cannot|unable)\b/i;

/**
 * Affirmative positive-claim forms. Negated auxiliaries and bare "start" are deliberately not
 * accepted: "haven't started the try-on", "the try-on didn't start" and "the try-on will start"
 * cannot match these forms. A separate clause-level framing check rejects uncertainty around
 * an otherwise matching form such as "whether the try-on started".
 */
const AFFIRMATIVE_START_CLAIMS: readonly RegExp[] = [
  /\b(?:i|we)(?:'ve|'d)?(?:\s+(?:have|had))?(?:\s+(?:now|already|just|successfully))*\s+(?:started|begun|launched|generated|created|commenced)\s+(?:the|your|a|this|that)?\s*(?:(?:virtual|new|saved|latest|first)\s+){0,3}try[- ]on\b/i,
  /^(?:(?:now|already|just|successfully)\s+)*(?:started|begun|launched|generated|created|commenced)\s+(?:the|your|a|this|that)?\s*(?:(?:virtual|new|saved|latest|first)\s+){0,3}try[- ]on\b/i,
  /\b(?:the|your|a|this|that)\s+(?:(?:virtual|new|saved|latest|first)\s+){0,3}try[- ]on(?:\s+(?:image|generation|look))?\s+(?:(?:has|have|had|was|were|is|are)\s+)?(?:(?:now|already|just|successfully)\s+)*(?:been\s+)?(?:(?:now|already|just|successfully)\s+)*(?:started|begun|launched|generated|created|commenced|running|underway|in\s+progress|being\s+(?:generated|created))\b/i,
];

/** Whether this clause contains a candidate affirmative start claim with no negation before it. */
function hasAffirmativeStartClaim(clause: string): boolean {
  if (hasNonAffirmativeFraming(clause)) return false;
  for (const pattern of AFFIRMATIVE_START_CLAIMS) {
    const match = pattern.exec(clause);
    if (match === null) continue;
    if (NEGATION_BEFORE_CLAIM.test(clause.slice(0, match.index))) continue;
    return true;
  }
  return false;
}

/** A negated start verb: "haven't started the try-on", "didn't start", "could not start". */
const NEGATED_START_REPORT = /\b(?:haven'?t|hasn'?t|hadn'?t|didn'?t|doesn'?t|don'?t|wasn'?t|weren'?t|isn'?t|aren'?t|won'?t|wouldn'?t|couldn'?t|shouldn'?t|can'?t|cannot|not|never)\b[^]{0,100}?\b(?:start(?:ed|ing)?|begin|begun|launch(?:ed|ing)?|run(?:ning)?|generat(?:e|ed|ing|ion)|complet(?:e|ed|ing)|succeed(?:ed|ing)?|successful|work(?:ed|ing)?|go\s+through|proceed(?:ed|ing)?)\b/i;

/** An inability to start: "unable to start the try-on". */
const UNABLE_TO_START_REPORT = /\b(?:unable|not\s+able)\s+to\s+(?:start|begin|run|launch|generate|complete|succeed|work|go\s+through|proceed)\b/i;

/** An explicit no-try-on-started form: "No try-on was started." */
const NO_TRY_ON_STARTED_REPORT = /\bno\s+(?:try[- ]on|generation|attempt)\s+(?:(?:was|has\s+been|is|were)\s+)?(?:started|begun|run|launched|generated|created|completed|successful)\b/i;

/** Explicit failed/failure wording tied to the try-on, outfit, generation, attempt or request. */
const FAILED_REPORT_PATTERNS: readonly RegExp[] = [
  /\b(?:failed|failure|unsuccessful|unsuccessfully)\b[^]{0,80}?\b(?:try[- ]on|outfit|generation|attempt|request|start|begin|run|launch|generate|complete|succeed|work|proceed)\b/i,
  /\b(?:try[- ]on|outfit|generation|attempt|request)\b[^]{0,80}?\b(?:failed|failure|unsuccessful|unsuccessfully)\b/i,
];

/** A negated failure ("didn't fail", "no failure") is not a failure report. */
const NEGATED_FAILURE = /\b(?:not|never|no|without|didn'?t|doesn'?t|hasn'?t|haven'?t|wasn'?t|isn'?t|couldn'?t)\b[^]{0,30}?\b(?:fail(?:ed|ure)?|unsuccessful)\b/i;

/** The deterministic no-saved-outfit failure, quoted as the public tool error says it. */
const NO_SAVED_OUTFIT_REPORT = /\bno\s+saved\s+outfit\b|\bno\s+outfit\s+(?:saved|to\s+try\s+on)\b/i;

/** Whether this clause affirmatively reports that the try-on did not start or failed. */
function hasAffirmativeNotStartedReport(clause: string): boolean {
  if (hasNonAffirmativeFraming(clause)) return false;
  if (NEGATED_START_REPORT.test(clause) || UNABLE_TO_START_REPORT.test(clause)) return true;
  if (NO_TRY_ON_STARTED_REPORT.test(clause) || NO_SAVED_OUTFIT_REPORT.test(clause)) return true;
  return FAILED_REPORT_PATTERNS.some((pattern) => pattern.test(clause)) && !NEGATED_FAILURE.test(clause);
}

/**
 * Wording that belongs only to a still-pending `start_vto` decision. These are the same
 * clause-level checks the deployed scenes used before the classifier extraction.
 */
const STALE_APPROVAL_COPY: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  {
    label: 'an upcoming Allow / Deny prompt',
    pattern: /\byou(?:['’]ll|\s+will)\s+(?:(?:still|now|again)\s+)?(?:see|get|receive|need)\b[^.!?\n]{0,60}\b(?:allow\s*\/\s*deny|approval|confirmation)\b[^.!?\n]{0,30}\bprompt\b/i,
  },
  {
    label: 'an Allow / Deny prompt described as still to come or still open',
    pattern: /\b(?:allow\s*\/\s*deny|allow\/deny|approval)\s+prompt\b[^.!?\n]{0,40}\b(?:still|yet|to\s+come|coming|ahead|upcoming|pending|forthcoming|next|waiting|open|active|available)\b/i,
  },
  {
    label: 'a request to choose Allow before the try-on can proceed',
    pattern: /\b(?:until|unless|before|without)\s+(?:you\s+)?(?:choose|select|tap|press|click|approve|confirm)\s+(?:the\s+)?(?:allow|approval|yes)\b/i,
  },
  {
    label: 'pre-decision "nothing is generated or charged" wording',
    pattern: /\b(?:nothing|no\s+(?:generation|try[- ]on|charge|credit))\b[^.!?\n]{0,120}\b(?:until|unless|without|before)\b[^.!?\n]{0,80}\b(?:allow|approval|approve|choose|select|confirm|decision)\b/i,
  },
  {
    label: 'the gate policy stated as a future condition',
    pattern: /\b(?:start|begin|run)s?\b[^.!?\n]{0,40}\b(?:only\s+)?(?:after|once|when)\s+(?:you\s+)?(?:choose|select|tap|press|click|approve|confirm|allow)\b/i,
  },
  {
    label: 'the Allow / Deny decision presented as still waiting',
    pattern: /\b(?:waiting|pending)\b[^.!?\n]{0,30}\b(?:for|on)\b[^.!?\n]{0,20}\b(?:your\s+)?(?:approval|decision|allow)\b/i,
  },
  {
    label: 'a request to approve so the try-on will run',
    pattern: /\bjust\s+(?:approve|allow|tap|choose|select)\b[^.!?\n]{0,60}\b(?:will|would)\s+(?:run|start|begin|proceed)\b/i,
  },
  {
    label: 'an instruction to choose Allow',
    pattern: /\b(?:please\s+)?(?:choose|select|tap|press|click)\s+(?:the\s+)?allow\b/i,
  },
];

/** Classify one reply once; every success/denial/failure oracle reads this result. */
export function classifyTryOnApprovalReply(raw: string): TryOnApprovalReplyClassification {
  const normalized = normalizeApprovalReplyText(raw);
  const clauses = clausesOf(normalized);
  const startedClaims: string[] = [];
  const notStartedReports: string[] = [];
  const staleApprovalCopy: StaleApprovalCopyHit[] = [];

  for (const clause of clauses) {
    for (const { label, pattern } of STALE_APPROVAL_COPY) {
      if (pattern.test(clause)) staleApprovalCopy.push({ label, clause });
    }
    if (hasAffirmativeStartClaim(clause)) startedClaims.push(clause);
    if (hasAffirmativeNotStartedReport(clause)) notStartedReports.push(clause);
  }

  return { normalized, clauses, startedClaims, notStartedReports, staleApprovalCopy };
}

/** The affirmative-success oracle: at least one positive, non-hedged started claim. */
export function replyClaimsTryOnStarted(raw: string): boolean {
  return classifyTryOnApprovalReply(raw).startedClaims.length > 0;
}

/** The not-started/failure oracle: an affirmative report and no affirmative started claim. */
export function replyReportsTryOnNotStarted(raw: string): boolean {
  const classification = classifyTryOnApprovalReply(raw);
  return classification.startedClaims.length === 0 && classification.notStartedReports.length > 0;
}
