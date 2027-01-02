# Live Ollama generation (IC-3G2)

One opt-in pass through the existing execution manager and Ollama connector. No new contract. `npm test` does not set `INFERENCE_CONNECT_LIVE_OLLAMA` and does not open a socket.

```bash
npm run qualify:ollama-generation
```

Host: loopback `127.0.0.1:11434`, Ollama 0.40.21, Node v22.23.3. Observed 8 December 2026, 17:52 Europe/Paris.

The probe selects the first installed local name whose `show` reports `completion`. On this host that name was `llama3.2:latest`, digest `a80c4f17acd55265feec403c7aef86be0c25983ab279d83f3bcd3abbcb5b8b72`.

Both turns required `output.text` and `execution.streaming`, and set `controls.maxOutputTokens` to 24.

1. Prompt `Reply with the single word ping.` The stream was one `text_delta` (`Ping`) then `completed`, finish reason `stop`. The served model was `llama3.2:latest`, `nativeSessionRef` was null, and no reasoning trace was observed. The manager receipt was `completed`. Release returned the borrowed connection.
2. Same connector, new execution. The caller-owned conversation had system `Answer with one word.`, history `Reply with the single word ping.` / `ping`, and prompt `Reply with the single word pong.` The stream was one `text_delta` (`pong`) then `completed`, finish reason `stop`, same served model.

Installed names were unchanged. The probe did not pull a model, emit a tool call, or emit a reasoning delta.

After the second turn, `/api/ps` showed `llama3.2:latest` resident: runner `llamacpp`, processor GPU, context 16384, reported size 4020900986 bytes, expiry `2026-12-08T17:56:05+01:00` (the daemon's default keep-alive). Connect did not unload it. The host then ran `ollama stop llama3.2:latest`. `/api/ps` was `{"models":[]}` afterward. Unload remains IC-3G6.

Both turns, including the load, finished in about 3.3 seconds.

Thinking, JSON schema, vision, embeddings, tools, cancellation, and load/unload stay in later lots.
