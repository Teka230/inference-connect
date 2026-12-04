# IC-3D1: Vision input and cumulative qualification

## Baseline qualification — 2026-12-04

Git direct DNS and archive retrieval were unavailable. Reconstructed all 20 source files, 16 test files and package.json from the IC-0 bundle and pinned GitHub blobs at 2a0c906e879f41516d669349cf1a9c9f74ad37b5. All 37 Git blob SHAs matched. Node 22.16.0 full suite: 88/88 PASS. The seven previously unexecuted structured-output and generate integration tests passed (3/3 and 4/4). TypeScript 5.8.3 strict source typecheck passed with local Node declarations via npm run typecheck -- --typeRoots /opt/nvm/versions/node/v22.16.0/lib/node_modules/ts-node/node_modules/@types. No source changes were needed for the baseline.

## Vision

Optional invocation.images accepts 1–4 inline PNG or JPEG entries with canonical base64 bytes and explicit MIME. Decoded byte limit is 1 MiB aggregate; serialized HTTP request limit is 4 MiB. No path, URL, data URI, download, capture or automatic file access. Header checks are not complete image decoding, dimension/resource validation or sanitization. The trusted host must authorize the actual bytes and apply safe decoding, pixel limits and privacy rules before submission. The current manager retains requests in memory, including images, after release; do not log or persist them by default.

Fresh /api/show must advertise vision, even if input.image is not listed in requiredCapabilities. Requiring input.image without images is rejected. Chat attaches images to the final user message only; explicit completion uses the top-level images field on /api/generate. Raw/infill and historical images are excluded. Existing thinking, options, structured output validation and event delivery are retained. Capability combinations are mapped but not proven effective on live models. No image generation.

After changes: 93/93 tests pass; strict source typecheck passes with the same local Node declarations. Five new tests cover base64/header/size boundaries, ordered distinct image payloads through manager + chat with history/thinking/JSON, completion mapping, and unsupported requests with zero inference dispatch. All HTTP tests use real local sockets and synthetic responses. No live model, no real provider calls, no GitHub Actions. Baseline qualification is complete for the automated suite, not a production or live-model GO.

References: https://docs.ollama.com/capabilities/vision ; https://docs.ollama.com/api/chat ; https://docs.ollama.com/api/generate
