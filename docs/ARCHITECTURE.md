# IC-0 — architecture decision record

## Boundaries

Inference Registry discovers and evaluates scoped capabilities and policy evidence. Inference Connect provides execution ports and lifecycle control. Registry is optional for the SDK but a configured host must verify its own permissions and live capability state before execution. An orchestrator chooses and coordinates work; the connector never silently chooses another provider. Applications own prompts, domain constraints and product state. No provider-specific or PetForge-specific code belongs in the core.

## Layers

Activator: trusted launch/attach configuration; never execute arbitrary command strings from a catalog. Track owned versus borrowed processes. Transport: bounded stdio/HTTP/RPC/SDK communication. Connector: implements provider operations and normalizes events without inventing features. Host: authorization, approvals, reconciliation and receipts. Registry bridge: scoped observation and policy metadata; no credentials. MCP is an optional agent tool plane, not a requirement for turns.

## Scope and policy

Use exact bindings (consumer, account, model, workspace, profile, session, activation, fingerprint). Separate technical support, runtime availability, user authorization, qualification and contractual eligibility. UsagePolicy records precise trigger, execution, authentication, billing, integration, distribution and purpose. Missing, stale, conditional or mismatched policy denies by default in the sample gate. The gate consumes trusted policy records; a URL or matching fingerprint alone is not proof of authenticity or legal compliance. Production policy verification, source authenticity, runtime authorization, identity binding and condition evaluation are future work. Do not copy native OAuth tokens or share subscriptions. No assertion that a particular provider permits a use is shipped. PetForge + Codex ImageGen remains unverified for third-party distribution.

## Events and approvals

Execution IDs and ordered local sequence numbers are independent of provider IDs. A native approval request must be presented faithfully, tied to the exact execution and native request, with expiry and explicit decision. Reject and approve events represent acknowledged native responses, not local clicks. No auto-approve, retry after ambiguous submission, or synthesized remote completion. Cancellation is a request until acknowledged; disconnect is nonterminal. Reconcile from authoritative remote status, never from a guessed local timeout. The reducer is deliberately small: one outstanding approval, no concurrent approvals, no streaming replay store, no durable state or deduplication. Reconciliation of a new remote approval requires a fresh native snapshot; the current reducer refuses when it cannot represent it.

## Conversations and artifacts

Native runtime is authoritative for history. A mirror is read-only and records revision/completeness. Never fabricate history when a protocol lacks it. Later session ports must handle separate creation, attach, read and resume capabilities; an invocation does not require persistent history. Artifact identity includes execution, native turn if known, MIME, byte length, digest and attribution. Native events/downloads preferred; workspace collection requires isolated paths, symlink/realpath checks, byte bounds and verification of actual bytes. Current reducer validates metadata only; it is not a secure file collector.

## Stress scenarios

- Stateless model: invoke and observe text without creating a native conversation.
- Native agent: start a turn, relay approval, collect artifacts and reconcile interruptions.
- ACP runtime: continuation may exist without readable history; support must be negotiated separately. Do not imply all ACP agents expose the same operations.

## Next

IC-1: runtime validation of untrusted data, finer-grained port declarations and contract conformance; IC-2: safe launch and transports; IC-3/4/5: Ollama, Codex App Server, generic ACP fixture-backed adapters; IC-6: approval and reconcile integration; IC-7: mirror and artifact collection; IC-8: Registry bridge; IC-9: live qualification; IC-10: Codpets migration. No live engine or commercial compliance qualification at IC-0.
