# Inference Connect

Provider-neutral execution and conversation connector contracts. IC-0 alpha: original, dependency-free TypeScript contracts and pure lifecycle/policy functions. No engines are invoked. No Codpets code is copied.

The fixture Registry bridge is described in [registry bridge](docs/REGISTRY-BRIDGE.md).

The fixture-backed ACP adapter is described in [ACP](docs/ACP.md).

Approval recovery after a disconnect is described in [approval reconciliation](docs/APPROVAL-RECONCILE.md).

The read-only conversation mirror and verified artifact collection are described in [mirror and artifacts](docs/MIRROR-ARTIFACTS.md).

The consumer migration gate is described in [consumer migration](docs/CONSUMER-MIGRATION.md).

Loopback Ollama text generation can be qualified without a new contract. See [live generation](docs/OLLAMA-LIVE-GENERATION.md). `npm test` does not contact the daemon.

## Run

Node >=22.16.0: `npm test`. With TypeScript installed separately, `npm run typecheck` checks the source in strict mode. Package publication is disabled (`private: true`).

## Design

See [architecture](docs/ARCHITECTURE.md). Tool calls are proposals: the host authorizes and executes them, and Connect only sequences that cycle. See [tool calling](docs/TOOL-CALLING.md). Loading or unloading an Ollama model is a separate host-granted operation: it never downloads, deletes, or stops the daemon. See [residency](docs/OLLAMA-RESIDENCY.md). A fixture-backed Codex app-server adapter can relay one text turn and native approval requests over host-supplied streams. It does not launch Codex. See [Codex app server](docs/CODEX-APP-SERVER.md). Apache-2.0 applies to this original code, not to third-party services, credentials or model licenses.
