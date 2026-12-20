# Anonymous eligibility and Sybil-resistance threat model

Status: Phase 20 design specification only. No identity service, token issuer,
network endpoint, credential, telemetry, or contribution uploader is implemented.

## Problem

Secure aggregation hides each participant's contribution from the coordinator,
but it does not prove that 50 contributions came from 50 independent Kiln
installations or people. A participant can create multiple installations,
reset a local profile, copy a profile, or automate synthetic clients. The local
one-contribution-per-release ledger is useful for accidental duplicate
prevention; it is not Sybil resistance and must never be described as such.

The goal is to limit duplicate participation without giving Kiln a stable
cross-release identity, collecting device fingerprints, or linking credential
issuance to redemption.

## Privacy and security goals

1. A redemption service can verify that a token is valid for one named release
   and has not already been spent, without learning a stable installation ID.
2. A token cannot be reused for a second contribution in the same release.
3. Tokens are unlinkable across releases by default; no cross-release
   pseudonym, hardware ID, account ID, IP-derived identifier, or fingerprint
   is placed in the contribution packet.
4. The issuer should not be able to link a redeemed token to its issuance
   interaction, subject to the selected protocol's documented trust and
   network assumptions.
5. Tokens are short-lived, release-scoped, purpose-bound, and carry no
   arbitrary metadata.
6. Below-threshold rounds abort. No individual contribution is released.
7. Opting out locally prevents future contribution generation. Receiving
   public signed intelligence releases remains independent of contribution.

## Threat actors and assumptions

Consider a malicious participant, a Sybil operator controlling many
installations, a malicious or compromised issuer, a curious or malicious
aggregation coordinator, collusion between issuer and coordinator, network
observers, replay attempts, compromised signing keys, and a local attacker
with write access to the Kiln profile.

Cryptography cannot prove that a contribution represents a truthful run or
that one human owns one installation. Anonymous eligibility can enforce a
scarce admission credential only if some trusted attestation or issuance policy
limits how many credentials can be obtained. If issuance is completely open,
an attacker can request many credentials. If issuance relies on accounts,
phone numbers, payment, hardware attestation, or IP reputation, those
mechanisms introduce privacy, accessibility, exclusion, and collusion risks.
These trade-offs must be explicit.

## Candidate architecture: Privacy Pass-style blind tokens

Use an established, reviewed Privacy Pass issuance construction rather than
inventing a blind-signature scheme or signing a client-chosen nullifier
directly.

Logical roles:

- **Client:** Kiln installation. Generates and stores random single-use
  tokens locally; checks local opt-out before any issuance or redemption.
- **Attester:** Applies a separately reviewed eligibility policy. It should
  disclose only the minimum attestation result needed by the issuer.
- **Issuer:** Issues cryptographically unlinkable tokens using a standardized
  Privacy Pass construction. It must not receive a stable Kiln installation
  identifier or contribution contents.
- **Redemption service:** Verifies token validity and enforces single use for
  the relevant release. It receives only the token and the fixed release
  context, not an installation ID.
- **SecAgg+ coordinator:** Receives protocol messages required by Flower and
  only releases an aggregate after the protocol's completion and cohort
  thresholds. It must not receive raw Kiln prompts, code, memories, traces,
  identifiers, or individual outcome vectors.

This architecture does not guarantee unlinkability if parties collude or if
network metadata, timing, TLS fingerprints, or small anonymity sets correlate
issuance and redemption. A deployment needs an explicit non-collusion model,
consistent public configuration, sufficient anonymity sets, and independent
privacy review.

## Token scope and replay model

A future token challenge should bind the token cryptographically to:

- a fixed protocol version;
- one exact collective release/round identifier;
- one fixed contribution purpose;
- a short validity window;
- one approved token type and issuer key set.

A token is single-use. Redemption must atomically mark it spent before the
client can submit a contribution. Repeated redemption, expired tokens,
wrong-round tokens, unknown keys, malformed tokens, and mismatched protocol
versions fail closed.

Do not add a client-selected stable identifier or a reusable nullifier to the
contribution packet. Any one-time replay marker must be derived and handled
according to the selected standardized token construction and scoped to one
round. Do not design a custom nullifier scheme without cryptographic review.

## What this does not solve

- It cannot establish one token per human or one token per physical device.
- It cannot guarantee a truthful client outcome.
- It cannot stop collusion between issuer, attester, coordinator, or network
  observers unless the deployment assumptions and mitigations support that.
- It cannot prevent an attacker from obtaining many credentials when the
  eligibility policy permits unlimited issuance.
- It cannot make IP addresses, timing, TLS metadata, or transport logs
  disappear.
- It cannot prevent a local administrator from deleting or modifying local
  state.
- It cannot replace differential-privacy accounting, secure aggregation,
  cohort thresholds, signed release verification, or human release review.

## Explicitly rejected approaches

- Stable device IDs, machine fingerprints, hardware serials, advertising IDs,
  account IDs, email addresses, phone numbers, or persistent public pseudonyms.
- IP address hashing as a supposedly anonymous identity mechanism.
- A plain Ed25519 signature over a client-generated nullifier where the issuer
  can see and later recognize that same nullifier at redemption.
- Reusing a token across releases or purposes.
- Treating the local Kiln profile privacy ledger as global Sybil prevention.
- Publishing per-client eligibility or redemption logs.
- Automatically uploading contributions or silently enabling a network path.
- Custom cryptographic blind-signature or zero-knowledge implementations.

## Operational requirements before implementation

1. Select a standardized Privacy Pass token type and a maintained, audited
   implementation. Review the protocol's current status, cryptographic
   dependencies, licenses, and supported runtimes.
2. Define the attester and issuer trust model, including whether they are
   independent, what each can observe, and what happens if they collude.
3. Decide what eligibility means and how issuance is rate-limited without
   creating a permanent identity registry. Document accessibility and
   exclusion impacts.
4. Specify key rotation, revocation, expiry, replay storage, outage behavior,
   and abuse response. Use short-lived round-scoped state only.
5. Threat-model network metadata, timing correlation, small anonymity sets,
   traffic analysis, and coordinator scheduling.
6. Test issuer/coordinator collusion, token replay, bulk issuance, key
   compromise, expiry, restart, concurrent redemption, and below-threshold
   rounds with synthetic participants.
7. Commission independent cryptographic and privacy review before connecting
   this design to real users.
8. Keep the uploader disabled until disclosure, meaningful user control,
   end-to-end privacy accounting, and the full deployment have been reviewed.

## Current implementation decision

Phase 20 records the threat model and candidate architecture only. Kiln keeps
its local preference and per-installation ledger as local guardrails, not as
proof of unique users. Flower remains an isolated synthetic experiment.
There is no issuer, attester, redemption endpoint, token implementation,
account system, telemetry, or contribution transmission.

## References

- IETF RFC 9576, The Privacy Pass Architecture:
  https://www.rfc-editor.org/rfc/rfc9576.html
- IETF Privacy Pass working group:
  https://datatracker.ietf.org/wg/privacypass/about/
- Flower SecAgg+ integration assessment:
  ./collective-secagg-integration.md

RFC 9576 describes unlinkable token issuance and redemption goals, but also
documents deployment-specific trust, non-collusion, anonymity-set, and
side-channel assumptions. Kiln must not claim the architecture provides
privacy merely because it uses a token. The actual deployment determines
the privacy properties.
