# IC-3G1: live Ollama discovery

One loopback observation of the existing inventory and connector discovery ports. No pull, load, chat, generate, or daemon shutdown. `npm test` does not run this probe. Repeat it with `npm run qualify:ollama-discovery` while Ollama is already listening on `127.0.0.1:11434`.

Observed 8 December 2026, 17:43 Europe/Paris, on Node.js 22.23.3. Ollama reported version `0.40.21`. No model was resident before or after the show calls.

## Installed identities

`GET /api/tags` returned four local names. Digests are the daemon's advertisements, not a new pin for later generation.

| Name | Digest | Family | Size | Quantization | Show |
| --- | --- | --- | --- | --- | --- |
| `qwen2.5-coder:7b` | `dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364` | qwen2 | 7.6B | Q4_K_M | HTTP 500, GGUF blob absent |
| `llama3.1:8b` | `46e0c10c039e019119339687c3c1757cc81b9da49709a3b3924863ba87ca666e` | llama | 8.0B | Q4_K_M | HTTP 500, GGUF blob absent |
| `minicpm-v:latest` | `c92bfad0120556eda311984f1ac2f0d0a589b8d68c4053c13486b526276aa205` | qwen2 | 7.6B | Q4_0 | HTTP 500, GGUF blob absent |
| `llama3.2:latest` | `a80c4f17acd55265feec403c7aef86be0c25983ab279d83f3bcd3abbcb5b8b72` | llama | 3.2B | Q4_K_M | observed |

A missing blob is not a usable model. The inventory records that show as `unavailable`. The connector discovery port rejects it with `HTTP status 500` and does not open a chat. Neither path downloads the blob.

## Qualified model

`llama3.2:latest` is the only name whose show succeeded. It is local (`remoteHint: false`). The digest matches the tags entry. Native capabilities are `completion` and `tools`. Reasoning controls are known, with the only value `false` and the same default, so discovery does not advertise `model.reasoning`. Declared context is 131072 tokens. Connector capabilities are `input.text`, `output.text`, `execution.streaming`, `output.json`, `output.json_schema`, and `tool.function_call`. Generation modes reported by the connector are `completion` and `raw`. Vision is not advertised.

## Refusals

`missing:test` is absent from tags. The inventory leaves the selection `unavailable` and does not need a successful show. Connector discovery rejects it with `configured local model not available`.

`llama3.2:cloud` is rejected by connector configuration with `invalid Ollama config` before any HTTP call.

The installed name and digest list was unchanged after the probe, and the resident list stayed empty.

## Still unqualified

This pass does not generate text, stream a conversation, exercise thinking or JSON, send an image, embed, call a tool, load or unload a model, or measure cancellation. Those remain IC-3G2 through IC-3G7. Three installed names still have no capability observation because their blobs are missing.
