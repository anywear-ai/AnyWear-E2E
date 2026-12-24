import type { APIRequestContext, Page, Response } from '@playwright/test';
import {
  AGENT_READ_TIMEOUT_MS,
  agentURLOf,
  type AguiEvent,
} from './agent-chat.js';
import {
  ASSISTANT_CHROME_SELECTOR,
  assistantRootProse,
} from './assistant-root-prose.js';

/**
 * The image-chat vocabulary shared by the deployed Stylist layer scenes (#500).
 *
 * The Agent, Service and Client remain black boxes: these helpers read only the
 * published AG-UI messages and activities, the owner-scoped conversation
 * history read, the Service image-url response and what the browser rendered.
 * No Client or Service implementation module is imported, and no private DOM
 * hook is invented for an image id.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ANYWEAR_IMAGE_SOURCE_PREFIX = 'anywear-image:';
const ANYWEAR_IMAGE_ACTIVITY_TYPE = 'anywear.image';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function malformedImage(where: string, detail: string): Error {
  return new Error(`${where}: ${detail}`);
}

function assertUuid(where: string, field: string, value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw malformedImage(where, `${field} is not an image/thread UUID: ${JSON.stringify(value)}`);
  }
  return value;
}

/** One image content part on a user message, in the two shapes the wire publishes. */
export interface UserImagePart {
  readonly imageId: string;
  readonly mimeType: string | null;
  readonly sourceType: string;
  readonly sourceValue: string;
}

/** The image parts of one AG-UI `UserMessage`; ordered as the message carries them. */
export function userImagePartsOfMessage(message: unknown, where = 'UserMessage'): readonly UserImagePart[] {
  if (!isRecord(message) || message.role !== 'user') return [];
  const content = message.content;
  if (typeof content === 'string') return [];
  if (!Array.isArray(content)) {
    throw malformedImage(where, 'UserMessage.content is neither a string nor a content-part array');
  }
  const images: UserImagePart[] = [];
  for (const part of content) {
    if (!isRecord(part) || part.type !== 'image') continue;
    if (!isRecord(part.metadata) || !isRecord(part.metadata.anywear)) {
      throw malformedImage(where, 'an image part carries no metadata.anywear object');
    }
    const imageId = assertUuid(where, 'metadata.anywear.imageId', part.metadata.anywear.imageId);
    if (!isRecord(part.source)) throw malformedImage(where, 'an image part carries no source object');
    const sourceType = textOf(part.source.type) ?? '';
    const sourceValue = textOf(part.source.value) ?? '';
    if (sourceType === '' || sourceValue === '') {
      throw malformedImage(where, `image ${imageId} carries no source.type and source.value`);
    }
    if (sourceType !== 'url') {
      throw malformedImage(where, `image ${imageId} uses source.type ${sourceType}; the wire accepts a url source`);
    }
    if (sourceValue.startsWith('data:')) {
      throw malformedImage(where, `image ${imageId} carries a data: URL instead of a reference`);
    }
    images.push({
      imageId,
      mimeType: textOf(part.source.mimeType) ?? null,
      sourceType,
      sourceValue,
    });
  }
  return images;
}

/** The newest user message in a `RunAgentInput.messages` array, if any. */
export function newestWireUserMessage(body: unknown): Record<string, unknown> | undefined {
  if (!isRecord(body) || !Array.isArray(body.messages)) return undefined;
  for (let index = body.messages.length - 1; index >= 0; index -= 1) {
    const message = body.messages[index];
    if (isRecord(message) && message.role === 'user') return message;
  }
  return undefined;
}

/** The image references on the newest user message the browser sent in `POST /chat`. */
export function newestWireUserImages(body: unknown): readonly UserImagePart[] {
  const message = newestWireUserMessage(body);
  if (message === undefined) return [];
  return userImagePartsOfMessage(message, 'The RunAgentInput newest user message');
}

/** The client message id of the newest user turn, when the wire carries one. */
export function newestWireUserMessageId(body: unknown): string | undefined {
  const message = newestWireUserMessage(body);
  return message === undefined ? undefined : textOf(message.id);
}

/** The text of one AG-UI user message, whether its content is a string or text parts. */
export function userMessageTextOf(message: unknown): string {
  if (!isRecord(message) || message.role !== 'user') return '';
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  let text = '';
  for (const part of message.content) {
    if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') text += part.text;
  }
  return text;
}

/** Whether a normalized history image part is the refs-only durable form. */
export function expectDurableUserImagePart(part: UserImagePart, where: string): void {
  const expected = `${ANYWEAR_IMAGE_SOURCE_PREFIX}${part.imageId}`;
  if (part.sourceType !== 'url' || part.sourceValue !== expected) {
    throw malformedImage(
      where,
      `image ${part.imageId} must use the stable durable ref ${expected}, got ${part.sourceType}:${part.sourceValue}`,
    );
  }
}

/** One `anywear.image` descriptor, as the activity and history publish it. */
export interface ImageDescriptor {
  readonly imageId: string;
  readonly itemId?: string;
  readonly name: string;
  readonly alt?: string;
}

/** One live/journal `ACTIVITY_SNAPSHOT` carrying `anywear.image`. */
export interface ImageActivitySnapshot {
  readonly seq: number;
  readonly messageId: string;
  readonly descriptors: readonly ImageDescriptor[];
  /** The same descriptor array, under the wire's `content.images`. */
  readonly content: { readonly version: 1; readonly images: readonly ImageDescriptor[] };
}

function parseImageDescriptors(value: unknown, where: string): readonly ImageDescriptor[] {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.images)) {
    throw malformedImage(where, 'image activity content is not { version: 1, images: [...] }');
  }
  if (value.images.length < 1 || value.images.length > 4) {
    throw malformedImage(where, `image activity content carries ${value.images.length} images, outside 1..4`);
  }
  const descriptors: ImageDescriptor[] = [];
  const allowed = new Set(['imageId', 'itemId', 'name', 'alt']);
  for (const raw of value.images) {
    if (!isRecord(raw)) throw malformedImage(where, 'an image descriptor is not an object');
    for (const key of Object.keys(raw)) {
      if (!allowed.has(key)) {
        throw malformedImage(where, `image descriptor carries unexpected member ${JSON.stringify(key)}; refs only`);
      }
    }
    const imageId = assertUuid(where, 'images[].imageId', raw.imageId);
    const itemId = raw.itemId === undefined ? undefined : assertUuid(where, 'images[].itemId', raw.itemId);
    if (typeof raw.name !== 'string') throw malformedImage(where, `image ${imageId} carries no string name`);
    if (raw.alt !== undefined && typeof raw.alt !== 'string') {
      throw malformedImage(where, `image ${imageId} carries a non-string alt`);
    }
    descriptors.push({
      imageId,
      ...(itemId === undefined ? {} : { itemId }),
      name: raw.name,
      ...(typeof raw.alt === 'string' ? { alt: raw.alt } : {}),
    });
  }
  const serialized = JSON.stringify(value);
  if (serialized.includes('://') || serialized.includes('data:image') || serialized.includes('base64,')) {
    throw malformedImage(where, 'image activity content carries a URL or image bytes instead of refs only');
  }
  return descriptors;
}

/** Every `anywear.image` activity in journal order, validated as refs-only. */
export function imageActivitiesOf(events: readonly AguiEvent[], where = 'The AG-UI events'): readonly ImageActivitySnapshot[] {
  const snapshots: ImageActivitySnapshot[] = [];
  for (const event of events) {
    if (event.type !== 'ACTIVITY_SNAPSHOT' || event.payload.activityType !== ANYWEAR_IMAGE_ACTIVITY_TYPE) continue;
    const messageId = textOf(event.payload.messageId);
    if (messageId === undefined) throw malformedImage(where, `an image activity at seq ${event.seq} carries no messageId`);
    const descriptors = parseImageDescriptors(event.payload.content, `${where} image activity at seq ${event.seq}`);
    snapshots.push({
      seq: event.seq,
      messageId,
      descriptors,
      content: { version: 1, images: descriptors },
    });
  }
  return snapshots;
}

/**
 * The image references carried by journal-only `CUSTOM anywear.user_message`
 * records. These records never travel on the live SSE stream; they are how a
 * cold rebuild and the history read recover the user's image messages.
 */
export function journalUserImagePartsOf(
  events: readonly AguiEvent[],
  where = 'The journal events',
): readonly (readonly UserImagePart[])[] {
  const images: (readonly UserImagePart[])[] = [];
  for (const event of events) {
    if (event.type !== 'CUSTOM' || event.payload.name !== 'anywear.user_message') continue;
    if (!isRecord(event.payload.value) || !isRecord(event.payload.value.message)) {
      throw malformedImage(where, `a CUSTOM anywear.user_message at seq ${event.seq} carries no value.message`);
    }
    const message = event.payload.value.message;
    if (message.role !== 'user') {
      throw malformedImage(where, `a CUSTOM anywear.user_message at seq ${event.seq} does not name a user message`);
    }
    images.push(userImagePartsOfMessage(message, `${where} CUSTOM user message at seq ${event.seq}`));
  }
  return images;
}

/**
 * Reassemble one tool call's streamed `TOOL_CALL_ARGS` deltas and parse the
 * JSON value the model actually sent. This binds the model's
 * `add_wardrobe_item({ imageId })` choice to the admitted chat imageId rather
 * than to prose that merely mentions adding a garment.
 */
export function toolCallArgumentsOf(
  events: readonly AguiEvent[],
  toolCallId: string,
  where = 'The AG-UI events',
): unknown {
  let raw = '';
  let seen = false;
  for (const event of events) {
    if (event.type !== 'TOOL_CALL_ARGS' || event.payload.toolCallId !== toolCallId) continue;
    seen = true;
    const delta = event.payload.delta;
    if (typeof delta !== 'string') {
      throw new Error(`${where}: TOOL_CALL_ARGS at seq ${event.seq} for ${toolCallId} carries no string delta`);
    }
    raw += delta;
  }
  if (!seen) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error(
      `${where}: TOOL_CALL_ARGS for ${toolCallId} are not one JSON value: ${raw.slice(0, 200)}`,
      { cause: error },
    );
  }
}

/** One entry of `GET /chat/threads/{threadId}/messages`. */
export interface ThreadHistoryMessage {
  readonly runId: string;
  readonly message: Record<string, unknown>;
  /** The canonical user occurrence the history exposes as the only Edit target. */
  readonly occurrenceId?: string;
}

/** The actions the canonical conversation read currently permits (#528). */
export interface ThreadHistoryOperations {
  readonly send: boolean;
  readonly edit: boolean;
  readonly retry: boolean;
}

/** The complete conversation-wide history, after following every page cursor. */
export interface ThreadHistory {
  readonly threadId: string;
  /** The opaque revision every page of this read was bound to. */
  readonly transcriptRevision: string;
  /** The action eligibility reported by the first page of this read. */
  readonly operations: ThreadHistoryOperations;
  readonly entries: readonly ThreadHistoryMessage[];
  readonly pages: number;
}

/**
 * Page the conversation-wide history read until `next_cursor` is null.
 *
 * The response is the Agent's own owner-scoped read, with the attempt's bearer.
 * A malformed page, a repeated cursor or more than 100 pages fails by name:
 * a partial history must never read as the whole conversation.
 */
export async function readThreadHistory(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
  threadId: string,
): Promise<ThreadHistory> {
  const entries: ThreadHistoryMessage[] = [];
  let after: string | null = null;
  let pages = 0;
  let lastCursor: string | null = null;
  let transcriptRevision: string | undefined;
  let operations: ThreadHistoryOperations | undefined;
  do {
    const query = new URLSearchParams({ limit: '50' });
    if (after !== null) query.set('after', after);
    const url = agentURLOf(serviceUrl, `/threads/${encodeURIComponent(threadId)}/messages?${query.toString()}`);
    const response = await request.get(url, {
      headers: { ...headers, Accept: 'application/json' },
      timeout: AGENT_READ_TIMEOUT_MS,
    });
    if (response.status() !== 200) {
      throw new Error(`GET ${url} answered HTTP ${response.status()} instead of the conversation history`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      throw new Error(
        `GET ${url} answered unreadable JSON: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!isRecord(body) || body.thread_id !== threadId || !Array.isArray(body.messages)) {
      throw new Error(`GET ${url} answered a malformed history page`);
    }
    if (typeof body.transcript_revision !== 'string' || !/^(0|[1-9][0-9]*)$/.test(body.transcript_revision)) {
      throw new Error(
        `GET ${url} answered transcript_revision ${JSON.stringify(body.transcript_revision)} instead of a decimal revision token`,
      );
    }
    const pageRevision = body.transcript_revision;
    if (transcriptRevision !== undefined && pageRevision !== transcriptRevision) {
      throw new Error(
        `GET ${url} changed transcript_revision from ${transcriptRevision} to ${pageRevision} inside one history read`,
      );
    }
    transcriptRevision = pageRevision;
    const rawOperations = body.operations;
    if (!isRecord(rawOperations) || typeof rawOperations.send !== 'boolean'
      || typeof rawOperations.edit !== 'boolean' || typeof rawOperations.retry !== 'boolean') {
      throw new Error(`GET ${url} answered operations without boolean send/edit/retry members`);
    }
    const pageOperations: ThreadHistoryOperations = {
      send: rawOperations.send,
      edit: rawOperations.edit,
      retry: rawOperations.retry,
    };
    if (operations === undefined) operations = pageOperations;
    const next = body.next_cursor;
    if (next !== null && (typeof next !== 'string' || next.length === 0)) {
      throw new Error(`GET ${url} answered next_cursor neither null nor a non-empty cursor`);
    }
    for (const raw of body.messages) {
      if (!isRecord(raw) || typeof raw.run_id !== 'string' || !isRecord(raw.message)
        || typeof raw.message.role !== 'string' || typeof raw.message.id !== 'string') {
        throw new Error(`GET ${url} answered a history entry without run_id and an AG-UI message id/role`);
      }
      let occurrenceId: string | undefined;
      if (raw.occurrence_id !== undefined) {
        if (typeof raw.occurrence_id !== 'string' || !/^user:.+:[0-9]+$/.test(raw.occurrence_id)) {
          throw new Error(
            `GET ${url} answered occurrence_id ${JSON.stringify(raw.occurrence_id)} instead of a canonical user occurrence`,
          );
        }
        occurrenceId = raw.occurrence_id;
      }
      if (raw.message.role === 'user') {
        if (occurrenceId === undefined) {
          throw new Error(`GET ${url} answered a user history entry without its canonical occurrence_id`);
        }
        if (typeof raw.message.content === 'string' && raw.message.id !== occurrenceId) {
          throw new Error(
            `GET ${url} answered text-only user ${occurrenceId} with message id ${JSON.stringify(raw.message.id)}`,
          );
        }
      } else if (occurrenceId !== undefined) {
        throw new Error(`GET ${url} answered a non-user ${String(raw.message.role)} entry with occurrence_id ${occurrenceId}`);
      }
      entries.push({ runId: raw.run_id, message: raw.message, ...(occurrenceId === undefined ? {} : { occurrenceId }) });
    }
    if (next !== null && next === lastCursor) {
      throw new Error(`GET ${url} repeated next_cursor ${next}; the history pager did not advance`);
    }
    lastCursor = next;
    after = next;
    pages += 1;
    if (pages > 100) throw new Error(`GET ${url} did not finish within 100 history pages`);
  } while (after !== null);
  if (transcriptRevision === undefined || operations === undefined) {
    throw new Error(`GET the conversation history for ${threadId} returned no page`);
  }
  return { threadId, transcriptRevision, operations, entries, pages };
}

/** One `ACTIVITY_SNAPSHOT`-shaped history message, validated as refs-only. */
export function historyActivityOf(entry: ThreadHistoryMessage): ImageActivitySnapshot | undefined {
  const message = entry.message;
  if (message.role !== 'activity' || message.activityType !== ANYWEAR_IMAGE_ACTIVITY_TYPE) return undefined;
  const messageId = textOf(message.id);
  if (messageId === undefined) throw malformedImage('The history activity', 'carries no message id');
  const descriptors = parseImageDescriptors(message.content, `The history activity ${messageId}`);
  return {
    seq: -1,
    messageId,
    descriptors,
    content: { version: 1, images: descriptors },
  };
}

export interface AgentImageCapability {
  readonly available: boolean;
  readonly visionModelConfigured: boolean;
  readonly types: readonly string[];
  readonly maxImagesPerMessage: number;
  readonly maxImagesPerReply: number;
  readonly edit: boolean;
  readonly retry: boolean;
  readonly revisionCursor: boolean;
}

/**
 * Read `GET /chat/capabilities` with the attempt's bearer and validate the
 * snake_case image contract the deployed Beta tuple advertises (#500 AC10).
 */
export async function readAgentImageCapabilities(
  request: APIRequestContext,
  serviceUrl: string,
  headers: Record<string, string>,
): Promise<AgentImageCapability> {
  const url = agentURLOf(serviceUrl, '/capabilities');
  const response = await request.get(url, {
    headers: { ...headers, Accept: 'application/json' },
    timeout: AGENT_READ_TIMEOUT_MS,
  });
  if (response.status() !== 200) {
    throw new Error(`The deployed agent capabilities precondition failed: GET ${url} answered HTTP ${response.status()}`);
  }
  const body: unknown = await response.json();
  if (!isRecord(body) || !isRecord(body.image_input) || !isRecord(body.image_output)) {
    throw new Error(`The deployed agent capabilities precondition failed: GET ${url} answered no image_input/image_output objects`);
  }
  const input = body.image_input;
  const output = body.image_output;
  if (typeof input.available !== 'boolean' || typeof input.vision_model_configured !== 'boolean'
    || !Array.isArray(input.types) || !input.types.every((type) => typeof type === 'string')
    || typeof input.max_images_per_message !== 'number'
    || typeof output.max_images_per_message !== 'number') {
    throw new Error(`The deployed agent capabilities precondition failed: GET ${url} answered a malformed image capability shape`);
  }
  if (typeof body.edit !== 'boolean' || typeof body.retry !== 'boolean' || typeof body.revision_cursor !== 'boolean') {
    throw new Error(
      `The deployed agent capabilities precondition failed: GET ${url} answered no boolean edit/retry/revision_cursor single-branch flags`,
    );
  }
  return {
    available: input.available,
    visionModelConfigured: input.vision_model_configured,
    types: input.types as string[],
    maxImagesPerMessage: input.max_images_per_message,
    maxImagesPerReply: output.max_images_per_message,
    edit: body.edit,
    retry: body.retry,
    revisionCursor: body.revision_cursor,
  };
}

/** One browser `POST /images/urls` request and the answer it received. */
export interface ImageUrlsExchange {
  readonly imageIds: readonly string[];
  readonly status: number;
  readonly body: unknown;
}

/** The browser's image-url traffic, observed without changing the page. */
export interface ImageUrlsTraffic {
  stop(): void;
  exchanges(): Promise<readonly ImageUrlsExchange[]>;
}

function requestImageIdsOf(requestBody: unknown): readonly string[] {
  if (!isRecord(requestBody) || !Array.isArray(requestBody.imageIds)) return [];
  return requestBody.imageIds.filter((id): id is string => typeof id === 'string');
}

/**
 * Record every browser POST /images/urls and its JSON answer from the start of
 * the scene. No page route is mocked: the real renderer's request is evidence
 * that a displayed image was re-signed by the deployed Service.
 */
export function recordImageUrlsTraffic(page: Page, serviceOrigin: string): ImageUrlsTraffic {
  const pending: Promise<ImageUrlsExchange>[] = [];
  const onResponse = (response: Response): void => {
    const request = response.request();
    const url = new URL(response.url());
    if (request.method() !== 'POST' || url.origin !== serviceOrigin || url.pathname !== '/images/urls') return;
    let requestBody: unknown;
    try {
      requestBody = request.postDataJSON();
    } catch {
      requestBody = undefined;
    }
    const imageIds = requestImageIdsOf(requestBody);
    const status = response.status();
    pending.push((async () => {
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }
      return { imageIds, status, body };
    })());
  };
  page.on('response', onResponse);
  return {
    stop: () => page.off('response', onResponse),
    exchanges: async () => await Promise.all(pending),
  };
}

/** One per-id answer of `POST /images/urls`. */
export interface ImageUrlsAnswer {
  readonly imageId: string;
  readonly status: 'ok' | 'unavailable';
  readonly urls: {
    readonly original: string;
    readonly thumb?: string | null | undefined;
    readonly display?: string | null | undefined;
  } | undefined;
}

/** The answer for one owned image id, validated against the published route shape. */
export function imageUrlsAnswerOf(body: unknown, imageId: string, where = 'POST /images/urls'): ImageUrlsAnswer | undefined {
  if (!isRecord(body) || !Array.isArray(body.items)) return undefined;
  for (const raw of body.items) {
    if (!isRecord(raw) || raw.imageId !== imageId) continue;
    if (raw.status === 'unavailable') {
      if ('urls' in raw) throw malformedImage(where, `unavailable image ${imageId} carries a urls member`);
      return { imageId, status: 'unavailable', urls: undefined };
    }
    if (raw.status !== 'ok' || !isRecord(raw.urls)) {
      throw malformedImage(where, `image ${imageId} carries neither ok urls nor an unavailable answer`);
    }
    const original = textOf(raw.urls.original);
    if (original === undefined) throw malformedImage(where, `ok image ${imageId} carries no original signed url`);
    const optionalUrl = (value: unknown): string | null | undefined => (
      value === undefined ? undefined : value === null ? null : textOf(value)
    );
    return {
      imageId,
      status: 'ok',
      urls: {
        original,
        thumb: optionalUrl(raw.urls.thumb),
        display: optionalUrl(raw.urls.display),
      },
    };
  }
  return undefined;
}

/** Whether the exact image id was requested by at least one browser `POST /images/urls`. */
export function imageUrlRequestCount(
  exchanges: readonly ImageUrlsExchange[],
  imageId: string,
): number {
  return exchanges.filter((exchange) => exchange.imageIds.includes(imageId)).length;
}

/**
 * Map every signed URL the browser received to the image id whose
 * `POST /images/urls` answer carried it. The rendered `<img src>` can then be
 * attributed to a stable image id without any product DOM hook.
 */
export function signedUrlOwners(exchanges: readonly ImageUrlsExchange[]): ReadonlyMap<string, string> {
  const owners = new Map<string, string>();
  for (const exchange of exchanges) {
    if (exchange.status !== 200 || !isRecord(exchange.body) || !Array.isArray(exchange.body.items)) continue;
    for (const raw of exchange.body.items) {
      if (!isRecord(raw) || raw.status !== 'ok' || typeof raw.imageId !== 'string' || !isRecord(raw.urls)) continue;
      for (const key of ['original', 'thumb', 'display'] as const) {
        const value = raw.urls[key];
        if (typeof value === 'string' && value.length > 0) owners.set(value, raw.imageId);
      }
    }
  }
  return owners;
}

/** One `anywear.image` figure the app-owned data renderer painted in an assistant message. */
export interface RenderedImageFigure {
  readonly imageId: string;
  readonly src: string | null;
  readonly alt: string;
  readonly loaded: boolean;
  readonly caption: string | null;
  readonly unavailable: boolean;
  readonly retryVisible: boolean;
}

/** One ordinary image part the official Thread painted inside a user message. */
export interface RenderedUserImage {
  readonly src: string;
  readonly alt: string;
  readonly loaded: boolean;
}

/** One rendered message root, with the images its bubble currently carries. */
export interface RenderedChatMessage {
  readonly role: string;
  /**
   * Normalized root-owned `.aui-md` prose (empty for user messages). Task, reasoning,
   * tool and image-activity chrome are excluded by the shared assistant chrome boundary.
   */
  readonly rootProse: string;
  /**
   * Whole-root text without action bars or branch pickers. It still includes rich-part
   * chrome (such as the unavailable-image placeholder), so it is not comparable root prose.
   */
  readonly text: string;
  readonly userImages: readonly RenderedUserImage[];
  readonly figures: readonly RenderedImageFigure[];
}

/**
 * Read the deployed Thread's rendered message roots in DOM order.
 *
 * This uses only the official assistant-ui message slots and the app-owned
 * renderer's `data-slot`/`data-image-id` attributes. It observes the visible
 * result: a figure's signed `<img>` must load, its caption is its `figcaption`,
 * and the explicit unavailable placeholder is a rendered state, not an absent
 * image. User-message image parts have no image-id attribute; their signed
 * `<img src>` is attributed through the browser's own `/images/urls` answers.
 */
export async function renderedChatMessages(page: Page): Promise<readonly RenderedChatMessage[]> {
  const raw = await page.locator(
    '[data-slot="aui_user-message-root"], [data-slot="aui_assistant-message-root"]',
  ).evaluateAll((roots, chromeSelector) => roots.map((root) => {
    const role = root.getAttribute('data-role') ?? '';
    const message = root as HTMLElement;
    const userImages = role !== 'user' ? [] : Array.from(message.querySelectorAll('img')).map((img) => ({
      src: img.currentSrc || img.src || img.getAttribute('src') || '',
      alt: img.getAttribute('alt') ?? '',
      loaded: img.complete && img.naturalWidth > 0,
    }));
    const figures = role !== 'assistant' ? [] : Array.from(message.querySelectorAll(
      '[data-slot="anywear-image-item"]',
    )).map((node) => {
      const figure = node as HTMLElement;
      const img = figure.querySelector('img');
      const placeholder = figure.querySelector('[data-slot="anywear-image-unavailable"]');
      const retryVisible = placeholder !== null && Array.from(placeholder.querySelectorAll('button')).some(
        (button) => (button.textContent ?? '').trim() === 'Retry' && !button.hasAttribute('disabled'),
      );
      return {
        imageId: figure.getAttribute('data-image-id') ?? '',
        src: img === null ? null : (img.currentSrc || img.src || img.getAttribute('src') || null),
        alt: img?.getAttribute('alt') ?? '',
        loaded: img !== null && img.complete && img.naturalWidth > 0,
        caption: figure.querySelector('figcaption')?.textContent?.trim() ?? null,
        unavailable: placeholder !== null,
        retryVisible,
      };
    });
    const content = role === 'assistant'
      ? message.querySelector('[data-slot="aui_assistant-message-content"]')
      : null;
    const rootProseNodes = content === null
      ? []
      : Array.from(content.querySelectorAll('.aui-md')).map((node) => ({
        text: node instanceof HTMLElement ? node.innerText : (node.textContent ?? ''),
        chromeSlot: node.closest(chromeSelector)?.getAttribute('data-slot') ?? null,
      }));
    // Action bars put tooltip labels (Edit, Copy, Retry, …) in visually hidden spans. Those
    // labels are chrome, not message text, so raw `text` excludes them. Raw `text` still keeps
    // rich-part chrome for its existing consumers, but it cannot be compared with contiguous
    // root prose: task/reasoning/tool/image chrome can split root `.aui-md` runs. The records
    // above tag the shared boundary during this DOM read; `assistantRootProse` performs the
    // filtering and joining on the Node side so deterministic tests exercise that decision.
    const prose = message.cloneNode(true) as HTMLElement;
    for (const chrome of Array.from(prose.querySelectorAll(
      '.aui-user-action-bar-wrapper, .aui-assistant-action-bar-root, .aui-branch-picker-root, '
      + '[data-slot="aui_user-branch-picker"]',
    ))) chrome.remove();
    return {
      role,
      text: (prose.textContent ?? '').trim(),
      rootProseNodes,
      userImages,
      figures,
    };
  }), ASSISTANT_CHROME_SELECTOR);
  return raw.map(({ rootProseNodes, ...message }) => ({
    ...message,
    rootProse: assistantRootProse(rootProseNodes),
  }));
}
