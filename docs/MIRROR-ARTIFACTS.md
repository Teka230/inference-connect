# IC-7: Mirror and artifact collection

Fixture-only record of observed conversations and checked artifact bytes. No engine is contacted, and no history is invented from an invocation prompt.

## Mirror

`createConversationMirror` stores one observation per binding and external session. `parseConversation` accepts `conversation/v1` only: known keys, a null or bounded revision, a canonical millisecond UTC timestamp, completeness `complete`, `partial` or `unknown`, and at most 128 messages. Each message has a unique id, a role of `user`, `assistant`, `tool` or `system`, and nonempty text of at most 65536 bytes. The combined text is at most 262144 bytes.

The same revision, including a pair of null revisions, is idempotent when the body is identical. The first `observedAt` is kept. A different body is a conflict. A null revision cannot replace a known revision. A different revision replaces the stored messages; it does not merge them. `read` returns a clone, or throws `mirror miss`. It is not session resume.

## Artifacts

An execution event may carry artifact metadata with attribution `unverified` and at most 1048576 bytes. A `verified` attribution or a larger length is an invalid event. The reducer applies the same checks. `parseArtifact` still accepts a verified record, because that is the collector's output, not an event claim.

The manager keeps at most 32 metadata records, in event order. A duplicate id or a 33rd artifact fails the stream closed and leaves the earlier records in place. The receipt lists ids only. Bytes are not retained.

`listArtifacts` requires the artifact port to echo those records, in the same order and with the same unverified metadata. `fetchArtifact` hashes the returned `Uint8Array`. The length and SHA-256 must match. The caller receives a verified clone and a copy of the bytes. The stored metadata stays unverified. A mismatch leaves the receipt unchanged. An unknown id is rejected before the port is called. List and fetch wait until the event stream releases the execution.

`collectWorkspaceArtifact` reads one regular file under a real directory. The root must be a POSIX absolute directory and must not itself be a symlink. Each path segment is checked with `lstat`; `.`, `..`, absolute paths and any symlink are rejected before the file is read. The final open uses `O_NOFOLLOW`. A file larger than 1048576 bytes is rejected before its body is returned. The content reference is the checked relative path. The digest is the SHA-256 of the bytes actually read, including an empty file. Errors use fixed `artifact …` messages and do not include the path or a symlink target. The manager does not call this helper.

## Check

Node v22.23.3, 106 tests, `tsc` 5.9.3 with `--strict`. No live provider was qualified.
