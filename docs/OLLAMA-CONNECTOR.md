# IC-3: Ollama local text connector

Attach to an already-running local-only daemon, not a process owned by Connect. The trusted host supplies one exact tagged model and must verify local-only configuration before setting localOnlyConfirmed=true (Ollama documents OLLAMA_NO_CLOUD=1 and disable_ollama_cloud in server.json). This flag is a host assertion, not attestation. Loopback and name/metadata checks alone do not prove that inference stays local. No pull, cloud or credential handling.

Discovery reads GET /api/tags and POST /api/show for the configured model and checks completion capability. Invocation sends a single user message through POST /api/chat with stream=true. The first valid frame acknowledges start; only done=true can yield completed. Model identity is checked on every frame; no substitutions. Text deltas are exposed on EventPort; native sessions, approvals, tool calls, artifacts, thinking and usage are not implemented. Completion indicates the server reported the response finished, not that its content satisfies the task. The host must enforce a trusted usage policy and validate external requests.

One lease/run per connector instance. Events start after the manager's authorizing/started sequence (2). Stream truncation, abort or invalid frames leave the execution unconfirmed and quarantine the instance. dispose() cleans up local I/O but does not stop the borrowed daemon or guarantee remote cancellation. Host must resolve uncertainty before a new invocation. There is no replay or reconciliation port.

Known integration gaps: the existing Execution Manager consumes but does not expose text deltas to its caller; this PR tests the connector ports and lifecycle reducer directly, not the manager. Model metadata can change between discovery and start. There is no independent attestation, no full binding authorization or cross-instance concurrency lock, and no Registry publication. Do not expose raw ports to untrusted callers.

References: https://docs.ollama.com/api/tags ; https://docs.ollama.com/api/chat ; https://github.com/ollama/ollama/blob/main/docs/api.md ; https://docs.ollama.com/faq

Qualification: six new fixture tests with real loopback sockets passed. Local subset: 28/28 (11 IC-0, 7 stdio, 4 HTTP, 6 Ollama). Strict source typecheck for this subset passed. Full stacked suite and live Ollama qualification not run.
