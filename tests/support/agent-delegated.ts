import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
  AgentWireFailure,
  interruptsOf,
  outcomeTypeOf,
  snapshotMessagesOf,
  statusOfTerminator,
  subagentFactsOf,
  type AguiEvent,
  type WireInterrupt,
} from './agent-chat.js';
import {
  assistantMarkdownAsRenderedText,
  normalizeTranscriptWhitespace,
} from './agent-chat.js';
import { imageActivitiesOf, type ImageDescriptor } from './agent-chat-images.js';

/**
 * The delegated `/stylist` turn's public evidence (#509).
 *
 * The Client and the Agent stay black boxes. Every fact below is read from one of three
 * published surfaces: the AG-UI events the Agent wrote to the run's journal (also the live
 * stream), the official assistant-ui DOM the deployed `/stylist` Thread renders (through its
 * public `data-slot` hooks and accessible names), and the native browser download the official
 * `ExportMarkdown` action produces.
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
export const DELEGATED_GATE_TOOL = 'start_vto';
export const DELEGATED_CARD_LABEL = 'Wardrobe scout';
export const DELEGATED_GATE_PROMPT = `approval required for ${DELEGATED_GATE_TOOL}`;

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

/** The parked child-gate wire facts one delegated approval turn exposes. */
export interface ParkedChildGateWire extends DelegatedTaskCall {
  readonly childRunId: string;
  readonly gateToolCallId: string;
  readonly interrupts: readonly WireInterrupt[];
  readonly snapshot: AguiEvent;
}

/**
 * Assert the parked child-gate wire contract: the task call exists with no result, one child
 * run is open, the interrupt's `start_vto` tool call is child-attributed, and the parked
 * `MESSAGES_SNAPSHOT` carries only the root task call, the child gate record and no metadata.
 *
 * `childTexts` / `childReasonings` are the child-scoped text/reasoning the live stream exposed
 * before the park; the parked snapshot must not carry them (it is not a child transcript).
 */
export function expectParkedChildGateWire(
  events: readonly AguiEvent[],
  where: string,
  input: { readonly childTexts: readonly string[]; readonly childReasonings: readonly string[] },
): ParkedChildGateWire {
  const taskCall = rootTaskCallOf(events, where);
  const taskResults = events.filter((event) => (
    event.type === 'TOOL_CALL_RESULT' && event.payload.toolCallId === taskCall.toolCallId
  ));
  expect(taskResults, `${where}: no task TOOL_CALL_RESULT exists while the child is waiting or interrupted`)
    .toEqual([]);
  const facts = subagentFactsOf(events);
  const starts = facts.filter((fact) => fact.type === 'SUBAGENT_STARTED');
  expect(starts, `${where}: the task spawns exactly one wardrobe specialist`).toHaveLength(1);
  expect(
    facts.filter((fact) => fact.type !== 'SUBAGENT_STARTED'),
    `${where}: a waiting child has no terminal SUBAGENT_FINISHED/SUBAGENT_ERROR yet`,
  ).toEqual([]);
  const startedEvent = events.find((event) => event.type === 'SUBAGENT_STARTED');
  if (startedEvent === undefined) throw new AgentWireFailure(`${where}: SUBAGENT_STARTED could not be located`);
  expect(startedEvent.payload.parentToolCallId, `${where}: SUBAGENT_STARTED.parentToolCallId equals the task call id`)
    .toBe(taskCall.toolCallId);
  expect(starts[0].name, `${where}: the spawned subagent is wardrobe_scout`).toBe(DELEGATED_SCOUT_NAME);
  const childRunId = starts[0].subagentRunId;
  expect(childScopeErrors(events, childRunId), `${where}: every child-scoped event carries the durable child id`)
    .toEqual([]);

  const finishes = events.filter((event) => event.type === 'RUN_FINISHED');
  const lastFinish = finishes[finishes.length - 1];
  if (lastFinish === undefined) throw new AgentWireFailure(`${where}: the parked run has no RUN_FINISHED`);
  expect(outcomeTypeOf(lastFinish), `${where}: the parked protocol run ends with the interrupt outcome`).toBe('interrupt');
  const interrupts = interruptsOf(lastFinish);
  expect(interrupts, `${where}: the child approval park names exactly one open interrupt`).toHaveLength(1);
  const [interrupt] = interrupts;
  expect(interrupt.reason, `${where}: the approval park uses the AG-UI tool_call reason`).toBe('tool_call');
  expect(interrupt.message, `${where}: the gate states the prompt for the original child tool`).toBe(DELEGATED_GATE_PROMPT);
  if (interrupt.toolCallId === null) throw new AgentWireFailure(`${where}: the child gate names no toolCallId`);
  const gateToolCallId = interrupt.toolCallId;

  const gateStarts = events.filter((event) => (
    event.type === 'TOOL_CALL_START' && event.payload.toolCallId === gateToolCallId
  ));
  expect(gateStarts, `${where}: the gate is bound to exactly one TOOL_CALL_START`).toHaveLength(1);
  expect(gateStarts[0].payload.toolCallName, `${where}: the gated call is the original start_vto tool`).toBe(DELEGATED_GATE_TOOL);
  expect(gateStarts[0].payload.subagentRunId, `${where}: the gated call belongs to the child (subagentRunId set)`).toBe(childRunId);
  const gateFrames = events.filter((event) => (
    event.payload.toolCallId === gateToolCallId
    && (event.type === 'TOOL_CALL_START' || event.type === 'TOOL_CALL_ARGS'
      || event.type === 'TOOL_CALL_END' || event.type === 'TOOL_CALL_RESULT')
  ));
  for (const frame of gateFrames) {
    expect(frame.payload.subagentRunId, `${where}: every gate frame is child-attributed`).toBe(childRunId);
  }
  expect(
    gateFrames.filter((event) => event.type === 'TOOL_CALL_RESULT'),
    `${where}: a waiting gate records no tool result`,
  ).toEqual([]);

  const snapshots = events.filter((event) => event.type === 'MESSAGES_SNAPSHOT');
  expect(snapshots.length, `${where}: the parked run commits one MESSAGES_SNAPSHOT`).toBeGreaterThanOrEqual(1);
  const snapshot = snapshots[snapshots.length - 1];
  const messages = snapshotMessagesOf(events);
  for (const message of messages) {
    if (isRecord(message)) {
      expect(message.metadata, `${where}: the Agent writes no assistant-ui metadata into the snapshot`).toBeUndefined();
    }
  }
  const taskOwner = messages.find((message) => {
    if (!isRecord(message) || message.role !== 'assistant' || !Array.isArray(message.toolCalls)) return false;
    return message.toolCalls.some((call) => isRecord(call) && call.id === taskCall.toolCallId);
  });
  if (!isRecord(taskOwner)) {
    throw new AgentWireFailure(`${where}: the parked snapshot carries no root task toolCall with the canonical id`);
  }
  expect(taskOwner.subagentRunId, `${where}: the snapshot root task call is root-owned (no subagentRunId)`).toBeUndefined();
  expect(typeof taskOwner.content, `${where}: the snapshot root task message carries its protocol string content`)
    .toBe('string');
  const taskOwnerCalls = taskOwner.toolCalls;
  if (!Array.isArray(taskOwnerCalls)) throw new AgentWireFailure(`${where}: the snapshot root task message has no toolCalls array`);
  const snapshotTaskCall = taskOwnerCalls.find((call) => isRecord(call) && call.id === taskCall.toolCallId);
  if (!isRecord(snapshotTaskCall) || !isRecord(snapshotTaskCall.function)) {
    throw new AgentWireFailure(`${where}: the snapshot task toolCall carries no function`);
  }
  expect(snapshotTaskCall.function.name, `${where}: the snapshot task call is named task`).toBe(DELEGATED_TASK_TOOL);
  let snapshotArgs: unknown;
  try {
    snapshotArgs = JSON.parse(String(snapshotTaskCall.function.arguments));
  } catch (error) {
    throw new AgentWireFailure(`${where}: the snapshot task arguments are not JSON (${String(error)})`);
  }
  expect(snapshotArgs, `${where}: the snapshot labels the spawning task toolCall with the canonical task call id`)
    .toEqual(expect.objectContaining({ subagent_type: DELEGATED_SCOUT_NAME }));
  expect(
    JSON.stringify(snapshotArgs),
    `${where}: the snapshot task arguments are the task call's own arguments`,
  ).toBe(JSON.stringify(taskCall.args));

  const childGateRecord = messages.find((message) => (
    isRecord(message)
    && message.role === 'assistant'
    && message.subagentRunId === childRunId
  ));
  if (!isRecord(childGateRecord)) {
    throw new AgentWireFailure(`${where}: the parked snapshot carries no child-authored gate record`);
  }
  const childToolCalls = childGateRecord.toolCalls;
  if (!Array.isArray(childToolCalls)) throw new AgentWireFailure(`${where}: the child gate record carries no toolCalls`);
  const childGateCall = childToolCalls.find((call) => isRecord(call) && call.id === gateToolCallId);
  if (!isRecord(childGateCall) || !isRecord(childGateCall.function)) {
    throw new AgentWireFailure(`${where}: the child gate record is not the original start_vto call`);
  }
  expect(childGateCall.function.name, `${where}: the snapshot child gate record is the original start_vto call`)
    .toBe(DELEGATED_GATE_TOOL);
  expect(
    messages.filter((message) => isRecord(message) && message.role === 'assistant' && message.subagentRunId === childRunId),
    `${where}: the snapshot carries only the child's gate record (one attributed assistant message)`,
  ).toHaveLength(1);

  const serialized = JSON.stringify(snapshot);
  for (const childText of input.childTexts) {
    const rendered = assistantMarkdownAsRenderedText(childText);
    const needle = rendered.length > 0 ? rendered.slice(0, 80) : '';
    if (needle.length > 0) {
      expect(serialized, `${where}: the parked snapshot carries no child transcript text`).not.toContain(needle);
    }
  }
  for (const reasoning of input.childReasonings) {
    const raw = reasoning.slice(0, 80);
    if (raw.length > 0) {
      expect(serialized, `${where}: the parked snapshot carries no child reasoning text`).not.toContain(raw);
    }
  }
  return { ...taskCall, childRunId, gateToolCallId, interrupts, snapshot };
}

/** The child-attributed texts and reasonings the live stream exposed (for snapshot exclusions). */
export function childScopedTextFacts(
  events: readonly AguiEvent[],
  childRunId: string,
): { readonly childTexts: readonly string[]; readonly childReasonings: readonly string[] } {
  const scoped = scopedTexts(events, 'child', childRunId);
  return { childTexts: [...scoped.texts], childReasonings: [...scoped.reasoning] };
}

/**
 * Assert an explicit Stop/cancel with an active delegated card left only the authoritative
 * root terminal `RUN_FINISHED` outcome `cancelled`, with no error, fabricated child terminal
 * outcome or task result.
 */
export function expectCancelledDelegatedWire(events: readonly AguiEvent[], where: string): DelegatedTaskCall {
  const taskCall = rootTaskCallOf(events, where);
  expect(
    events.filter((event) => event.type === 'RUN_ERROR'),
    `${where}: cancellation is not a failure (no RUN_ERROR)`,
  ).toEqual([]);
  const taskResults = events.filter((event) => (
    event.type === 'TOOL_CALL_RESULT' && event.payload.toolCallId === taskCall.toolCallId
  ));
  expect(taskResults, `${where}: a cancelled task records no task TOOL_CALL_RESULT`).toEqual([]);
  expect(
    events.filter((event) => event.payload.subagentRunId !== undefined && event.payload.subagentRunId !== null)
      .filter((event) => event.type === 'SUBAGENT_FINISHED' || event.type === 'SUBAGENT_ERROR')
      .filter((event) => isRecord(event.payload.outcome) && event.payload.outcome.type === 'cancelled'),
    `${where}: cancellation invents no SUBAGENT_FINISHED/SUBAGENT_ERROR cancelled outcome`,
  ).toEqual([]);
  for (const event of events) {
    if (event.type !== 'SUBAGENT_FINISHED' && event.type !== 'SUBAGENT_ERROR') continue;
    if (!isRecord(event.payload.metadata) || !isRecord(event.payload.metadata.anywear)) continue;
    expect(event.payload.metadata.anywear.status, `${where}: no SUBAGENT terminal event claims cancelled`)
      .not.toBe('cancelled');
  }
  const last = events[events.length - 1];
  expect(last.type, `${where}: the cancelled invocation ends with its root RUN_FINISHED`).toBe('RUN_FINISHED');
  expect(outcomeTypeOf(last), `${where}: the root terminal outcome is cancelled`).toBe('cancelled');
  expect(statusOfTerminator(last), `${where}: the root terminator status is cancelled`).toBe('cancelled');
  expect(
    events.filter((event) => event.type === 'RUN_FINISHED' || event.type === 'RUN_ERROR'),
    `${where}: the cancelled invocation has exactly one terminator`,
  ).toHaveLength(1);
  const started = events.find((event) => event.type === 'SUBAGENT_STARTED');
  expect(started, `${where}: the scene stopped after the delegated card had spawned its child`).toBeDefined();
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
  readonly refreshButtons: number;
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
 */
export async function renderedRootReplies(page: Page): Promise<readonly RootReplySnapshot[]> {
  return await page.evaluate(() => {
    const normalize = (value: string): string => value
      .replace(/\u00a0/g, ' ')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n+/g, ' ')
      .trim();
    const isRootText = (node: Element): boolean => node.closest(
      '[data-slot="stylist-task"], [data-slot="reasoning-root"], [data-slot="tool-fallback-root"], '
      + '[data-slot="tool-group-root"], [data-slot="anywear-image-activity"]',
    ) === null;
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
        : Array.from(content.querySelectorAll('.aui-md')).filter(isRootText);
      const text = normalize(markdown.map((node) => (
        node instanceof HTMLElement ? node.innerText : node.textContent ?? ''
      )).join('\n'));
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
      return {
        text,
        tasks,
        copyButtons: buttons.filter((name) => name === 'Copy').length,
        refreshButtons: buttons.filter((name) => name === 'Refresh').length,
        moreButtons: buttons.filter((name) => name === 'More').length,
        imageIds: figures.map((figure) => figure.imageId),
        figures,
        order,
        rootReasoningTexts,
      };
    });
  });
}

/** The rendered top-level assistant reply count, read with the official slot. */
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
 * The official `ToolFallback` approval gate inside a task card's action area: exactly one
 * Allow/Deny gate for the original child call, rendered outside the read-only trace.
 */
export function childGateInCard(page: Page, replyIndex = 0): Locator {
  return delegatedTaskCard(page, replyIndex)
    .locator('[data-slot="task-card-actions"] [data-slot="tool-fallback-root"]');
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

/**
 * Open the root reply's official More menu and read the Markdown export it downloads.
 *
 * `ActionBarPrimitive.ExportMarkdown` writes `aui.message.getCopyText()` (the message's own
 * top-level text parts) to a Blob download. Reading the real downloaded bytes is the root-copy
 * contract without any DOM test hook: child text nested in a tool-call part is excluded by the
 * official primitive, and a leaked child reply merged into the root message is not.
 */
export async function exportRootReplyMarkdown(page: Page, replyIndex: number): Promise<string> {
  const root = page.locator('[data-slot="aui_assistant-message-root"][data-role="assistant"]').nth(replyIndex);
  await expect(root, 'the root reply exists before its Markdown export').toHaveCount(1);
  await root.hover();
  await root.getByRole('button', { name: 'More', exact: true }).click();
  const item = page.getByText('Export as Markdown', { exact: true });
  await expect(item, 'the official action bar More menu offers Export as Markdown').toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    item.click(),
  ]);
  const path = await download.path();
  if (path === null) throw new Error('the Markdown export produced no downloaded file');
  return await readFile(path, 'utf8');
}

/**
 * Assert the root reply's exported Markdown includes the root-authored text once and excludes
 * every child-attributed text the live stream exposed.
 */
export function expectExportRootOnly(
  markdown: string,
  input: { readonly rootText: string; readonly childTexts: readonly { readonly raw: string; readonly rendered: string }[] },
  where: string,
): void {
  const normalizedExport = normalizeTranscriptWhitespace(
    assistantMarkdownAsRenderedText(markdown),
  );
  expect(normalizedExport, `${where}: the export contains the root-authored reply text`)
    .toContain(input.rootText);
  const firstSentence = input.rootText.split(' ').slice(0, 6).join(' ');
  if (firstSentence.length >= 12) {
    expect(normalizedExport.split(firstSentence).length - 1, `${where}: the root text appears once in the export`)
      .toBe(1);
  }
  for (const child of input.childTexts) {
    const rendered = child.rendered.length > 0 ? child.rendered : normalizeTranscriptWhitespace(child.raw);
    const needle = rendered.split(' ').slice(0, 12).join(' ');
    if (needle.length < 12) continue;
    expect(normalizedExport, `${where}: the exported root reply excludes child-attributed text`)
      .not.toContain(needle);
  }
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
