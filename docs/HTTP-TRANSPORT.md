# IC-2C2: Local HTTP and NDJSON transport

Trusted host config supplies a loopback port and an allowlist of fixed GET/POST routes. JSON and NDJSON responses have explicit content types, total byte limits and a frame limit for NDJSON. Requests have a byte cap, concurrency cap and total timeout. Redirects are rejected. No credentials, remote URLs, custom headers, SSE or automatic retries.

The returned NDJSON iterator is lazy: callers must consume or close it. Cancellation or timeout stops local I/O, not necessarily execution on the server. Provider schema validation, policy and session handling belong to higher layers. Loopback is not proof of service identity or a security sandbox.

Local Node 22.16 qualification: 22/22 tests (11 IC-0, 7 stdio/JSONL, 4 HTTP fixtures); strict source typecheck for this subset passed. Full stacked integration not executed. HTTP fixtures use real loopback sockets but no inference provider.
