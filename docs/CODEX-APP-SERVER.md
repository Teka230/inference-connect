# IC-4: fixture Codex app-server adapter

One text turn over streams the host already owns. The adapter does not spawn `codex`, does not open a network connection, and does not execute a command, file change, or tool. Discovery reports only `input.text`, `output.text`, and `execution.streaming`. Those ids describe this adapter, not a live model probe.

This is not a live attach. The public app-server examples omit the `jsonrpc` member and use numeric request ids. This process uses the existing JSON-RPC 2.0 subset: the header is required, and outbound ids are strings. A stream from `codex app-server` is therefore outside this slice. The accepted methods are the stable ones exercised by the fixtures: `initialize`, the `initialized` notification, `thread/start`, `turn/start`, `item/agentMessage/delta`, `item/reasoning/textDelta`, `turn/started`, `turn/completed`, `thread/started`, `serverRequest/resolved`, `item/commandExecution/requestApproval`, and `item/fileChange/requestApproval`.

## Handshake and turn

`initialize` sends only `clientInfo` (`inference-connect`, `Inference Connect`, `0.1.0-alpha.0`). It does not send `capabilities`, so `experimentalApi` stays off. The result must be a plain object and is not interpreted. The client then notifies `initialized` before `thread/start`.

`thread/start` sends `{model}` and nothing else: no approval policy, sandbox, directory, or account. `turn/start` sends `{threadId, input:[{type:"text", text}]}` with the invocation prompt unchanged. A prompt above 32,768 bytes does not fit the transport frame and is rejected first. `profileRef` is required by the binding and is not transmitted. `sessionRef`, `accountRef`, and `workspaceRef` must be null; conversation, controls, images, embeddings, generation mode, and output format are rejected so they are not dropped silently. Authentication must be `native` and the purpose must be `agent-task`. Billing is not checked.

The turn id is `nativeTurnRef`. The thread id is checked against `thread/started` but is not copied onto the receipt: the execution manager keeps `nativeSessionRef` null. `servedModel` on a completed result is the model sent in `thread/start`, because this subset does not read a server-reported model. Usage is empty. `items` on a turn are ignored, so assistant text comes only from `item/agentMessage/delta`.

## Approvals

Command and file-change requests are relayed as `approval_required`. The description is the command, otherwise the working directory or the reason; for a file change it is `grantRoot`, otherwise the reason. The host chooses `approve` or `reject`. The adapter then answers `{decision:"accept"}` or `{decision:"decline"}`. It never sends `acceptForSession`, `cancel`, or an exec-policy amendment. No answer is sent until `decide`. The stream stops on the approval; the host finishes that stream, decides, then streams again for `approval_decided` and the rest of the turn. A local presentation window of five minutes is attached to the approval. That is not a deadline from the server.

`command/exec`, command output, dynamic tool calls, and any other method fail the turn. They are not copied into assistant text and they are not approved. A turn that ends while an approval is still unanswered fails closed. `turn/completed` with `interrupted` becomes `cancelled`; `failed` stays `failed` and does not invent a result. Unknown fields on an accepted method are rejected. Live `item/commandExecution/requestApproval` may include `availableDecisions`; that field is accepted and ignored. The host still answers only `accept` or `decline`.

## Limits

One handshake and one turn per connector. A second activation is rejected. Releasing before the terminal event is observed is refused, and dropping the stream does not interrupt the remote turn: there is no control port. Resume, fork, steer, images, and sandbox changes are not implemented.

Node 22.23.3: `npm test` passed 110 tests, including the previous 102, and strict `tsc` 5.9.3 passed. The fixtures do not start Codex. Live attach remains outside this slice.
