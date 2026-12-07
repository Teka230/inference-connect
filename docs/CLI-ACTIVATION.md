# IC-2B: One-shot CLI activation

A standalone local primitive for trusted host configurations. The executable, fixed argv, working directory and explicit environment are configured by the host. Prompt bytes travel only through stdin. No shell, inherited environment or automatic retry.

The runner drains both output streams and returns bounded UTF-8 stdout/stderr, captured byte count, exit code, signal and local status. Output, time and abort limits request TERM then KILL of the direct child. Unknown closure quarantines the config ID for this runner instance. A local close or exit code is not proof of remote completion or cancellation; the caller must reconcile before retrying ambiguous work.

Only CLIs that accept stdin prompts are candidates. No provider flags, authentication, session extraction, JSONL decoding, live event delivery, artifact attribution or process-tree supervision yet. This is not a sandbox, policy enforcement boundary or full connector. Host must enforce authorization and usage policy before invocation. Output may contain sensitive data; do not log it automatically.

Qualification: five synthetic tests and the eleven IC-0 tests passed locally on Node 22.16.0. Strict source typecheck with locally installed Node type declarations passed for IC-0 plus the new module. The stacked IC-1/IC-2A integration suite has not been run. No provider execution.
