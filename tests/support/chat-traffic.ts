/** The recorded request shape the chat-response allowlist reads. */
export interface ChatTrafficRequest {
  readonly method: string;
  readonly path: string;
  /** For `POST /chat`: the `RunAgentInput.threadId` the request body named. */
  readonly threadId?: string;
}

/** One recorded response from the agent origin. */
export interface ChatTrafficResponse {
  readonly method: string;
  readonly path: string;
  readonly status: number;
}

/** The two recorded lists the strict chat-response expectation reads. */
export interface ChatTrafficLike {
  readonly requests: readonly ChatTrafficRequest[];
  readonly responses: readonly ChatTrafficResponse[];
}

/**
 * The chat responses that violate a scene's strict 2xx expectation.
 *
 * The Client mints a New-chat draft thread id before any admission and reads its conversation
 * tree once. The Agent has never seen that id yet, so its `GET /chat/threads/{draftId}/tree`
 * answers `404 not_found`; the Client treats a draft's 404 as the empty conversation, not a
 * vanished thread (`loadThreadTree`'s `hasConversation` path, covered by StylistLayer.test).
 * Only that one response is sanctioned: `GET`, `404`, and exactly the `/chat/threads/{id}/tree`
 * path of the client-minted draft id carried as `RunAgentInput.threadId` by the **first**
 * `POST /chat`. Every 5xx, every other status, every other route, a different thread id, a 404
 * after that path was already seen to answer 200, and a second draft tree 404 still fail.
 */
export function unexpectedChatResponses(traffic: ChatTrafficLike): ChatTrafficResponse[] {
  const firstChatPost = traffic.requests.find((entry) => entry.method === 'POST' && entry.path === '/chat');
  const draftThreadId = firstChatPost?.threadId;
  const draftTreePath = draftThreadId === undefined
    ? undefined
    : `/chat/threads/${draftThreadId}/tree`;
  const draftTreeWasRead = traffic.responses.some((entry) => (
    entry.method === 'GET' && entry.path === draftTreePath && entry.status === 200
  ));
  let sanctionedDraft404Seen = false;
  return traffic.responses.filter((entry) => {
    if (entry.status >= 200 && entry.status < 300) return false;
    const sanctionedDraft404 = !draftTreeWasRead
      && !sanctionedDraft404Seen
      && entry.method === 'GET'
      && entry.status === 404
      && entry.path === draftTreePath;
    if (sanctionedDraft404) {
      sanctionedDraft404Seen = true;
      return false;
    }
    return true;
  });
}
