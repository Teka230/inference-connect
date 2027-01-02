# Live Antigravity generation (IC-AGY-2)

One opt-in pass through the existing execution manager and `createAntigravityConnector`. `npm test` does not set `INFERENCE_CONNECT_LIVE_AGY` and does not spawn `agy`.

```bash
npm run qualify:antigravity-generation
```

Host: macOS arm64, Node v22.23.3, executable `/Users/teka/.local/bin/agy`. Observed 18 December 2026, ~22:59 Europe/Paris.

## Observed turn

- `executionId`: `exec-agy-live-1797631160310`
- Prompt: `Reply with the single word ping.`
- Flags: `--input-format stream-json --output-format stream-json --disable-slash-commands --print-timeout 45s --print=`
- `stdin`: `{"event":"user","message":{"role":"user","content":"Reply with the single word ping."}}`
- Output: streamed `text_delta` (`ping`), then terminal `result` with `status: "SUCCESS"`.
- Final receipt state: `completed`
- `servedModel`: `antigravity-cli`
- `finishReason`: `stop`
- `usage`: `inputTokens: 27534`, `outputTokens: 23`, `cachedInputTokens: 0`, `totalDurationNs: 10031812000`
- `reasoningTraceObserved`: `false`
- Total test duration: `12317 ms`
- Owned child process released cleanly via `activation.release(...)`.

## Scope and limits

- `--dangerously-skip-permissions` is never passed.
- Tool calls and permission requests fail closed in this slice.
- Native session resume (`--conversation`) and `SessionPort` remain `IC-AGY-3`.
