# IC-1C: Execution manager

In-memory coordinator for trusted adapters. Policy resolution is host-owned, not supplied by an untrusted request. A policy match is not legal clearance or proof of account ownership. Activation is host-supplied and checked for matching IDs; complete runtime validation, capability enforcement and actual connection binding remain pending.

The manager reserves the execution ID before activation, emits authorizing and started locally, consumes strictly consecutive adapter events, and never retries ambiguous starts. Adapter event sequences must continue after the manager's last sequence. On stream loss, the manager records disconnected; reconciliation requires an explicit native observation. Release is allowed only after a terminal state.

Pump stops at approval boundaries; decisions and interrupts do not imply native completion. The adapter must replay acknowledged lifecycle events on the next pump. This prototype does not implement durable storage, event replay buffers, approval deduplication, bounded operations, concurrent streaming/control or session ownership locks. Do not expose it to untrusted clients or use with real credentials before those gates are implemented.
