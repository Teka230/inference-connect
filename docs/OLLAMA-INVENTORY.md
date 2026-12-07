# IC-3A1: Passive runtime inventory

Separate exported inventory function. GET version/tags/ps and optional POST show for an installed exact name. No inference, pull, load, deletion or credential access. Bounded observations distinguish unavailable, invalid, not requested and observed (including empty inventories). Metadata is sanitized; raw model info and license text are not retained. Model-declared context and resident allocated context are independent. Digest, remote hints and native capabilities are observations, not attestations or connector qualification. Requests are not an atomic snapshot. Optional fields may be absent on older releases. This does not pin the digest of a later generation or integrate Registry yet. Native capability names are preserved rather than asserted executable.

Validation on Node 22.16: full local source/test suite 62/62; five new loopback fixtures, no real Ollama model. Strict source typecheck passes with Node declarations from the local ts-node installation. The project still needs pinned dev dependencies. No GitHub Actions.

References: https://docs.ollama.com/api/tags ; https://docs.ollama.com/api/ps ; prior capability audit.
