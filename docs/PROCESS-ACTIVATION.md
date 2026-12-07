# IC-2A: Local process activation

Trusted host config selects absolute executable, argv, cwd and explicit environment. No shell or inherited environment. Only owned stdio spawn is implemented; borrowed attachment is deliberately rejected. Spawn acknowledgement is not handshake readiness. Release terminates the direct child with bounded TERM/KILL waits; descendant process-tree management is not implemented. The host must consume stdout/stderr and close stdin as appropriate. Do not expose host configuration or raw child handles to untrusted callers. This is a local primitive, not a sandbox or authorization boundary.

Tests use only synthetic Node child processes. Real agent qualification is deferred.
