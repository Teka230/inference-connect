# IC-10: Consumer migration gate

Host-declared profile check before an application can receive a Connect binding. The loader does not read another repository, launch an engine, or accept a path, token, or file. At most eight profiles may be declared. Identifiers and fingerprints are opaque, unique, and cannot encode a path.

## Profiles

`user-profile` and `inherited-process` use native authentication and have no preflight. `migrationBinding` blocks both. A preflight attached to either one is invalid at load, so it cannot unblock them.

`isolated-runtime` uses authentication `none`, a null account, and a `migration-preflight/v1` observation. `dedicated-account` uses `external-session` and an opaque account reference, plus the same observation. The observation must disable exactly `apps` and `shell`, and record empty inventories for `apps`, `hooks`, `mcp`, `plugins` and `skills`, in that order. Its timestamp is canonical millisecond UTC, already observed, and unexpired.

## Binding

A matching request names the profile, binding, connector, activation, engine, model, and workspace. The workspace is null or opaque. There is no session field. The returned binding has `sessionRef: null` and the profile's account reference. It still has to pass the usage-policy gate. A missing profile, a stale observation, a repeated fingerprint, or a forged catalog produces no binding.

This gate does not migrate an application. It only admits a preflighted isolated runtime or a preflighted dedicated account.

## Check

Node v22.23.3, 104 tests, `tsc` 5.9.3 with `--strict`. No live engine was qualified.
