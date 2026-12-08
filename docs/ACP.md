# IC-5: fixture ACP adapter

Fixture-backed subset of Agent Client Protocol v2. The host owns both byte streams. Inference Connect relays one session and one prompt. It does not spawn an agent, attach to a live process, resume a session, or execute a tool.

The transport is the existing JSON-RPC 2.0 subset: the `jsonrpc` member is required, and outbound ids are strings. Inbound request handlers receive the request id as an optional third argument. ACP uses that id as the approval id.

## Handshake

`initialize` sends protocol version `2`, capabilities `{}`, and client info `inference-connect` / `Inference Connect` / `0.1.0-alpha.0`. The selected version must be the integer `2`. Capabilities returned by the agent are not treated as grants. A non-empty `authMethods` list fails before `session/new`; this adapter does not call `auth/login`.

`session/new` sends only `{cwd}`. `cwd` is the binding `workspaceRef`: a POSIX absolute path of at most 1024 bytes, with no NUL, backslash, `.`, or `..` segment. The string is passed through unchanged. It is not resolved and its existence is not checked. `modelId` must be null, because `session/new` has no model field. `sessionRef` and `accountRef` must be null. Non-empty `availableCommands` or `configOptions` fail before the prompt.

`session/prompt` sends `{sessionId, prompt:[{type:"text", text}]}` and returns `{messageId}`. That message id is `nativeTurnRef`. The session id stays inside the adapter; the receipt keeps `nativeSessionRef` null. Acceptance of the prompt is not completion. Completion is a later `session/update`.

Conversation, controls, images, embeddings, generation mode, output format, and context refs are rejected before `session/new`, so they are not silently dropped. Authentication must be `native` and purpose must be `agent-task`. The prompt is one text block of at most 32768 bytes and must not contain NUL. There is no idempotency key and no automatic retry.

## Updates

`agent_message_chunk` and `agent_thought_chunk` append text. A full `agent_message` or `agent_thought` is emitted once, and only when that id has not already been emitted; a later replacement fails the turn. Adjacent text blocks are joined with no separator. Only content blocks with `type: "text"` are accepted. Annotations and any other content type fail closed. A compliant user-message echo is validated and ignored.

`state: "running"` and `state: "requires_action"` do not create a second start or an approval. The turn ends only on `state: "idle"` with `background` exactly `[]` and a known `stopReason`:

- `end_turn`, `max_tokens`, and `max_turn_requests` complete with that finish reason. `servedModel` is the adapter label `acp-session`, not a model reported by the agent. `usage` is `{}`.
- `refusal` and `error` fail the turn.
- `cancelled` cancels the turn.

An omitted stop reason, an unknown reason, or a missing background does not become `end_turn`. A non-empty background fails closed. Tool-call updates are not transcribed and fail the turn. Filesystem, terminal, and `$/cancel_request` requests fail closed. Dropping the stream does not interrupt the agent.

## Permission

`session/request_permission` stays unanswered until the host decides. The approval description is the permission title. Approve selects the unique `allow_once` option. Reject selects the unique `reject_once` option. The response is `{outcome:{outcome:"selected", optionId}}`. `allow_always` and `reject_always` are never selected. A non-null `subject` or an unknown option kind fails the request, with no selected outcome. The local approval window is five minutes. One approval can be outstanding.

One handshake and one prompt are allowed. A second activation fails before another request. Release before the terminal event is observed is refused.

## Qualification

Local Node v22.23.3: 110 tests passed, including 8 ACP tests. Strict TypeScript 5.9.3 passed. No live agent and no model call.

Session resume, session load, session close, MCP servers, system prompts, tool execution, and live qualification are outside this slice.
