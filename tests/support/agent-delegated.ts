import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  AgentWireFailure,
  outcomeTypeOf,
  statusOfTerminator,
  subagentFactsOf,
  type AguiEvent,
} from './agent-chat.js';
import {
  assistantMarkdownAsRenderedText,
  normalizeTranscriptWhitespace,
} from './agent-chat.js';
import { imageActivitiesOf, type ImageDescriptor } from './agent-chat-images.js';
import {
  ASSISTANT_CHROME_SELECTOR,
  assistantRootProse,
} from './assistant-root-prose.js';

/**
 * The delegated turn's public evidence (#509) in the summoned Stylist layer.
 *
 * The Client and the Agent stay black boxes. Every fact below is read from one of three
 * published surfaces: the AG-UI events the Agent wrote to the run's journal (also the live
 * stream), the official assistant-ui DOM the summoned layer's Thread renders (through its
 * public `data-slot` hooks and accessible names), and the stored parented tree read. The #517
 * summoned layer now renders the #549 Option A native thread-tree transcript: official Edit
 * and native Reload controls, with the native BranchPicker allowed wherever the runtime sees
 * sibling messages. The retired #528 newest-only Retry and destructive Edit are not expected.
 * The DOM readers here count only the assistant message roots the session transcript actually
 * renders.
 *
 * The focus is the ownership boundary that #509 introduced: one root-owned task call, one
 * attributed child run, one transport-only task result, and a task card whose nested transcript
 * never becomes a top-level assistant reply. Nothing here asserts the deferred Decision-A
 * history facts (full reasoning text, complete internal child trace, rebuilt timing): a public
 * read that does not expose them is never turned into an assertion that they are absent.
 */

export const DELEGATED_TASK_TOOL = 'task';
export const DELEGATED_SCOUT_NAME = 'wardrobe_scout';
export const DELEGATED_SHOW_TOOL = 'show_wardrobe_images';
export const DELEGATED_CARD_LABEL = 'Wardrobe scout';

/** The transient card states a live run can show; they are observed through a DOM observer. */
export const DELEGATED_CARD_STATE_LABELS: Readonly<Record<string, string>> = {
  working: 'Working',
  waiting: 'Waiting for your approval',
  done: 'Done',
  failed: 'Couldn’t finish',
  cancelled: 'Cancelled',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

// ---------------------------------------------------------------------------------------------
// Wire: the root task call, its one child run, and the transport-only task result.
// ---------------------------------------------------------------------------------------------

/** The one root-owned `task` tool call the journal exposes. */
export interface DelegatedTaskCall {
  readonly toolCallId: string;
  /** The model's task arguments, parsed from the one `TOOL_CALL_ARGS` frame. */
  readonly args: Record<string, unknown>;
  readonly start: AguiEvent;
  readonly argsEvent: AguiEvent;
  readonly end: AguiEvent;
}

/** The completed delegated run's own wire facts. */
export interface DelegatedWireFacts extends DelegatedTaskCall {
  readonly childRunId: string;
  readonly subagentStarted: AguiEvent;
  readonly subagentTerminal: AguiEvent;
  readonly taskResult: AguiEvent;
  readonly childText: string;
  readonly childTexts: readonly DelegatedChildText[];
  readonly childReasoningTexts: readonly string[];
  readonly childToolCallIds: readonly string[];
}

/** One `subagentRunId`-stamped event's scope, checked against the one durable child id. */
function childScopeErrors(
  events: readonly AguiEvent[],
  childRunId: string,
): string[] {
  const errors: string[] = [];
  for (const event of events) {
    const scope = event.payload.subagentRunId;
    if (scope !== undefined && scope !== childRunId) {
      errors.push(`${event.type} at seq ${event.seq} carries subagentRunId ${JSON.stringify(scope)} instead of ${childRunId}`);
    }
  }
  return errors;
}

/**
 * The one root-owned `task` call: exactly one START, ARGS and END for one canonical id.
 *
 * The task call is root-owned, so none of its three frames may carry `subagentRunId`.
 * Its `TOOL_CALL_ARGS` is one complete JSON value naming the declared specialist.
 */
export function rootTaskCallOf(events: readonly AguiEvent[], where: string): DelegatedTaskCall {
  const starts = events.filter((event) => (
    event.type === 'TOOL_CALL_START' && event.payload.toolCallName === DELEGATED_TASK_TOOL
  ));
  expect(starts, `${where}: exactly one root task TOOL_CALL_START is emitted`).toHaveLength(1);
  const [start] = starts;
  const toolCallId = textOf(start.payload.toolCallId);
  if (toolCallId === undefined) {
    throw new AgentWireFailure(`${where}: the task TOOL_CALL_START at seq ${start.seq} carries no toolCallId`);
  }
  const argsEvents = events.filter((event) => (
    event.type === 'TOOL_CALL_ARGS' && event.payload.toolCallId === toolCallId
  ));
  expect(argsEvents, `${where}: the task call has exactly one TOOL_CALL_ARGS frame`).toHaveLength(1);
  const endEvents = events.filter((event) => (
    event.type === 'TOOL_CALL_END' && event.payload.toolCallId === toolCallId
  ));
  expect(endEvents, `${where}: the task call has exactly one TOOL_CALL_END frame`).toHaveLength(1);
  const [argsEvent] = argsEvents;
  const [endEvent] = endEvents;
  for (const frame of [start, argsEvent, endEvent]) {
    expect(
      frame.payload.subagentRunId,
      `${where}: the root task ${frame.type} at seq ${frame.seq} must not carry subagentRunId`,
    ).toBeUndefined();
  }
  expect(
    [start.seq, argsEvent.seq, endEvent.seq],
    `${where}: the task call order is START -> ARGS -> END`,
  ).toEqual([start.seq, argsEvent.seq, endEvent.seq].slice().sort((left, right) => left - right));
  const delta = argsEvent.payload.delta;
  if (typeof delta !== 'string') {
    throw new AgentWireFailure(`${where}: the task TOOL_CALL_ARGS at seq ${argsEvent.seq} carries no string delta`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(delta);
  } catch (error) {
    throw new AgentWireFailure(`${where}: the task TOOL_CALL_ARGS is not one JSON value: ${delta.slice(0, 200)} (${String(error)})`);
  }
  if (!isRecord(parsed)) {
    throw new AgentWireFailure(`${where}: the task tool arguments are not a JSON object`);
  }
  expect(parsed.subagent_type, `${where}: the task call delegates to the declared wardrobe specialist`)
    .toBe(DELEGATED_SCOUT_NAME);
  return { toolCallId, args: parsed, start, argsEvent, end: endEvent };
}

/** The child's streamed text, concatenated per message in first-seen order. */
function scopedTexts(
  events: readonly AguiEvent[],
  scope: 'root' | 'child',
  childRunId: string | undefined,
): { readonly raw: string; readonly texts: readonly string[]; readonly reasoning: readonly string[] } {
  const isScoped = (event: AguiEvent): boolean => (
    scope === 'root' ? event.payload.subagentRunId === undefined : event.payload.subagentRunId === childRunId
  );
  const order: string[] = [];
  const byId = new Map<string, string>();
  for (const event of events) {
    if (event.type !== 'TEXT_MESSAGE_START' || !isScoped(event)) continue;
    const id = textOf(event.payload.messageId);
    if (id === undefined || byId.has(id)) continue;
    byId.set(id, '');
    order.push(id);
  }
  for (const event of events) {
    if (event.type !== 'TEXT_MESSAGE_CONTENT' || !isScoped(event)) continue;
    const id = textOf(event.payload.messageId);
    const delta = event.payload.delta;
    if (id === undefined || typeof delta !== 'string' || !byId.has(id)) continue;
    byId.set(id, `${byId.get(id) ?? ''}${delta}`);
  }
  const texts = order.map((id) => byId.get(id) ?? '').filter((text) => text.length > 0);
  const reasoningOrder: string[] = [];
  const reasoningById = new Map<string, string>();
  for (const event of events) {
    if (event.type !== 'REASONING_MESSAGE_START' || !isScoped(event)) continue;
    const id = textOf(event.payload.messageId);
    if (id === undefined || reasoningById.has(id)) continue;
    reasoningById.set(id, '');
    reasoningOrder.push(id);
  }
  for (const event of events) {
    if (event.type !== 'REASONING_MESSAGE_CONTENT' || !isScoped(event)) continue;
    const id = textOf(event.payload.messageId);
    const delta = event.payload.delta;
    if (id === undefined || typeof delta !== 'string' || !reasoningById.has(id)) continue;
    reasoningById.set(id, `${reasoningById.get(id) ?? ''}${delta}`);
  }
  const reasoning = reasoningOrder
    .map((id) => reasoningById.get(id) ?? '')
    .filter((text) => text.length > 0);
  return { raw: texts.join(''), texts, reasoning };
}

/**
 * The delegated reply's rendered root text, computed from the root-scoped `TEXT_MESSAGE_CONTENT`
 * frames exactly as the live reply joins them: one rendered markdown block per root message id,
 * joined by a space.
 */
export function delegatedRootReplyText(events: readonly AguiEvent[]): string {
  const root = scopedTexts(events, 'root', undefined);
  const rendered = root.texts.map((text) => assistantMarkdownAsRenderedText(text)).filter((text) => text.length > 0);
  return normalizeTranscriptWhitespace(rendered.join(' '));
}

/** A child-attributed text message the stream exposed, and its rendered (DOM-equivalent) form. */
export interface DelegatedChildText {
  readonly raw: string;
  readonly rendered: string;
}

/**
 * Assert the normal completed delegation contract over the whole run journal and return the
 * facts the DOM assertions are scoped by.
 *
 * The order is the required `task START -> ARGS -> END -> SUBAGENT_STARTED -> child events ->
 * SUBAGENT_FINISHED|SUBAGENT_ERROR -> task TOOL_CALL_RESULT`, every child-scoped frame carries
 * the durable child id, and the one task result is the transport-only `"null"` with no
 * `subagentRunId` (never the child's final text).
 */
export function expectCompletedDelegatedWire(events: readonly AguiEvent[], where: string): DelegatedWireFacts {
  const taskCall = rootTaskCallOf(events, where);
  const facts = subagentFactsOf(events);
  const starts = facts.filter((fact) => fact.type === 'SUBAGENT_STARTED');
  expect(starts, `${where}: the task spawns exactly one wardrobe specialist`).toHaveLength(1);
  const closed = facts.filter((fact) => fact.type !== 'SUBAGENT_STARTED');
  expect(closed, `${where}: the one delegated child closes exactly once`).toHaveLength(1);
  expect(
    ['SUBAGENT_FINISHED', 'SUBAGENT_ERROR'],
    `${where}: the child terminal event is a finish or an error`,
  ).toContain(closed[0].type);
  const startedEvent = events.find((event) => event.type === 'SUBAGENT_STARTED');
  const terminalEvent = events.find((event) => (
    event.type === closed[0].type && event.payload.subagentRunId === closed[0].subagentRunId
  ));
  if (startedEvent === undefined || terminalEvent === undefined) {
    throw new AgentWireFailure(`${where}: the SUBAGENT_STARTED/terminal pair could not be located in the journal`);
  }
  expect(starts[0].name, `${where}: the spawned subagent is wardrobe_scout`).toBe(DELEGATED_SCOUT_NAME);
  expect(
    startedEvent.payload.parentToolCallId,
    `${where}: SUBAGENT_STARTED.parentToolCallId equals the canonical root task call id`,
  ).toBe(taskCall.toolCallId);
  const childRunId = starts[0].subagentRunId;
  expect(childRunId, `${where}: the durable child id is non-empty`).not.toBe('');
  expect(
    childScopeErrors(events, childRunId),
    `${where}: every child-attributed event carries the one durable subagentRunId`,
  ).toEqual([]);

  const results = events.filter((event) => (
    event.type === 'TOOL_CALL_RESULT' && event.payload.toolCallId === taskCall.toolCallId
  ));
  expect(results, `${where}: the completed task records exactly one TOOL_CALL_RESULT`).toHaveLength(1);
  const [taskResult] = results;
  expect(taskResult.payload.subagentRunId, `${where}: the task result is root-owned (no subagentRunId)`).toBeUndefined();
  expect(taskResult.payload.content, `${where}: the task result is transport-only content "null"`).toBe('null');
  expect(
    taskResult.seq,
    `${where}: the task result is committed only after the child's terminal SUBAGENT_* fact`,
  ).toBeGreaterThan(terminalEvent.seq);
  expect(
    taskResult.seq,
    `${where}: no task result exists before the task call closes`,
  ).toBeGreaterThan(taskCall.end.seq);
  expect(startedEvent.seq, `${where}: SUBAGENT_STARTED follows the task END`).toBeGreaterThan(taskCall.end.seq);

  const childScoped = events.filter((event) => (
    event.payload.subagentRunId === childRunId && !event.type.startsWith('SUBAGENT_')
  ));
  expect(childScoped.length, `${where}: the child actually emitted attributed events`).toBeGreaterThan(0);
  for (const event of childScoped) {
    expect(event.seq, `${where}: a child event runs after SUBAGENT_STARTED`).toBeGreaterThan(startedEvent.seq);
    expect(event.seq, `${where}: a child event runs before the child terminal fact`).toBeLessThan(terminalEvent.seq);
  }

  const childText = scopedTexts(events, 'child', childRunId);
  expect(childText.texts.length, `${where}: the child's answer text is attributed to its subagentRunId`).toBeGreaterThan(0);
  const childMessageIds = new Set(events.filter((event) => (
    event.type === 'TEXT_MESSAGE_START' && event.payload.subagentRunId === childRunId
  )).map((event) => textOf(event.payload.messageId)).filter((id): id is string => id !== undefined));
  for (const event of events) {
    if (event.type !== 'TEXT_MESSAGE_START' && event.type !== 'TEXT_MESSAGE_CONTENT' && event.type !== 'TEXT_MESSAGE_END') continue;
    const messageId = textOf(event.payload.messageId);
    if (messageId !== undefined && childMessageIds.has(messageId)) {
      expect(
        event.payload.subagentRunId,
        `${where}: the child text frame ${event.type} at seq ${event.seq} carries the child's subagentRunId`,
      ).toBe(childRunId);
    }
  }

  const childToolCallIds = events.filter((event) => (
    event.type === 'TOOL_CALL_START'
    && event.payload.subagentRunId === childRunId
    && event.payload.toolCallName !== DELEGATED_TASK_TOOL
  )).map((event) => textOf(event.payload.toolCallId)).filter((id): id is string => id !== undefined);
  expect(childToolCallIds.length, `${where}: the child's own tool calls are attributed to its subagentRunId`).toBeGreaterThan(0);
  for (const toolCallId of new Set(childToolCallIds)) {
    const frames = events.filter((event) => (
      (event.type === 'TOOL_CALL_START' || event.type === 'TOOL_CALL_ARGS'
        || event.type === 'TOOL_CALL_END' || event.type === 'TOOL_CALL_RESULT')
      && event.payload.toolCallId === toolCallId
    ));
    expect(frames.length, `${where}: the child tool call ${toolCallId} has its own frames`).toBeGreaterThanOrEqual(3);
    for (const frame of frames) {
      expect(
        frame.payload.subagentRunId,
        `${where}: the child tool frame ${frame.type} at seq ${frame.seq} carries the child's subagentRunId`,
      ).toBe(childRunId);
    }
  }

  for (const event of events) {
    if (!event.type.startsWith('REASONING_')) continue;
    if (event.payload.subagentRunId !== undefined) {
      expect(event.payload.subagentRunId, `${where}: child reasoning carries the child's subagentRunId`).toBe(childRunId);
    }
  }

  for (const event of events) {
    if (event.type !== 'ACTIVITY_SNAPSHOT' || event.payload.activityType !== 'anywear.image') continue;
    expect(
      event.payload.subagentRunId,
      `${where}: the root image activity at seq ${event.seq} is root-owned (no subagentRunId)`,
    ).toBeUndefined();
  }

  const childTexts: DelegatedChildText[] = childText.texts.map((raw) => ({
    raw,
    rendered: assistantMarkdownAsRenderedText(raw),
  }));
  return {
    ...taskCall,
    childRunId,
    subagentStarted: startedEvent,
    subagentTerminal: terminalEvent,
    taskResult,
    childText: childText.raw,
    childTexts,
    childReasoningTexts: childText.reasoning,
    childToolCallIds: [...new Set(childToolCallIds)],
  };
}

/** The one root `show_wardrobe_images` call and the root-owned image activity it produced. */
export interface RootWardrobeImages {
  readonly toolCallId: string;
  readonly images: readonly ImageDescriptor[];
  readonly result: AguiEvent;
  readonly activity: AguiEvent;
}

/**
 * Assert the root-owned `show_wardrobe_images` call/result and its `anywear.image` activity.
 *
 * A delegated turn may carry the call on the root only: none of its tool frames, the result or
 * the activity may carry `subagentRunId`, and the child's tool frames must not name
 * `show_wardrobe_images`. The activity descriptors are the result's images, refs-only.
 */
export function expectRootWardrobeImages(
  events: readonly AguiEvent[],
  where: string,
  expected: { readonly itemId: string; readonly imageId: string; readonly name: string },
): RootWardrobeImages {
  const starts = events.filter((event) => (
    event.type === 'TOOL_CALL_START' && event.payload.toolCallName === DELEGATED_SHOW_TOOL
  ));
  expect(starts, `${where}: the root calls show_wardrobe_images once`).toHaveLength(1);
  const start = starts[0];
  const toolCallId = textOf(start.payload.toolCallId);
  if (toolCallId === undefined) {
    throw new AgentWireFailure(`${where}: the show_wardrobe_images TOOL_CALL_START at seq ${start.seq} carries no toolCallId`);
  }
  const frames = events.filter((event) => (
    (event.type === 'TOOL_CALL_START' || event.type === 'TOOL_CALL_ARGS'
      || event.type === 'TOOL_CALL_END' || event.type === 'TOOL_CALL_RESULT')
    && event.payload.toolCallId === toolCallId
  ));
  expect(
    frames.map((event) => event.type).filter((type) => type !== 'TOOL_CALL_RESULT'),
    `${where}: show_wardrobe_images has one START/ARGS/END`,
  ).toEqual(['TOOL_CALL_START', 'TOOL_CALL_ARGS', 'TOOL_CALL_END']);
  for (const frame of frames) {
    expect(frame.payload.subagentRunId, `${where}: show_wardrobe_images is root-only (no subagentRunId)`).toBeUndefined();
  }
  const results = frames.filter((event) => event.type === 'TOOL_CALL_RESULT');
  expect(results, `${where}: show_wardrobe_images returns one tool result`).toHaveLength(1);
  const [result] = results;
  const content = result.payload.content;
  if (typeof content !== 'string') {
    throw new AgentWireFailure(`${where}: the show_wardrobe_images result carries no JSON content string`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new AgentWireFailure(`${where}: the show_wardrobe_images result is not JSON (${String(error)})`);
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.images)) {
    throw new AgentWireFailure(`${where}: the show_wardrobe_images result carries no images array`);
  }
  const images: ImageDescriptor[] = [];
  for (const raw of parsed.images) {
    if (!isRecord(raw)) continue;
    const imageId = textOf(raw.imageId);
    const itemId = textOf(raw.itemId);
    const name = raw.name;
    if (imageId === undefined || itemId === undefined || typeof name !== 'string') continue;
    images.push({ imageId, itemId, name });
  }
  expect(images, `${where}: the show_wardrobe_images result names the attempt's own item, image and caption`)
    .toEqual(expect.arrayContaining([{ imageId: expected.imageId, itemId: expected.itemId, name: expected.name }]));
  expect(
    images.some((image) => image.imageId === expected.imageId),
    `${where}: the show result carries the image the root asked for`,
  ).toBe(true);

  const activities = imageActivitiesOf(events, where);
  expect(activities, `${where}: the root show call emits one anywear.image activity`).toHaveLength(1);
  expect(activities[0].descriptors, `${where}: the image activity carries the show result's descriptors`)
    .toEqual(expect.arrayContaining([{ imageId: expected.imageId, itemId: expected.itemId, name: expected.name }]));
  const activityEvent = events.find((event) => (
    event.type === 'ACTIVITY_SNAPSHOT' && event.payload.activityType === 'anywear.image'
  ));
  if (activityEvent === undefined) {
    throw new AgentWireFailure(`${where}: the anywear.image activity could not be located in the journal`);
  }
  expect(activityEvent.payload.subagentRunId, `${where}: the anywear.image activity is root-owned (no subagentRunId)`)
    .toBeUndefined();
  return { toolCallId, images, result, activity: activityEvent };
}

/**
 * Assert an explicit Stop/cancel with an active delegated card left only the authoritative
 * root terminal `RUN_FINISHED` outcome `cancelled`, with no error and no fabricated child
 * terminal outcome or task result after the cancellation boundary. Cancellation may land
 * before the delegated task call or its child exists, so neither is required; when a complete
 * task call predates cancellation its root structure is still checked.
 *
 * A lawful child `SUBAGENT_FINISHED`/`SUBAGENT_ERROR` or transport-only task result that
 * predates the Stop is preserved: once the child has already finished, cancellation may still
 * settle the root, and that earlier terminal is not fabricated. The cancelled root terminator
 * is the boundary: nothing may follow it, and no child terminal or task result may appear after
 * it. A child terminal that claims `cancelled` is rejected wherever it appears.
 */
export function expectCancelledDelegatedWire(events: readonly AguiEvent[], where: string): DelegatedTaskCall | undefined {
  const taskStarts = events.filter((event) => (
    event.type === 'TOOL_CALL_START' && event.payload.toolCallName === DELEGATED_TASK_TOOL
  ));
  expect(taskStarts.length, `${where}: cancellation emits at most one root task TOOL_CALL_START`)
    .toBeLessThanOrEqual(1);
  const taskToolCallId = taskStarts.length === 0 ? undefined : textOf(taskStarts[0].payload.toolCallId);
  if (taskStarts.length === 1 && taskToolCallId === undefined) {
    throw new AgentWireFailure(`${where}: the task TOOL_CALL_START at seq ${taskStarts[0].seq} carries no toolCallId`);
  }
  const taskArgsCount = taskToolCallId === undefined ? 0 : events.filter((event) => (
    event.type === 'TOOL_CALL_ARGS' && event.payload.toolCallId === taskToolCallId
  )).length;
  const taskEndCount = taskToolCallId === undefined ? 0 : events.filter((event) => (
    event.type === 'TOOL_CALL_END' && event.payload.toolCallId === taskToolCallId
  )).length;
  expect(taskArgsCount, `${where}: cancellation emits at most one task TOOL_CALL_ARGS`).toBeLessThanOrEqual(1);
  expect(taskEndCount, `${where}: cancellation emits at most one task TOOL_CALL_END`).toBeLessThanOrEqual(1);
  const taskCall = taskStarts.length === 1 && taskArgsCount === 1 && taskEndCount === 1
    ? rootTaskCallOf(events, where)
    : undefined;
  if (taskCall === undefined) {
    expect(events.filter((event) => event.type.startsWith('SUBAGENT_')), `${where}: no child may be reported before a complete delegated task call`)
      .toEqual([]);
  }
  expect(
    events.filter((event) => event.type === 'RUN_ERROR'),
    `${where}: cancellation is not a failure (no RUN_ERROR)`,
  ).toEqual([]);
  const last = events[events.length - 1];
  expect(last.type, `${where}: the cancelled invocation ends with its root RUN_FINISHED`).toBe('RUN_FINISHED');
  expect(outcomeTypeOf(last), `${where}: the root terminal outcome is cancelled`).toBe('cancelled');
  expect(statusOfTerminator(last), `${where}: the root terminator status is cancelled`).toBe('cancelled');
  expect(
    events.filter((event) => event.type === 'RUN_FINISHED' || event.type === 'RUN_ERROR'),
    `${where}: the cancelled invocation has exactly one terminator`,
  ).toHaveLength(1);
  // The cancelled root RUN_FINISHED is the cancellation boundary: nothing follows it, so no
  // child terminal or task result can be added after the cancellation. A lawful child terminal
  // or task result committed before the Stop is kept as the journal's own history.
  const afterBoundary = events.filter((event) => event.seq > last.seq);
  expect(afterBoundary, `${where}: no event may follow the cancelled root terminator`).toEqual([]);
  expect(
    afterBoundary.filter((event) => event.type === 'SUBAGENT_FINISHED' || event.type === 'SUBAGENT_ERROR'),
    `${where}: no SUBAGENT_FINISHED/SUBAGENT_ERROR may be fabricated after the cancellation boundary`,
  ).toEqual([]);
  expect(
    afterBoundary.filter((event) => (
      event.type === 'TOOL_CALL_RESULT' && event.payload.toolCallId === taskToolCallId
    )),
    `${where}: no task TOOL_CALL_RESULT may be fabricated after the cancellation boundary`,
  ).toEqual([]);
  const cancelledLabelledChildTerminals = events.filter((event) => {
    if (event.type !== 'SUBAGENT_FINISHED' && event.type !== 'SUBAGENT_ERROR') return false;
    const outcome = isRecord(event.payload.outcome) ? event.payload.outcome : undefined;
    const anywear = isRecord(event.payload.metadata) && isRecord(event.payload.metadata.anywear)
      ? event.payload.metadata.anywear
      : undefined;
    return outcome?.type === 'cancelled' || anywear?.status === 'cancelled';
  });
  expect(
    cancelledLabelledChildTerminals,
    `${where}: cancellation invents no SUBAGENT_FINISHED/SUBAGENT_ERROR claiming a cancelled outcome`,
  ).toEqual([]);
  return taskCall;
}

// ---------------------------------------------------------------------------------------------
// Official assistant-ui DOM: root replies, task cards, and the live state observer.
// ---------------------------------------------------------------------------------------------

/** One task card's visible, accessibility-relevant state, read from the official DOM slots. */
export interface TaskCardSnapshot {
  readonly state: string | null;
  readonly cardText: string;
  readonly headerText: string;
  readonly expanded: string | null;
  readonly headerDisabled: boolean;
  readonly transcriptText: string;
  readonly transcriptMessages: number;
  readonly elapsed: string | null;
  readonly actionText: string;
  readonly actionButtons: readonly string[];
  readonly allButtons: readonly string[];
  readonly toolLabels: readonly string[];
  readonly reasoningTexts: readonly string[];
  readonly statusTexts: readonly string[];
}

/** One rendered figure on the root reply's image activity. */
export interface RootReplyFigure {
  readonly imageId: string;
  readonly caption: string | null;
  readonly loaded: boolean;
  readonly unavailable: boolean;
}

/** One top-level assistant reply: root text, its task card(s), action bar and images. */
export interface RootReplySnapshot {
  readonly text: string;
  readonly tasks: readonly TaskCardSnapshot[];
  readonly copyButtons: number;
  /** Official native Reload (regenerate) controls in the assistant action bar. */
  readonly reloadButtons: number;
  readonly moreButtons: number;
  readonly imageIds: readonly string[];
  readonly figures: readonly RootReplyFigure[];
  /** Document-order tokens of root text, task cards and root images (`text` / `task` / `image`). */
  readonly order: readonly string[];
  readonly rootReasoningTexts: readonly string[];
}

/**
 * Read the rendered top-level assistant replies, in DOM order, from the official assistant-ui
 * roots. Root text excludes anything inside the task card (its nested transcript, its tool
 * fallbacks) and the reasoning disclosures, so a leaked child answer or a reasoning block can
 * never satisfy the root-reply text assertion.
 *
 * Only `aui_assistant-message-root` assistant messages are read. In the #517/#528 summoned layer
 * that includes the live, parked and settled replies; the
 * delivered #508 I+B one-slot pending marker (`aui_assistant-message-pending`) is not rendered
 * by that composition and is excluded from every count, text, task and image field here.
 */
export async function renderedRootReplies(page: Page): Promise<readonly RootReplySnapshot[]> {
  const snapshots = await page.evaluate((chromeSelector) => {
    const normalize = (value: string): string => value
      .replace(/\u00a0/g, ' ')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n+/g, ' ')
      .trim();
    const chromeSlotOf = (node: Element): string | null => (
      node.closest(chromeSelector)?.getAttribute('data-slot') ?? null
    );
    const isRootText = (node: Element): boolean => chromeSlotOf(node) === null;
    const buttonName = (button: Element): string => (
      button.getAttribute('aria-label') ?? button.textContent ?? ''
    ).replace(/\s+/g, ' ').trim();
    const roots = Array.from(document.querySelectorAll(
      '[data-slot="aui_assistant-message-root"][data-role="assistant"]',
    ));
    return roots.map((root) => {
      const content = root.querySelector('[data-slot="aui_assistant-message-content"]');
      const markdown = content === null
        ? []
        : Array.from(content.querySelectorAll('.aui-md')).map((node) => ({
          text: node instanceof HTMLElement ? node.innerText : (node.textContent ?? ''),
          chromeSlot: chromeSlotOf(node),
        }));
      const tasks = Array.from(root.querySelectorAll('[data-slot="stylist-task"]')).map((task) => {
        const card = task.querySelector('[data-slot="task-card"]');
        const button = card === null ? null : card.querySelector(':scope > button');
        const transcript = card === null ? null : card.querySelector('[data-slot="task-card-transcript"]');
        const action = card === null ? null : card.querySelector('[data-slot="task-card-actions"]');
        const labelsOf = (node: Element | null): string[] => node === null
          ? []
          : Array.from(node.querySelectorAll('button')).map(buttonName);
        const buttonText = (button?.textContent ?? '').replace(/\s+/g, ' ').trim();
        const elapsedMatch = /(?:^|\s)((?:\d+)s|(?:\d+)m (?:\d+)s)(?:\s|$)/.exec(buttonText);
        return {
          state: card?.getAttribute('data-state') ?? null,
          cardText: (card?.textContent ?? '').replace(/\s+/g, ' ').trim(),
          headerText: buttonText,
          expanded: button?.getAttribute('aria-expanded') ?? null,
          headerDisabled: button instanceof HTMLButtonElement ? button.disabled : false,
          transcriptText: transcript === null ? '' : normalize((transcript as HTMLElement).innerText),
          transcriptMessages: task.querySelectorAll('[data-slot="aui_task-transcript-message"]').length,
          elapsed: elapsedMatch === null ? null : elapsedMatch[1],
          actionText: action === null ? '' : normalize((action as HTMLElement).innerText),
          actionButtons: labelsOf(action),
          allButtons: labelsOf(card),
          toolLabels: Array.from(task.querySelectorAll('[data-slot="tool-fallback-trigger-label"]'))
            .map((node) => (node.textContent ?? '').trim()),
          reasoningTexts: Array.from(task.querySelectorAll('[data-slot="reasoning-root"]'))
            .map((node) => normalize((node as HTMLElement).innerText)),
          statusTexts: Array.from(task.querySelectorAll('[role="status"]'))
            .map((node) => (node.textContent ?? '').trim()),
        };
      });
      const figures = Array.from(root.querySelectorAll('[data-slot="anywear-image-item"]'))
        .filter((node) => node.closest('[data-slot="stylist-task"]') === null)
        .map((node) => {
          const img = node.querySelector('img');
          return {
            imageId: node.getAttribute('data-image-id') ?? '',
            caption: node.querySelector('figcaption')?.textContent?.trim() ?? null,
            loaded: img !== null && img.complete && img.naturalWidth > 0,
            unavailable: node.querySelector('[data-slot="anywear-image-unavailable"]') !== null,
          };
        });
      const order: string[] = [];
      if (content !== null) {
        const nodes = Array.from(content.querySelectorAll(
          '.aui-md, [data-slot="stylist-task"], [data-slot="anywear-image-item"]',
        ));
        for (const node of nodes) {
          if (node.matches('[data-slot="stylist-task"]')) {
            if (node.parentElement?.closest('[data-slot="stylist-task"]') === null) order.push('task');
            continue;
          }
          if (node.matches('[data-slot="anywear-image-item"]')) {
            if (node.closest('[data-slot="stylist-task"]') === null) order.push('image');
            continue;
          }
          if (isRootText(node)) order.push('text');
        }
      }
      const rootReasoningTexts = Array.from(root.querySelectorAll('[data-slot="reasoning-root"]'))
        .filter((node) => node.closest('[data-slot="stylist-task"]') === null)
        .map((node) => normalize((node as HTMLElement).innerText));
      const buttons = Array.from(root.querySelectorAll('button')).map(buttonName);
      const actionBar = root.querySelector('.aui-assistant-action-bar-root');
      const actionButtonNames = actionBar === null
        ? []
        : Array.from(actionBar.querySelectorAll('button')).map(buttonName);
      return {
        rootProseNodes: markdown,
        tasks,
        copyButtons: buttons.filter((name) => name === 'Copy').length,
        reloadButtons: actionButtonNames.filter((name) => name === 'Reload').length,
        moreButtons: buttons.filter((name) => name === 'More').length,
        imageIds: figures.map((figure) => figure.imageId),
        figures,
        order,
        rootReasoningTexts,
      };
    });
  }, ASSISTANT_CHROME_SELECTOR);
  return snapshots.map(({ rootProseNodes, ...snapshot }) => ({
    ...snapshot,
    text: assistantRootProse(rootProseNodes),
  }));
}

/** The committed top-level assistant reply count (`aui_assistant-message-root` only). */
export async function renderedTopLevelReplyCount(page: Page): Promise<number> {
  return await page.locator('[data-slot="aui_assistant-message-root"][data-role="assistant"]').count();
}

/** The live task-card containers in DOM order (each owns one official TaskCard). */
export function delegatedTaskCards(page: Page): Locator {
  return page.locator('[data-slot="stylist-task"]');
}

/** One top-level assistant reply root by DOM index. */
export function assistantReplyRoot(page: Page, replyIndex: number): Locator {
  return page.locator('[data-slot="aui_assistant-message-root"][data-role="assistant"]').nth(replyIndex);
}

/** The first official TaskCard inside one top-level reply (the reply at `replyIndex`). */
export function delegatedTaskCard(page: Page, replyIndex = 0): Locator {
  return assistantReplyRoot(page, replyIndex).locator('[data-slot="stylist-task"]').first()
    .locator('[data-slot="task-card"]');
}

/** The official TaskCard disclosure header button (starts collapsed, carries aria-expanded). */
export function delegatedTaskCardHeader(page: Page, replyIndex = 0): Locator {
  return delegatedTaskCard(page, replyIndex).locator(':scope > button');
}

/**
 * Install an in-page MutationObserver recording each state a task card enters (and its text)
 * until the page reloads. The card's state text is transient for "Working" and "Cancelled";
 * the observer observes the visible state rather than sampling it and racing the layout.
 */
export async function observeTaskCardStates(page: Page): Promise<void> {
  await page.evaluate(() => {
    const holder = window as unknown as {
      __anywearE2ETaskStates?: Array<{ state: string; text: string }>;
      __anywearE2ETaskObserver?: MutationObserver;
    };
    holder.__anywearE2ETaskStates = [];
    holder.__anywearE2ETaskObserver?.disconnect();
    const record = (): void => {
      const states = holder.__anywearE2ETaskStates;
      if (states === undefined) return;
      const last = states[states.length - 1];
      for (const card of Array.from(document.querySelectorAll('[data-slot="task-card"]'))) {
        const state = card.getAttribute('data-state') ?? '';
        const text = (card.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (last !== undefined && last.state === state) continue;
        if (states.some((entry) => entry.state === state && entry.text === text)) continue;
        states.push({ state, text });
      }
    };
    const observer = new MutationObserver(record);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-state'],
    });
    holder.__anywearE2ETaskObserver = observer;
    record();
  });
}

/** The states the in-page observer saw, in order. */
export async function observedTaskCardStates(
  page: Page,
): Promise<readonly { readonly state: string; readonly text: string }[]> {
  return await page.evaluate(() => {
    const holder = window as unknown as {
      __anywearE2ETaskStates?: Array<{ state: string; text: string }>;
    };
    return holder.__anywearE2ETaskStates ?? [];
  });
}

/** The rendered assistant text of one history run, joined per entry the same way the UI joins them. */
export function historyReplyText(
  history: { readonly entries: readonly { readonly runId: string; readonly message: Record<string, unknown> }[] },
  runId: string,
): string {
  const rendered: string[] = [];
  for (const entry of history.entries) {
    if (entry.runId !== runId) continue;
    if (entry.message.role !== 'assistant') continue;
    if (typeof entry.message.content !== 'string') continue;
    const text = assistantMarkdownAsRenderedText(entry.message.content);
    if (text.length > 0) rendered.push(text);
  }
  return normalizeTranscriptWhitespace(rendered.join(' '));
}

/** The history image-activity descriptors of one run (all activity entries, in history order). */
export function historyDescriptorsOf(
  history: { readonly entries: readonly { readonly runId: string; readonly message: Record<string, unknown> }[] },
  runId: string,
  activityOf: (entry: { readonly runId: string; readonly message: Record<string, unknown> }) => { readonly descriptors: readonly ImageDescriptor[] } | undefined,
): readonly ImageDescriptor[] {
  const descriptors: ImageDescriptor[] = [];
  for (const entry of history.entries) {
    if (entry.runId !== runId) continue;
    const activity = activityOf(entry);
    if (activity !== undefined) descriptors.push(...activity.descriptors);
  }
  return descriptors;
}
