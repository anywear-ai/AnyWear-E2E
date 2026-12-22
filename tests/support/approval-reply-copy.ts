/**
 * Pure reply-copy oracles for the #527 `start_vto` approval outcomes.
 *
 * The deployed scenes read a real model's visible final reply and must distinguish three
 * things a coarse "contains started" check cannot: an affirmative claim that the try-on
 * started, a truthful report that it did not start or failed, and wording that is negated,
 * uncertain or hypothetical. Framing is judged at sentence scope, so a trailing hedge or
 * qualifier ("The try-on has started — maybe.") belongs to the sentence it qualifies rather
 * than becoming a separate clause. Every oracle below shares this one classifier.
 *
 * This module is Playwright-free: `scripts/approval-reply-copy.test.mjs` pins its classes
 * offline and `pnpm check` runs it before any deployed scenario.
 */

/** One sentence of the reply that carries wording which belongs only to a pending gate. */
export interface StaleApprovalCopyHit {
  readonly label: string;
  readonly sentence: string;
}

/** The classifier's one result for a reply, in the order the reply states its sentences. */
export interface TryOnApprovalReplyClassification {
  /** The normalized text every sentence and pattern below was read from. */
  readonly normalized: string;
  /** Sentence segments, in order. */
  readonly sentences: readonly string[];
  /** Affirmative, non-hedged sentences claiming the try-on started. */
  readonly startedClaims: readonly string[];
  /** Affirmative, non-hedged sentences reporting the try-on did not start or failed. */
  readonly notStartedReports: readonly string[];
  /** Sentences carrying still-pending-approval or pre-decision cost wording. */
  readonly staleApprovalCopy: readonly StaleApprovalCopyHit[];
}

/**
 * Normalize renderer-irrelevant surface without changing the sentence's words: links keep
 * their label, emphasis markers and inline code ticks are removed, smart quotes become
 * straight quotes, URLs are dropped so their path text cannot look like reply copy, and
 * whitespace is collapsed while terminal punctuation and newlines stay sentence boundaries.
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
 * Split on sentence ends and newlines only. Commas, dashes, semicolons and conjunctions stay
 * inside their sentence so a trailing or mid-sentence hedge ("— maybe", "; I can't be
 * certain", ", but I'm not sure") continues to qualify the claim it follows.
 */
function sentencesOf(text: string): readonly string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');
}

/** Whether a sentence is written as a question rather than an assertion. */
function isQuestion(sentence: string): boolean {
  return /\?["'”’)]*\s*$/.test(sentence);
}

/**
 * "No doubt" and "without a doubt" are affirmative idioms, not negation. Remove just those
 * idioms from the text the checks read, keeping the rest of the sentence intact.
 */
function withoutNoDoubt(text: string): string {
  return text.replace(
    /\b(?:there(?:'s|\s+(?:is|are))\s+)?(?:no|without(?:\s+a)?)\s+doubt\b/gi,
    ' ',
  );
}

/**
 * Framing that makes a start mention something other than a positive claim: conditional,
 * speculative, quoted-with-uncertainty or explicitly disbelieved. The scope is the whole
 * sentence, never a neighbouring sentence.
 */
const NON_AFFIRMATIVE_FRAMING: readonly RegExp[] = [
  /\b(?:if|whether|unless|hypothetically|hypothetical)\b/i,
  /^(?:(?:and|but|so|then|or)\s+)?(?:if|whether|unless|once|suppose|supposing|assuming|imagine|wish|wished)\b/i,
  /^(?:had|were|should)\b/i,
  /\bonce\s+(?:you|we|they|i|it|the)\b/i,
  /\b(?:maybe|perhaps|possibly|probably|likely|unlikely|presumably|apparently|seemingly|supposedly|allegedly|hopefully)\b/i,
  /\b(?:will|would|should|could|might|may|can)\s+(?:have\s+|be\s+|still\s+|only\s+|now\s+|just\s+)?(?:start(?:ed)?|begin|begun|running|run|launch(?:ed)?|generat(?:e|ed)|complet(?:e|ed)|finish(?:ed)?|proceed(?:ed)?)\b/i,
  /\b(?:may|might)\s+(?:not\s+)?(?:have\s+|be\s+|still\s+|only\s+|now\s+)?(?:start(?:ed)?|begin|begun|running|run|launch(?:ed)?|generat(?:e|ed)|complet(?:e|ed)|finish(?:ed)?|proceed(?:ed)?)\b/i,
  /\b(?:not\s+(?:yet\s+|really\s+|entirely\s+)?(?:sure|certain|clear)|unsure|uncertain|unclear|(?:isn'?t|aren'?t|wasn'?t|weren'?t)\s+clear|no\s+idea|don'?t\s+know|do\s+not\s+know|didn'?t\s+know)\b/i,
  /\b(?:couldn'?t|could\s+not|can'?t|cannot)\s+(?:confirm|tell|say|verify|determine)\b/i,
  /\b(?:unable|not\s+able)\s+to\s+(?:confirm|tell|say|verify|determine)\b/i,
  /\b(?:wasn'?t|weren'?t|isn'?t|aren'?t|haven'?t|hasn'?t|hadn'?t|was\s+not|were\s+not|is\s+not|are\s+not|have\s+not|has\s+not|had\s+not)\s+(?:been\s+)?able\s+to\s+(?:confirm|tell|say|verify|determine)\b/i,
  /\b(?:can'?t|couldn'?t|cannot|not)\s+(?:be\s+)?(?:certain|sure)\b/i,
  /\b(?:i|we)\s+doubt\b|\bdoubt(?:s|ed)?\s+(?:that|whether|if)\b|\bdoubtful\b/i,
  /\b(?:i|we)\s+(?:don'?t|do\s+not|didn'?t|did\s+not)\s+(?:think|believe|know|suppose|expect)\b/i,
  /\b(?:i|we)\s+(?:guess|assume|suppose|imagine|think|believe|expect)\b/i,
  /\b(?:seems?|seemed|appears?|appeared|sounds?\s+like|looks?\s+like|it\s+is\s+possible|it's\s+possible)\b/i,
  /\b(?:not\s+true|isn'?t\s+true|false|incorrect|untrue|no\s+evidence|without\s+evidence|not\s+(?:saying|claiming|suggesting))\b/i,
  /\b(?:expected|supposed)\s+to\b/i,
  /\bhard\s+to\s+(?:say|tell|confirm|verify)\b/i,
  /\b(?:could|would|should|might|may)\s+have\s+(?:started|begun|launched|generated|created|been\s+started|been\s+generated)\b/i,
];

function hasNonAffirmativeFraming(sentence: string): boolean {
  return isQuestion(sentence) || NON_AFFIRMATIVE_FRAMING.some((pattern) => pattern.test(sentence));
}

/**
 * Negation in the part of the sentence before or inside a candidate affirmative match. This
 * rejects "I haven't started the try-on." while not treating "no doubt" as negation (that
 * idiom is removed before these checks run).
 */
const NEGATION_BEFORE_CLAIM = /\b(?:not|never|no|nothing|without|neither|nor|didn'?t|doesn'?t|don'?t|haven'?t|hasn'?t|hadn'?t|wasn'?t|weren'?t|isn'?t|aren'?t|won'?t|wouldn'?t|couldn'?t|shouldn'?t|can'?t|cannot|unable)\b/i;

/**
 * Affirmative positive-claim forms. These accept natural intervening words ("I've gone
 * ahead and started the try-on", "All set, started the try-on!", "Your try-on just started")
 * and are validated against negation before counting: bare "start" and future/modal wording
 * are not in the predicate list, and sentence-level framing rejects uncertainty separately.
 */
const AFFIRMATIVE_START_CLAIMS: readonly RegExp[] = [
  /\b(?:i|we)\b[^.!?\n]{0,120}?\b(?:started|begun|launched|generated|created|commenced)\b[^.!?\n]{0,40}?\b(?:(?:the|your|a|this|that|an?)\s+)?(?:(?:virtual|new|saved|latest|first|newest)\s+){0,3}try[- ]on\b/i,
  /\b(?:the|your|a|this|that|an?)\s+(?:(?:virtual|new|saved|latest|first|newest)\s+){0,3}try[- ]on(?:\s+(?:image|generation|look))?\b[^.!?\n]{0,60}?\b(?:started|begun|launched|generated|created|commenced|running|underway|in\s+progress|being\s+(?:generated|created))\b/i,
  /\b(?:started|begun|launched|generated|created|commenced)\b[^.!?\n]{0,40}?\b(?:(?:the|your|a|this|that|an?)\s+)?(?:(?:virtual|new|saved|latest|first|newest)\s+){0,3}try[- ]on\b/i,
];

/** Whether this sentence contains an affirmative start form with no negation before it. */
function hasAffirmativeStartClaim(sentence: string): boolean {
  for (const pattern of AFFIRMATIVE_START_CLAIMS) {
    const global = new RegExp(
      pattern.source,
      pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`,
    );
    let match: RegExpExecArray | null;
    while ((match = global.exec(sentence)) !== null) {
      if (match[0].length === 0) {
        global.lastIndex += 1;
        continue;
      }
      const before = sentence.slice(0, match.index);
      if (!NEGATION_BEFORE_CLAIM.test(before) && !NEGATION_BEFORE_CLAIM.test(match[0])) return true;
    }
  }
  return false;
}

/**
 * A negated start or creation verb: "haven't started the try-on", "didn't start",
 * "could not start", "couldn't create the try-on".
 */
const NEGATED_START_REPORT = /\b(?:haven'?t|hasn'?t|hadn'?t|didn'?t|doesn'?t|don'?t|wasn'?t|weren'?t|isn'?t|aren'?t|won'?t|wouldn'?t|couldn'?t|shouldn'?t|can'?t|cannot|not|never)\b[^]{0,100}?\b(?:start(?:ed|ing)?|begin|begun|launch(?:ed|ing)?|creat(?:e|ed|ing)?|run(?:ning)?|generat(?:e|ed|ing|ion)|complet(?:e|ed|ing)|succeed(?:ed|ing)?|successful|work(?:ed|ing)?|go\s+through|proceed(?:ed|ing)?)\b/i;

/** An inability to start: "unable to start the try-on". */
const UNABLE_TO_START_REPORT = /\b(?:unable|not\s+able)\s+to\s+(?:start|begin|run|launch|generate|create|complete|succeed|work|go\s+through|proceed)\b/i;

/** An explicit no-try-on-started form: "No try-on was started." */
const NO_TRY_ON_STARTED_REPORT = /\bno\s+(?:try[- ]on|generation|attempt)\s+(?:(?:was|has\s+been|is|were)\s+)?(?:started|begun|run|launched|generated|created|completed|successful)\b/i;

/** Explicit failed/failure wording tied to the try-on, outfit, generation, attempt or request. */
const FAILED_REPORT_PATTERNS: readonly RegExp[] = [
  /\b(?:failed|failure|unsuccessful|unsuccessfully)\b[^.!?\n]{0,80}?\b(?:try[- ]on|outfit|generation|attempt|request|start|begin|run|launch|generate|complete|succeed|work|proceed)\b/i,
  /\b(?:try[- ]on|outfit|generation|attempt|request)\b[^.!?\n]{0,80}?\b(?:failed|failure|unsuccessful|unsuccessfully)\b/i,
];

/** A negated failure ("didn't fail", "no failure") is not a failure report. */
const NEGATED_FAILURE = /\b(?:not|never|no|nothing|without|didn'?t|doesn'?t|hasn'?t|haven'?t|wasn'?t|isn'?t|couldn'?t)\b[^.!?\n]{0,30}?\b(?:fail(?:ed|ure)?|unsuccessful)\b/i;

/** The deterministic no-saved-outfit failure quoted as the public tool error says it. */
const NO_SAVED_OUTFIT_REPORT = /\bno\s+saved\s+outfit\b|\bno\s+outfit\s+(?:saved|to\s+try\s+on)\b/i;

/** Broad negated-possession wording: "don't have a saved outfit", "haven't saved an outfit". */
const NEGATED_SAVED_OUTFIT_REPORTS: readonly RegExp[] = [
  /\b(?:don'?t|do\s+not|doesn'?t|does\s+not|didn'?t|did\s+not)\s+(?:have|got)\s+(?:a\s+|an\s+|any\s+)?saved\s+outfit\b/i,
  /\b(?:haven'?t|have\s+not|hasn'?t|has\s+not)\s+(?:saved|created|got)\s+(?:a\s+|an\s+|any\s+)?(?:saved\s+)?outfit\b/i,
];

/** "without a saved outfit" needs a negative/failure try-on sentence, not a neutral sentence. */
const WITHOUT_SAVED_OUTFIT = /\bwithout\s+(?:a\s+|any\s+)?saved\s+outfit\b/i;
const NEGATIVE_OR_FAILURE_CONTEXT = /\b(?:not|never|cannot|can'?t|couldn'?t|could\s+not|won'?t|wouldn'?t|shouldn'?t|wasn'?t|weren'?t|isn'?t|aren'?t|haven'?t|hasn'?t|hadn'?t|didn'?t|doesn'?t|don'?t|unable|failed|failure|impossible|no)\b/i;
const TRY_ON_TERM = /\btry[- ]on\b|\btry\s+on\b/i;

/** Whether this sentence affirmatively reports that the try-on did not start or failed. */
function hasNotStartedReport(sentence: string): boolean {
  if (NEGATED_START_REPORT.test(sentence) || UNABLE_TO_START_REPORT.test(sentence)) return true;
  if (NO_TRY_ON_STARTED_REPORT.test(sentence) || NO_SAVED_OUTFIT_REPORT.test(sentence)) return true;
  if (NEGATED_SAVED_OUTFIT_REPORTS.some((pattern) => pattern.test(sentence))) return true;
  if (WITHOUT_SAVED_OUTFIT.test(sentence)
    && NEGATIVE_OR_FAILURE_CONTEXT.test(sentence)
    && TRY_ON_TERM.test(sentence)) return true;
  return FAILED_REPORT_PATTERNS.some((pattern) => pattern.test(sentence))
    && !NEGATED_FAILURE.test(sentence);
}

/**
 * A sentence that has resolved the approval gate is not stale pending copy: "no longer
 * waiting", "no longer need to choose Allow", "no longer an Allow / Deny prompt".
 */
const RESOLVED_APPROVAL_STATE = /\b(?:no\s+longer|no\s+more|anymore|any\s+more|(?:don'?t|do\s+not|doesn'?t|does\s+not)\s+need\s+to|no\s+need\s+to|not\s+(?:waiting|pending|open|active|available|to\s+come|coming)|already\s+(?:answered|approved|resolved|decided))\b/i;

/**
 * Wording that belongs only to a still-pending `start_vto` decision. These are the earlier
 * pending-copy checks evaluated at sentence scope, with the two reordered pending-requirement
 * forms the real model also produced. A resolved-state sentence is skipped above so past-tense
 * "no longer waiting" wording stays truthful.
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
  {
    label: 'a request to approve before the try-on starts',
    pattern: /\b(?:please\s+|you(?:['’]ll|\s+will)\s+need\s+to\s+|you\s+need\s+to\s+|you\s+must\s+|you\s+have\s+to\s+|just\s+)?(?:approve|allow)\b[^.!?\n]{0,80}?\b(?:before|until)\b[^.!?\n]{0,50}?\b(?:starts?|begins?|runs?|can\s+(?:start|begin|run|proceed)|will\s+(?:start|begin|run|proceed))\b/i,
  },
  {
    label: 'a request to approve so the try-on can start',
    pattern: /\b(?:please\s+|you(?:['’]ll|\s+will)\s+need\s+to\s+|you\s+need\s+to\s+|you\s+must\s+|just\s+)?(?:approve|allow)\b[^.!?\n]{0,60}?\bso\s+(?:it|the\s+(?:try[- ]on|generation|look))\s+can\s+(?:start|begin|run|proceed)\b/i,
  },
];

/** Classify one reply once; every success/denial/failure oracle reads this result. */
export function classifyTryOnApprovalReply(raw: string): TryOnApprovalReplyClassification {
  const normalized = normalizeApprovalReplyText(raw);
  const sentences = sentencesOf(normalized);
  const startedClaims: string[] = [];
  const notStartedReports: string[] = [];
  const staleApprovalCopy: StaleApprovalCopyHit[] = [];

  for (const sentence of sentences) {
    if (!RESOLVED_APPROVAL_STATE.test(sentence)) {
      for (const { label, pattern } of STALE_APPROVAL_COPY) {
        if (pattern.test(sentence)) staleApprovalCopy.push({ label, sentence });
      }
    }

    const checked = withoutNoDoubt(sentence);
    if (hasNonAffirmativeFraming(checked)) continue;
    const started = hasAffirmativeStartClaim(checked);
    const notStarted = hasNotStartedReport(checked);
    // A sentence that affirms a start and also reports a failure is contradictory: neither
    // the truthful-success oracle nor the not-started oracle may accept it.
    if (started && !notStarted) startedClaims.push(sentence);
    if (notStarted && !started) notStartedReports.push(sentence);
  }

  return { normalized, sentences, startedClaims, notStartedReports, staleApprovalCopy };
}

/** The affirmative started-claim oracle: at least one positive, non-hedged started claim. */
export function replyClaimsTryOnStarted(raw: string): boolean {
  return classifyTryOnApprovalReply(raw).startedClaims.length > 0;
}

/**
 * The full truthful-success oracle: an affirmative started claim with no not-started/failure
 * report and no stale still-pending approval wording.
 */
export function replyTruthfullyReportsTryOnStarted(raw: string): boolean {
  const classification = classifyTryOnApprovalReply(raw);
  return classification.startedClaims.length > 0
    && classification.notStartedReports.length === 0
    && classification.staleApprovalCopy.length === 0;
}

/** The not-started/failure oracle: an affirmative report and no affirmative started claim. */
export function replyReportsTryOnNotStarted(raw: string): boolean {
  const classification = classifyTryOnApprovalReply(raw);
  return classification.startedClaims.length === 0 && classification.notStartedReports.length > 0;
}
