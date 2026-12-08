# IC-3F1 — Local model residency

Loading and unloading an Ollama model is not part of a chat turn. A host grant names the action. `deny`, or a grant for the other action, makes no HTTP call. Inference requests still omit `keep_alive`; cancelling a turn does not unload the model, and this operation does not cancel a turn.

The client can only call `/api/tags`, `/api/ps` and `/api/generate`. It has no pull, push, copy, create, delete or daemon-shutdown route. A model absent from `/api/tags` is not requested from `/api/generate`, so a missing name cannot turn into a download. Unloading a model that `/api/ps` does not list is skipped, so an unload cannot be the request that loads it. A generate body is exactly the model name, an empty prompt, `stream: false`, and one closed keep-alive value: `5m`, `30m`, `1h`, `-1` (indefinite), or `0` (unload). Any non-empty `response` fails the operation. The following `/api/ps` read is reported as `observed`, `absent` or `unknown`; an unreadable list is not rewritten into either of the first two.

Cloud names and `remote_host` / `remote_model` entries are refused before generate. `classifyOllamaActivation` returns a local attach offer or a refused cloud offer. Refusal is not a cloud client: there is no key, relay or fallback. A path segment `..` is rejected.

Loopback only. Node.js 22.23.3: `npm test` 108/108, including the previous 102, and strict `tsc` on `src/*.ts` passed with TypeScript 5.9.3. The fixtures do not start Ollama and do not prove that a given runtime honors keep-alive. Live qualification remains IC-3G. Compatibility routes, audio and decision handling are not part of this slice.

Reference: https://docs.ollama.com/api/generate ; https://docs.ollama.com/faq
