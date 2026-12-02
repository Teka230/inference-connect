# IC-1B: JSON boundary validation

Explicit parsers for invocation, binding, usage policy, approval, artifact and execution event. Reject unknown keys, invalid enums, malformed timestamps and oversized strings/arrays. Callers must invoke parsers on decoded JSON before lifecycle/policy processing. Structural validation does not establish provenance, enforce permissions, validate reference ownership or qualify providers. No transport parser or execution manager yet. The canonical timestamp format is UTC ISO with milliseconds.
