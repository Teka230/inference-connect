# IC-8: Registry bridge

Fixture-only translation from an Inference Registry profile envelope into Connect policy metadata. The module does not open a socket, read a registry checkout, or select an engine. A catalog of several eligible profiles is a `registry ambiguity`, not a choice.

## Envelope

`loadRegistryCatalog` accepts at most 32 objects of `registry-bridge/v1`. Each object holds an `inference-profile/v1` profile and a Connect use context. The use context is host metadata stored beside the profile. It is not a Registry field and it is not a provider permission.

Capability identifiers are the 89 ids of `inference-capability-taxonomy/v1`, pinned in this repository. An unknown id fails at load. Resource inventories are checked and then ignored for eligibility. A constraint such as `required: true` does not grant or remove eligibility. Evidence refs that contain `://` must be `https` URLs without user information. Other credential material is outside this schema.

## Policy

`registryPolicy` requires a non-empty list of at most 16 pinned capability ids, a binding, and the same use context stored on the envelope. The binding must match engine, connector, profile, consumer, fingerprint, model, account, workspace and session. Engine version, protocol version and provider id stay on the profile and do not widen that match.

A capability is eligible when support is `native` (or `emulated` if `allowEmulated` is true), availability is `available`, authorization is `allowed`, qualification is `passed`, and a same-fingerprint proof of kind `contract_test`, `live_probe` or `observation` is already observed and unexpired. That proof's ref must be the `https` URL used as the policy source. The source is the lexicographically smallest such URL. `expiresAt` is the earliest expiry among those proofs. `reviewedAt` is the profile observation time, written as canonical millisecond UTC.

The returned decision `allowed` means those capability ids were eligible for the declared use context. It does not mean a provider contract permits that use. `policyGate` still has to match the binding, context, source and dates. A missing scope, a different use, a future observation, stale or non-URL proof, or an unknown capability produces no policy. A forged catalog object is rejected.

## Check

Node v22.23.3, 105 tests, `tsc` 5.9.3 with `--strict`. No live registry or engine was qualified.
