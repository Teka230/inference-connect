# IC-2C1: JSONL and bidirectional JSON-RPC

Bounded UTF-8 JSONL byte framing, newline-delimited JSON-RPC requests, responses, notifications and inbound requests. The peer owns the supplied streams. Outbound IDs are unique strings, inbound request IDs may be strings or safe integers. No batch or null-ID support. The generic handler is not an approval policy: the host must validate native requests and obtain consent. Without an inbound handler the peer returns method-not-found, never automatic approval.

Abort or timeout rejects only the local wait. Late responses are ignored; no retry or remote cancellation is implied. Stream EOF or malformed envelopes reject pending calls. Incoming asynchronous handlers are bounded in count but have no handler deadline or cancellation yet. Notifications require synchronous handlers. The caller must drain process stderr separately and manage process lifecycle. This transport does not implement a Codex or ACP handshake. The fixture-backed Codex subset is separate: see [CODEX-APP-SERVER.md](CODEX-APP-SERVER.md). The fixture-backed ACP subset is [ACP](ACP.md).

Local Node 22.16 qualification: 7 transport tests and 11 IC-0 tests passed, including a real synthetic child process. Strict source typecheck passed for this subset. Full stacked integration not yet tested. No provider calls.
