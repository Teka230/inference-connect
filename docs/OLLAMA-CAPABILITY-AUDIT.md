# Ollama capability audit — IC-3 expansion

Reviewed 2026-12-03. Scope: official native API, compatibility APIs, CLI, model lifecycle and current Connect/Registry adapter source. This is a design inventory, not live qualification of any Ollama installation. Documentation and installed versions can differ.

## Findings in the existing code

- Connect `src/ollama.ts` at f4f3f9e advertises only text input, text output and streaming; it sends one user message to /api/chat. It ignores message.thinking and terminal usage/finish metadata. The provider may think by default even though Connect offers no thinking control.
- Registry `src/adapters/ollama.ts` on feat/ir-6c-explorer-demo maps completion, vision, tools, embedding and thinking flags. It does not import the model-specific thinking control values/default, runtime version, digest, or actual allocated context. These flags describe discovered support, not executable Connect capabilities.
- Connect Invocation lacks typed reasoning, sampling, output formats, message history and structured attachments. Event lacks reasoning/tool/usage payloads. Execution Manager consumes text deltas without exposing them. This is a common-contract issue, not just an Ollama issue.
- Current completion handling treats any done=true as completed without preserving done_reason, and the manager leaves servedModel unknown. Preserve stop/length/tool-call/error semantics rather than treating a terminated generation as business success.

## Inventory and rollout

| Surface | Official route or interface | Candidate contract / scope | Status in Connect |
| --- | --- | --- | --- |
| Installed version | /api/version | Runtime identity and compatibility | missing |
| Installed models | /api/tags | resource.models; digest, family, size, quantization | selected-model lookup only |
| Model metadata | /api/show | capability flags, model_info, license, parameters, minimum version when present | completion check only |
| Loaded models | /api/ps | resident models, allocated context, VRAM and expiry | missing |
| Chat | /api/chat | typed messages, streaming or buffered result | single user text, streaming only |
| Raw completion / infill | /api/generate | prompt, system, suffix, raw/template where supported | missing |
| Thinking | think + /api/show thinking.values/default | model.reasoning, model.reasoning_effort; distinct reasoning channel | missing |
| Runtime controls | options | model.sampling, model.context_limit, model.output_limit; typed limits | missing |
| Structured output | format=json or schema | output.json, output.json_schema; independent validation | missing |
| Vision | messages[].images / generate.images | input.image, authorized bounded media bytes | missing |
| Tool calls | tools, message.tool_calls and tool results | tool.function_call; host-authorized execution and replay | fixture proposal and replay; no auto-execution, no live qualification |
| Embeddings | /api/embed | output.embedding; scalar/batched input, dimensions, truncation | missing |
| Usage and performance | final response metadata | observability.usage, latency, served_model; cache counts and finish reason | discarded |
| Token probabilities | logprobs, top_logprobs | optional typed output metadata; API/model-specific | missing |
| Model residency | keep_alive, load/unload, /api/ps | separate lifecycle/administration; not turn cancellation | fixture load/unload for an installed local model; chat does not send keep_alive |
| Model management | pull, push, create, copy, delete; import / Modelfile | separate authorized management surface, no automatic mutations | not implemented; residency has no pull or delete route |
| External retrieval | /api/web_search, /api/web_fetch on ollama.com | authenticated external tools, not local-only | missing |
| Official cloud | direct API key; signed-in local relay | separate activation offers, billing/auth/network scopes | classified and refused; no cloud client |
| Compatibility | /v1/chat/completions, /v1/completions, /v1/embeddings, /v1/responses, /v1/messages, model list/detail | separate protocol surfaces, no blanket parity | missing |
| Audio | documented CLI speech, OpenAI-compatible transcription/translation routes | input.audio, output.audio candidates; confirm runtime/model/route | missing |
| Decision | CLI --ask/--choice/--level; System One reference linked by embed docs | classification/scoring/choice; version-gated capability family to design | missing |
| External agent activation | ollama launch integrations, ollama serve/run | separate activators; agent capabilities owned by actual agent | missing |

Do not infer image generation, video, document-native input, reranking, native conversation resume, MCP or arbitrary tool execution from vision or text completion alone. The newer speech and decision guide URLs were unavailable during this audit; the official CLI and compatibility references document the candidate features. No general support claim until versioned protocol and live probes establish it.

## Thinking contract (priority)

Discover exact boolean/string choices and default from /api/show when present. [false] is explicit no-thinking metadata. Omitted thinking metadata is unknown control support, not false. Older runtimes may expose a thinking flag without choices. Detect inconsistent metadata and preserve unknown; do not infer all named levels from the model family. Native think=true/false can act as compatibility requests rather than exact choices, and an unsupported level may silently resolve to a default. Connect strict mode must reject unsupported exact requests before dispatch; an always-thinking model must not be presented as supporting off. Distinguish requested mode, reported mode (if reported), and observable trace; do not fabricate effective effort.

Expose model-defined controls in Registry with passive evidence and exact model/version/digest scope. Keep discovery independent of Connect implementation status. Add typed invocation options and a separate reasoning_delta event to the common contract, update validation/reducer, and expose events to the caller. Reasoning traces are provider-emitted content, not verified explanations; no automatic trace logging or durable retention. Preserve interleaved thinking and text independently, including mixed chunks. Support usage metadata and actual finish reason. No hidden prompt rewriting or fallback.

## Qualification plan

- IC-3A: passive version/tags/show/ps inventory, model digest and runtime-specific capability/control metadata, unknown/unsupported distinction and Registry adapter convergence. No pull/load/inference during discovery.
- IC-3B: shared typed request controls and event delivery, thinking stream and usage/finish metadata. Test boolean, named, always-on, explicitly unsupported, absent and malformed controls; invalid levels cause zero chat calls; mixed chunks; local disconnect; exact model mismatch; manager returns events without silent loss.
- IC-3C: typed history (caller-owned, no invented native session), system instructions, generate/infill, sampling, truncation and structured outputs with output validation. Test unsupported options and invalid/incomplete schema results.
- IC-3D: vision and embedding ports. Test bounded attachments, MIME/base64, multi-image requests, finite vectors and shape/dimension mismatch; reject unsupported model/route combos.
- IC-3E: tool proposal/result replay; no auto-execution, explicit allowlists/approvals, parallel calls and bounded follow-up turns. Test tool-call plus thinking and malformed arguments. Implemented against fixtures; live Ollama qualification stays in IC-3G.
- IC-3F: model lifecycle, safe local activation and optional cloud offers under distinct policy, then compatibility/audio/decision extensions based on versioned evidence. No implicit downloads, deletion, cloud fallback or shared daemon shutdown. IC-3F1 implements explicit local load/unload only. Compatibility, audio and decision remain unbuilt.
- IC-3G: live qualification matrix with exact runtime/model digest, hardware, context configuration, positive and negative probes, combination tests (thinking+tools/vision/schema), latency, throughput, memory and privacy checks. Fixtures are not live model qualification. IC-3G2 records one loopback text stream and one caller-owned follow-up in [OLLAMA-LIVE-GENERATION.md](OLLAMA-LIVE-GENERATION.md). Thinking, vision, tools, residency and cancellation remain separate lots.

Registry must distinguish advertised model support, observed runtime support, connector implementation, authorization and qualification. Do not equate protocol compatibility with capability parity or local server address with local inference.

## Sources

- https://docs.ollama.com/llms.txt
- https://docs.ollama.com/capabilities/thinking
- https://docs.ollama.com/api/chat
- https://docs.ollama.com/api/generate
- https://docs.ollama.com/api/embed
- https://docs.ollama.com/api/tags
- https://docs.ollama.com/api/ps
- https://docs.ollama.com/api/usage
- https://docs.ollama.com/capabilities/vision
- https://docs.ollama.com/capabilities/tool-calling
- https://docs.ollama.com/capabilities/structured-outputs
- https://docs.ollama.com/capabilities/web-search
- https://docs.ollama.com/api/openai-compatibility
- https://docs.ollama.com/api/anthropic-compatibility
- https://docs.ollama.com/context-length
- https://docs.ollama.com/cli
- https://docs.ollama.com/modelfile
- https://docs.ollama.com/cloud
- https://docs.ollama.com/faq
- https://github.com/ollama/ollama/blob/main/api/types.go
- https://github.com/ollama/ollama/blob/main/docs/api.md
