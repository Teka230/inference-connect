# IC-3E — Tool calling

Inference Connect can now carry a tool proposal from a model back to the host, record the host's authorization, and replay the host's result on a later turn. It still does not execute tools. A declaration is not permission, permission is not execution, and execution is not success.

## Responsibilities

The model proposes a call. The host decides and performs it. Connect checks the declaration, the arguments, the grant and the round limits, then preserves the outcome for the next model request. An application-specific tool such as `create_orb` or `get_temperature` stays in the host. No command runner, shell or provider fallback is added here.

Provider-native approvals, such as a Codex approval request, remain a separate event. A tool grant does not approve a native agent action, and a native approval does not execute a declared tool.

## Declaration

A tool is a name, a description and a parameters schema. The schema uses the same bounded JSON Schema subset as structured output. Names match `^[A-Za-z][A-Za-z0-9_-]{0,63}$`. The catalog is provider-neutral: Ollama receives it as `tools[].type = "function"`, and another connector can map the same catalog later.

An invocation may include `tools` only together with the required capability `tool.function_call`. Tools are incompatible with embeddings, raw generation, images and structured-output mode in this version. A model that does not advertise `tools` never receives a chat request.

## Proposal and validation

A proposal is `{callId, name, arguments, dependsOn?}`. Connect rejects the whole batch, without retaining it, when a tool is unknown, arguments do not match the schema, a call id is duplicated, a dependency is unknown or cyclic, or the host's `maxCalls` limit is exceeded. Ollama object arguments and JSON-string arguments are both accepted. Malformed provider frames produce no `tool_calls` event and no `completed` event.

`tool_calls` is a stream event. Text and reasoning keep streaming; the proposal is emitted once, before completion. The execution receipt does not retain event payloads, so the host must read the stream. `pump` discards it, as it already discards text.

## Authorization

`createToolExchange` applies one of three host grants:

| Policy | Valid proposal |
| --- | --- |
| `always_ask` | `awaiting_approval` until the host approves or rejects that call |
| `preauthorized` | `authorized` only for names on the host's list; every other name is `rejected` |
| `deny` | `rejected` |

`decide('approve')` moves a call to `authorized`. `begin` records that the host has started. Neither call runs the tool. `succeed` and `fail` record the outcome the host reports. A cancelled or rejected call cannot later be reported as completed.

## Several calls

The host sets `maxCalls` (1–16), `maxIterations` (1–8) and `allowParallel`. Independent calls may run together only when `allowParallel` is true. A dependency cannot begin until the calls it names have completed; a failed, rejected or cancelled dependency cancels the calls that were still waiting on it. One batch may finish with mixed outcomes. `reinject` returns the provider-neutral transcript only after every call is terminal:

```json
{"callId":"call-001","status":"completed","result":{"temperature":22.8,"unit":"celsius"}}
```

The host passes that transcript as `toolFollowUp` on the next invocation. For Ollama, Connect appends the assistant proposal and one `role: "tool"` message per outcome. It does not start that next request by itself. `advance` opens another round and fails once `maxIterations` is reached, which stops a model from looping the same exchange. Cancelling a batch is rejected if any call in that batch is already terminal, so a completed result is not rewritten.

`cancel` records the host's decision. It does not interrupt the host's own executor; the host stops that work first. A result reported after cancellation is refused.

## Qualification

Node.js 22.23.3, `npm test`: 110/110, including the previous 102 tests. New coverage checks unknown and ill-typed calls, the three grants, the separation between authorization and success, parallel and dependent calls, partial failure, cancellation, the iteration cap, stream delivery, thinking alongside a tool call, and a simulated Ollama round trip. The temperature result in that test is supplied by the test, not by a sensor and not by the connector. No live Ollama process, credential or model call is used. Live qualification remains IC-3G.

`tsc --noEmit --strict` on `src/*.ts` passed with TypeScript 5.9.3 using the flags from `npm run typecheck`.

Reference: https://docs.ollama.com/capabilities/tool-calling
