# IC-6: approval and reconcile integration

The host decides approvals and reads the native state after a disconnect. A call to `decide` or `interrupt` acknowledges the command only. The adapter emits `approval_decided`, `cancel_requested`, or the terminal event on the next stream. Text emitted while an approval is outstanding disconnects the run and leaves the approval in place.

`reconcile` receives the manager's last applied sequence and must return the next `reconciled` event. A local disconnect consumes a sequence the adapter did not emit, so the adapter cannot guess that number. The returned sequence has to be exactly one past the supplied cursor. Any other event leaves the run disconnected.

Returning to `awaiting_approval` requires a fresh approval snapshot on that event: the same execution, a non-empty id, and an expiry strictly after the event time. A snapshot kept from before the disconnect is not reused, including when it is still unexpired. A later snapshot replaces it. `running`, `cancelling`, and the terminal remote states carry no approval; one attached to those events is rejected. The receipt includes the pending approval while one is outstanding, so the host can decide after recovery. The receipt copy is detached from the adapter's object.

Streaming holds the execution lock. `decide` and `interrupt` wait until that stream returns. A thrown decision or interrupt records `disconnected` and keeps the last approval until a native observation clears it or replaces it.

This slice does not add durable storage, approval deduplication, concurrent control during a stream, or a live provider. Local Node v22.23.3: 108 tests passed, including 6 approval and reconcile tests. Strict TypeScript 5.9.3 passed.
