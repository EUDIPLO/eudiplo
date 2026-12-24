---
title: Event Register Format
description: Fields, event types, hash recipe and JSON Lines export of the event register, and how to verify an export without EUDIPLO.
---

# Event Register Format

The exact format of the [event register](../concepts/event-register.md): the fields of an event, how its hash is computed, the event types, and the export. Everything here is enough to verify an export without EUDIPLO.

## Event

```json
{
  "eventId": "6f1c0e8a-6f0e-4a3e-9a63-8f5c1d1b2a77",
  "tenantId": "acme",
  "sequence": 42,
  "timestamp": "2026-12-01T10:15:30.123Z",
  "sessionId": "0b8f4a52-1e0c-4d7e-8d0e-3c8d6e5f9a10",
  "reference": "case-42",
  "type": "credential.signed",
  "outcome": "success",
  "reason": null,
  "details": {
    "credentialConfigurationId": "pid",
    "format": "dc+sd-jwt",
    "keyChainId": "c3f24b6e-9b71-4b62-8d37-5f1a2c9e47ad",
    "kmsProvider": "db",
    "algorithm": "ES256",
    "credentialDigest": "sha-256:9f2c…"
  },
  "prevHash": "5d0f…",
  "hash": "a41b…"
}
```

| Field | Content |
| --- | --- |
| `eventId` | UUID of the event |
| `tenantId` | The tenant whose register holds it |
| `sequence` | Position in the tenant's register: 1, 2, 3 … without gaps |
| `timestamp` | When the event was recorded, UTC, always `YYYY-MM-DDTHH:mm:ss.sssZ` |
| `sessionId` | The session, or `null`; kept after the session is deleted |
| `reference` | The session's `reference` from the offer request where the recording step has the session at hand, else `null`; always `null` in the events of [presentations](../concepts/event-register.md#presentations) and in events recorded with [`EVENT_REGISTER_REFERENCE=false`](../concepts/event-register.md#personal-data) |
| `type` | One of the [event types](#event-types) |
| `outcome` | `success` or `failure` |
| `reason` | Why the step failed, as a general text ([Reasons](#reasons)), or `null` |
| `details` | Object with the fields of the type, or `null`. Identifiers, outcomes and digests only |
| `prevHash` | `hash` of the tenant's previous event; 64 zeros for sequence 1 |
| `hash` | See [Hash](#hash) |

Absent values are `null`, never left out. A **digest** in `details` is `sha-256:` followed by the lowercase hex SHA-256 of the value: of a string's UTF-8 bytes, of a byte string (such as a CWT) as is, otherwise of its RFC 8785 JSON. `payloadDigest` is keyed instead: `hmac-sha-256:` and the hex HMAC-SHA-256 of `<tenantId>|<RFC 8785 JSON of the payload>` under a 32-byte key derived with HKDF-SHA-256 (empty salt, info `eudiplo-event-register-keyed-digest`) from the instance's encryption key, so it cannot be tested against guessed claims. The `answerDigest` of `claim_source.called` is keyed the same way, over the RFC 8785 JSON of the source's answer. The `datasetDigest` of `deferred.approved` and `deferred.rejected` is keyed the same way, over the RFC 8785 JSON of the transaction's `datasetDigest` as the [approval API](../issuance/deferred-issuance.md#approve-before-issuance) shows it, a string in double quotes. The `presentedDigest` and `sourceDigest` of `subject_binding.checked` are keyed the same way, over the base64url SHA-256 of the session ID, a zero byte and the normalised value; the session stores the same digests. The payload is, for an SD-JWT VC, the JWT payload before selective disclosure is applied (`iss`, `iat`, `exp`, `vct`, `cnf`, the claims and `status`); for an mdoc, `docType`, the claims by namespace, the `deviceKey`, `validityInfo` (`signed`, `validFrom`, `validUntil` as ISO strings) and `status`. The `configurationDigest` of `credential.prepared` covers the stored credential configuration. The one of the presentation events is keyed the same way as `payloadDigest`, over the RFC 8785 JSON of the stored presentation configuration without `createdAt`, `updatedAt`, `tenant`, `tenantId`, `webhookEndpoint` and members that are `null`, because the configuration can hold values a claim must have and transaction data. Compare two of them to see whether the configuration changed in between.

## Reasons

`reason` is meant for people; its wording can change between releases. Evaluate `type`, `outcome` and `details` instead. The register is never pruned, so `reason` does not repeat text that came with a request, a claim source answer or an API call. These events have a general text only:

| `reason` | Event | Where the cause is |
| --- | --- | --- |
| One text per known error code, `The request was refused` for any other code, `Internal error` for an unexpected error | `issuance.rejected` | Server log, session log; at the credential endpoint, except for `Internal error`, also the session's [`lastIssuanceError`](session-outcome.md#failed-credential-requests) |
| `The wallet attestation was refused` | `wallet_attestation.checked` | Server log, session log |
| `The presentation could not be verified`, or that its session is expired or cancelled | `presentation.verified` | `errorReason` and [`outcome`](session-outcome.md) of the presentation session in `details.presentationSessionId`; session log; for a failed check also the server log |
| `The presentation could not be verified`, `The wallet returned an error` | `presentation.rejected` | `errorReason` and [`outcome`](session-outcome.md) of the session; session log; for a refused presentation also the server log |
| `The result could not be delivered` | `presentation.result_delivered` | Server log; `lastError` of the [webhook event](webhooks.md#event-api) `details.webhookEventId`, while it is stored |
| `The claim source call failed` | `claim_source.called` | Server log, session log |
| `The sign-in at the authentic source failed` | `authentic_source.authorized` | Server log, session log |
| `The transaction was marked as failed` | `deferred.failed`, when an operator marked it failed | Session log; `errorMessage` of the [deferred transaction](../issuance/deferred-issuance.md#3-complete-or-fail-the-transaction), until the transaction is deleted |
| `Signing the credential failed` | `credential.signed` | Server log ([When signing fails](../operate/kms.md#when-signing-fails)) |

The [session log](../operate/logging.md#session-logs) is off by default. Where the table names the server log, the cause is there at the level `warn` or `error`. The other events name the cause in `reason` itself: it comes from the tenant's configuration (`key_attestation.checked`, `subject_binding.checked`), from a fixed list, or, for `status_list.pushed`, from the publication target.

## Hash

`hash` is the lowercase hex SHA-256 of the UTF-8 bytes of the [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) (JSON Canonicalization Scheme) serialization of the event **without** its `hash` member: the eleven other members, sorted by name, no whitespace.

An event verifies when its recomputed hash equals `hash`. A chain verifies when, in addition, each event's `sequence` is the previous one's plus one and its `prevHash` equals the previous event's `hash`.

## Event types

New types may be added in later releases; a verifier must accept unknown types, since the hash does not depend on them.

| Type | Recorded when | Details |
| --- | --- | --- |
| `offer.created` | A credential offer was created | `credentialConfigurationIds`, `flow`, `txCode` (transaction code required), `authorizationServer`, `credentialConfigVersions` (`credentialConfigurationId`, `version`: the [version](../issuance/credential-configuration.md#versions) of each offered configuration); `issuancePolicies` (`credentialConfigurationId`, `policyId`, `version`) for configurations under an [issuance policy](../issuance/issuance-policies.md); `credentialLifetimeSeconds` (seconds per configuration) when the offer [shortens the credential lifetime](../issuance/credential-offers.md#credential-lifetime) |
| `authorization.completed` | The authorization finished and a code was issued | `method` (`built_in`, `interactive`, `chained`, `presentation`), `authorizationServerId` for `presentation` |
| `presentation.requested` | A presentation was requested with `POST /api/verifier/offer`, before the request was returned | `presentationConfigId`, `configurationDigest` (keyed), `protocol` (`openid4vp`, `iso-18013-7`), `requestedBy` (`type`: `client`, `user` or `system`; `clientId`, for a `user` the client they used, `null` when none is known; with Keycloak and other external identity providers, the token of a service account can count as a `user`), `requestedClaims` (per credential query `id`, `format`, `types`: the `vct_values` or the `doctype_value` as configured, `claims`: the dotted paths, `*` for any array element, or `null` when the query names no claims; never the `values` a claim must have). The list holds at most about 16 KB of text: from the first text that does not fit, the rest is left out, and `requestedClaimsTruncated` is `true`; `configurationDigest` still covers the whole configuration |
| `presentation.verified` | A presentation the authorization required was checked | `step`, `presentationSessionId`; `checks` (`signature`, `trust`, `status`, `keyBinding`, `nonce`) on success. They are always `passed`, also where `allowUntrustedIssuers` or `statusCheckMode` lifts the trust or the status check |
| `presentation.accepted` | The verifier accepted a presentation requested with `POST /api/verifier/offer` or by an [OpenID Connect sign-in](../operate/oidc-provider.md) | `presentationConfigId`, `configurationDigest` (`null` if it could not be computed), `protocol`, `requestedBy` (`type` `oidc_client` for a sign-in) and `requestedClaims` (with `requestedClaimsTruncated`) as in `presentation.requested`, from the configuration the presentation was checked against; `checks`: `signature`, `keyBinding` and `nonce` are `passed`; `trust` is `passed`, or `not_checked` when a query names no trusted authorities under `allowUntrustedIssuers`; `status` is `passed` with the `statusCheckMode` `strict`, also for a credential without status information that this mode [accepts](../concepts/presentation.md), else `best_effort` or, for `disabled`, `not_checked` |
| `presentation.rejected` | A presentation requested with `POST /api/verifier/offer` failed: the wallet answered with an error, or the verifier refused the presentation. Outcome `failure`, at most once per session | `presentationConfigId`, `source` (`wallet`, `verifier`), `error` (a [verification failure code](session-outcome.md#failure-codes), or the error code of the wallet when OAuth 2.0 or OpenID4VP defines it, else `wallet_other`) |
| `presentation.result_delivered` | The webhook accepted the `presentation.result` event of an accepted presentation, with the presented claims; `failure` when EUDIPLO gave the event up, for example at the end of the [retry window](webhooks.md#delivery). [Redelivering](webhooks.md#event-api) the event or [resuming](webhooks.md#pause-and-resume) its paused endpoint adds a further event with the same `webhookEventId`; one `success` among them means that the webhook accepted the result | `presentationConfigId`, `webhookEventId`, `target` (`endpoint`, or `inline` for the webhook of the request, whose URL is not recorded), `webhookEndpointId` for `endpoint`, `attempts` on success |
| `wallet_attestation.checked` | The client attestation at a PAR or token endpoint was checked. A PAR endpoint records only a refused one, and only when the request names an open offer with `issuer_state`; the token endpoints of the chained and OID4VP-based servers record an accepted one when the request succeeds | `endpoint` (`par`, `token`), `walletProvider` (the `iss` of an accepted attestation; `null` for a refused one, whose `iss` is unverified: the server log and, when enabled, the [session log](../operate/logging.md#session-logs) name it with the reason), `walletInstanceStatus` (carries a status reference), `authorizationServer` (`chained`, `presentation`; absent for the built-in server) |
| `token.issued` | An access token was issued | `grantType`, `dpopBound`, `refreshToken`, `authorizationServer` (`chained`, `presentation`) |
| `credential.requested` | A credential request with a valid token was accepted for processing: its claims were resolved and its configuration and issuance policy allow it | `credentialConfigurationId`, `proofType`, `proofCount`, `deferred` |
| `key_attestation.checked` | The configuration's key attestation requirements were checked for one proof | `credentialConfigurationId`, `present`, `keyStorage`, `userAuthentication`, `attestedKeys` (number) |
| `credential.prepared` | The payload was assembled, right before signing | `credentialConfigurationId`, `format`, `payloadDigest`, `configurationDigest` (configuration as applied), `configurationVersion` (its [version](../issuance/credential-configuration.md#versions)), `statusList` (`uri`, `index`); `issuancePolicy` (`id`, `version`, `oid`) under an [issuance policy](../issuance/issuance-policies.md); `lifetimeSeconds` and `lifetimeSource` (`offer`, `configuration`, `default`; null for an SD-JWT VC without `lifeTime` and offer lifetime), the [credential lifetime](../issuance/credential-offers.md#credential-lifetime) before rounding and caps; `sourceValidUntil` (the [`valid_until`](../issuance/attribute-provider.md#validity-from-the-attribute-provider) of the claim source, else null) |
| `credential.signed` | The signing call returned | `credentialConfigurationId`, `format`, `keyChainId`, `kmsProvider`, `algorithm`, `credentialDigest` on success |
| `credential.delivered` | Credentials were returned to the wallet | `credentialConfigurationId`, `notificationId`, `credentialDigests` |
| `claim_source.called` | A claim source was called: a source of the [claim source rules](../issuance/authentic-sources.md), an attribute provider (`claims`) or an authentic source (ETSI TS 119 478 `retrieve`, `verify`), or, without rules, the single attribute provider or webhook of the configuration (`claims`); `failure` when the call failed, and the source counts as unavailable | `credentialConfigurationId`, `sourceType` (`attributeProvider`, `etsi-119478`, `webhook`), `sourceId` (`null` for a webhook), `interface` (`claims`, `retrieve`, `verify`), `status` (`answered`, `deferred`, `failed`), `retrievedAt`, `claims` (with claim source rules, the dotted paths the source supplied or checked; without rules, the top-level claim names of the answer), `results` (per checked claim, the verification result URI, for `verify`), `attestedBy` (`provider`, `authenticSource`: legal names in an authentic source answer), `answerDigest` (keyed digest of the answer, never the values) |
| `authentic_source.authorized` | The person signed in at an [authentic source](../issuance/authentic-sources.md#authorization-step) in the authorization step and EUDIPLO received a DPoP-bound access token for the session; `failure` when the step failed after the callback (for example refused, wrong issuer, no code, source no longer configured, token request failed, ID token not verified, or interactive authorization expired; see [the authorization step](../issuance/authentic-sources.md#authorization-step)) | `authenticSourceId` (no token, no claim) |
| `subject_binding.checked` | The [subject-binding rule](../issuance/attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) compared the source claims with the presented credential, or the [holder binding of an authentic source](../issuance/authentic-sources.md#holder-binding) compared the person who signed in there with it; `failure` unless they matched, with the differing claim paths as `reason` | `credentialConfigurationId`, `stage` (`credential_request`, `deferred_completion`, `authentic_source` with `authenticSourceId`), `outcome` (`match`, `mismatch`, `incomplete`), `action` (`issue`, `defer`, `reject`), `credentialQueryId`, `fields` (`presented`, `source`, `result`; `presentedDigest` and `sourceDigest`, keyed digests as on the session, never the values) |
| `deferred.pending` | Issuance was deferred | `transactionId`, `credentialConfigurationId` |
| `deferred.completed` | The credential of a deferred transaction was issued: the operator completed it, or its last [approval](../issuance/deferred-issuance.md#approve-before-issuance) was given | `transactionId`, `credentialConfigurationId` |
| `deferred.failed` | A deferred transaction failed | `transactionId`, `credentialConfigurationId` |
| `deferred.approved` | A person with `issuance:approve` approved the dataset of a deferred transaction | `transactionId`, `credentialConfigurationId`, `datasetDigest` (keyed), `approvalsGiven`, `approvalsRequired` |
| `deferred.rejected` | A person with `issuance:approve` rejected a deferred transaction; outcome `failure` | `transactionId`, `credentialConfigurationId`, `datasetDigest` (keyed, when it held a dataset), `reason` (the rejection code) |
| `deferred.delivered` | The wallet fetched a deferred credential | `transactionId`, `credentialConfigurationId`, `credentialDigests` |
| `notification.received` | The wallet sent an OID4VCI notification | `notificationId`, `event` |
| `issuance.rejected` | A token endpoint refused a request for a redeemable offer (or a refresh), or the credential endpoint refused a request of a known session, also before `credential.requested`, for example when an attribute provider did not answer | `endpoint` (`token`, `credential`), `error` (the OAuth or OID4VCI error code the wallet received, `http_<status>` for other HTTP errors), `credentialConfigurationId`, `authorizationServer` (`chained`, `presentation`) for their token endpoints |
| `credential.status_changed` | A credential's status changed in its status list | `statusListId`, `uri`, `listVersion` (the list version the change produced), `index`, `credentialConfigurationId`, `previousStatus`, `status` (0 valid, 1 revoked, 2 suspended), `cause`; `reason` and `bulkRevocationId` when given |
| `status_list.published` | A status list stored a new token pair and serves it from then on (see [Publication record](#status-list-publication-record)) | `statusListId`, `uri`, `trigger`, `listVersion`, `previousListVersion`, `iat`, `exp`, `ttl`, `jwtDigest`, `cwtDigest`, `changes` (`count`, `firstSequence`, `lastSequence`; `eventIds` for at most 100) |
| `status_list.pushed` | Pushing a status list's tokens to the tenant's [publication target](../issuance/revocation.md#publish-status-lists-outside-eudiplo) failed for the first time since its last successful push (outcome `failure`, the error as `reason`), or succeeded after such a failure (outcome `success`). The retries in between are logged, not recorded | `statusListId`, `target` (`type`, `endpoint`, `bucket`), `keys` (object keys), `uri`, `cwtUri`, `jwtDigest` and `cwtDigest` (`sha-256:` of the tokens pushed), `attempts` (failed attempts so far) |
| `status_list.reconciled` | [Reconciling the status lists](../operate/database.md#reconcile-status-lists-after-a-restore) changed a list, for example after a database restore | `statusListId`, `uri`, `reapplied` (`index`, `previousStatus`, `status`, `sequence` of the re-applied `credential.status_changed` event, `source`: `register` or `export`; at most 1000 per event, more in further events), `reserved` (number of free indexes of issued credentials taken off the free entries), `published` |

`credentialDigest` in `credential.signed` and the entries of `credentialDigests` are digests of the same credential string: an SD-JWT VC as issued, an mdoc as the base64url `IssuerSigned` structure sent to the wallet.

### Status list publication record

Every time a status list stores a new token pair, the register records `status_list.published`. Both tokens are signed from the same values, so one event covers the JWT and the CWT:

- `trigger` says what led to the new tokens: `created` (the list was created), `status_changed` (a status changed and the tenant publishes on every update), `refreshed` (a relying party fetched the list while its tokens were missing or expired), `key_chain_changed` (the list's signing key chain was changed) or `imported` (the list was imported from the configuration folder).
- `iat`, `exp` and `ttl` are the values in both tokens, in seconds.
- `jwtDigest` and `cwtDigest` are `sha-256:` and the hex SHA-256 of the tokens as the status list endpoint serves them: the compact JWT's characters (`application/statuslist+jwt`) and the CWT's bytes (`application/statuslist+cwt`). Hash a fetched token and look the digest up to find when it was published.
- `listVersion` is the version of the list the tokens were signed from. Every change of a list's status values, tokens or bindings increments its version (allocating an entry does not), and every `credential.status_changed` event records the version its write produced. So a token includes exactly the changes of its list with a `listVersion` above the publication's `previousListVersion` and at most its `listVersion`.
- `changes` lists those changes as they were in the register at publication time: their number, the sequence of the first and the last, and their event IDs when there are at most 100. A change whose event was recorded after the publication, which can happen when a relying party's fetch publishes the list between a change and its event, is not in `changes`; its `listVersion` still tells which publication includes it.

- `previousListVersion` is null for a list's first publication. It is also null when the previous publication was not recorded (recording failed) or was recorded more than five minutes before the replaced token's `iat`; `changes` then counts every change of the list recorded since shortly before that token.

A publication by a relying party's fetch (`refreshed`) is recorded right after the token is served, the others before EUDIPLO answers the request that caused them. Status changes recorded before 11.0 carry no `listVersion` and are not attributed to a publication.

## List

`GET /api/events` (role `audit:read`) returns events as a JSON array in sequence order. Query parameters: `sessionId`, `type` (repeat for several), `afterSequence` (only later events; pass the last sequence of the previous page) and `limit` (1–1000, default 100).

## Export format

The [tenant export](tenant-export.md) contains the whole register in this format as `events.jsonl`.

`GET /api/events/export?from=&to=` (role `audit:read`) returns `application/jsonl`: one JSON object per line, UTF-8, each line ending in `\n`. `from` and `to` are optional ISO 8601 times with offset; the range covers the events recorded between them, at both ends inclusive. Events appended while the export runs are not included. Every export is recorded in the [audit log](../operate/logging.md#reads-of-sessions-and-evidence) before the first byte is sent; one that cannot be recorded is refused.

The **first line** is the manifest:

```json
{
  "format": "eudiplo-event-register/1",
  "tenantId": "acme",
  "from": "2026-11-01T00:00:00.000Z",
  "to": null,
  "generatedAt": "2026-12-01T10:20:00.000Z",
  "hashAlgorithm": "sha-256",
  "canonicalization": "RFC8785",
  "count": 1204,
  "firstSequence": 9811,
  "lastSequence": 11014,
  "firstPrevHash": "5d0f…",
  "headHash": "a41b…"
}
```

| Field | Content |
| --- | --- |
| `count` | Number of event lines that follow |
| `firstSequence`, `lastSequence` | Sequence of the first and last event; `null` when empty |
| `firstPrevHash` | `prevHash` of the first event: the hash of the event before the range |
| `headHash` | `hash` of the last event: the chain head of the range |

Every **further line** is one event, in sequence order.

An export verifies when its events form a chain (see [Hash](#hash)), the first one links to `firstPrevHash` (to 64 zeros when it is sequence 1) and the manifest's `count`, sequences and hashes match the events. On its own, an export only proves that it is consistent: whoever rewrites events can also rewrite the manifest. Anchor it in something kept apart, such as the `headHash` of the previous export (`--prev-hash`) or [signed checkpoints](#signed-checkpoints). To show that two exports belong to the same register, check that the later one's `firstPrevHash` is the earlier one's `headHash` when they are consecutive.

`GET /api/events/verify?from=&to=` runs the same checks on the stored register, linking the first event of the range to the stored event before it. It returns `valid`, `count`, `firstSequence`, `lastSequence`, `firstPrevHash`, `headHash` and, when invalid, `error` with the first problem found: `sequence` (of the event that failed, or the one missing), `problem` (`hash_mismatch`, `prev_hash_mismatch`, `sequence_gap`, `tenant_mismatch` or `malformed`) and `message`. A missing event before the first stored one is a `sequence_gap`.

## Verify without EUDIPLO

The CLI checks a file offline; `--prev-hash` names the hash the first event must link to, such as the `headHash` of the previous export:

```bash
eudiplo events verify november.jsonl --prev-hash a41b…
```

The check needs nothing but SHA-256 and RFC 8785. For example in Python, where `json.dumps` with sorted keys matches RFC 8785 for what the register contains (ASCII member names, strings, integers, booleans and `null`):

```python
import hashlib, json, sys

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)

lines = [json.loads(line) for line in open(sys.argv[1], encoding="utf-8") if line.strip()]
manifest, events = lines[0], lines[1:]
prev = manifest["firstPrevHash"]
for i, event in enumerate(events):
    body = {k: v for k, v in event.items() if k != "hash"}
    assert hashlib.sha256(canonical(body).encode()).hexdigest() == event["hash"], event["sequence"]
    assert event["prevHash"] == prev, event["sequence"]
    if i > 0:
        assert event["sequence"] == events[i - 1]["sequence"] + 1, event["sequence"]
    prev = event["hash"]
assert manifest["count"] == len(events)
assert manifest["headHash"] == (events[-1]["hash"] if events else None)
print("valid", len(events))
```

## Signed checkpoints

With a [checkpoint bucket](../operate/event-checkpoints.md), EUDIPLO stores the head of every tenant's register as `<prefix><tenant ID, percent-encoded>/<sequence>-<hash>.jwt`: the sequence with 16 digits and the whole `headHash`. The object is a compact JWS (`application/jose`). Its header:

```json
{
  "alg": "Ed25519",
  "typ": "eudiplo-event-checkpoint+jwt",
  "kid": "pWlL63DY-qiro3u8I7EsHsOGnEIYwd6NtGs1gFBZ36M",
  "jwk": { "kty": "OKP", "crv": "Ed25519", "x": "Ftu80Dmx-A8AlutsTgw_CeT7yL7QBL9872VeI3eqIcg" }
}
```

`kid` is the [RFC 7638](https://www.rfc-editor.org/rfc/rfc7638) thumbprint of `jwk`. The payload:

```json
{
  "format": "eudiplo-event-checkpoint/1",
  "tenantId": "acme",
  "sequence": 11014,
  "headHash": "a41b…",
  "iat": 1798106400
}
```

It says that at `iat` (seconds since the epoch), the last event of the tenant's register was `sequence`, with the hash `headHash`. The private key is the Ed25519 key whose 32-byte seed is derived with HKDF-SHA-256 (empty salt, info `eudiplo-event-register-checkpoint-key`) from the instance's encryption key.

### Check an export against checkpoints

```bash
eudiplo events verify acme.jsonl --checkpoints checkpoints/ --checkpoint-key <thumbprint>
```

`--checkpoints` names one checkpoint or a folder, of which every `.jwt` file is read, subfolders included. `--checkpoint-key` is the thumbprint of a key you trust and can be repeated. After the checks of the export itself, the command fails when

- a checkpoint has a wrong signature, is signed with another key or belongs to another tenant, or its file name is that of another checkpoint,
- the event at its `sequence` has another hash (`hash_mismatch`). For the event right before the export, the hash is the manifest's `firstPrevHash`,
- two checkpoints name different hashes for one `sequence` (`conflicting_checkpoints`), also when the export does not contain it,
- the export lacks an event it has to contain (`missing_event`):
    - without `from`, it does not begin with event 1,
    - with `from`, a checkpoint signed at least a minute after `from` ends before the event right before the export. The event after that checkpoint was recorded after it was signed, so it belongs to the range,
    - a checkpoint attests an event after its last one, although it was signed at least a minute before the export was generated and before its `to`,
- no checkpoint attests an event of the export (`not_covered`). A checkpoint of the event right before it does not count, since it says nothing about the events that follow.

Other checkpoints before or after the range of an export are counted, but do not make it invalid.

The same in Python, with the [`cryptography`](https://pypi.org/project/cryptography/) package, for an export that the recipe above accepted. It takes the export, the thumbprint and the checkpoint files under their original names:

```python
import base64, hashlib, json, os, sys
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

def decode(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))

export, trusted, files = sys.argv[1], sys.argv[2], sys.argv[3:]
lines = [json.loads(line) for line in open(export, encoding="utf-8") if line.strip()]
manifest, events = lines[0], lines[1:]
hashes = {event["sequence"]: event["hash"] for event in events}
first = events[0]["sequence"] if events else 0
if events:
    hashes[first - 1] = manifest["firstPrevHash"]

attested, compared = {}, 0
for file in files:
    header, payload, signature = open(file).read().strip().split(".")
    protected = json.loads(decode(header))
    assert protected["typ"] == "eudiplo-event-checkpoint+jwt", file
    assert protected["alg"] == "Ed25519" and "crit" not in protected, file
    key = protected["jwk"]
    jwk = json.dumps({"crv": "Ed25519", "kty": "OKP", "x": key["x"]}, separators=(",", ":"))
    thumbprint = base64.urlsafe_b64encode(hashlib.sha256(jwk.encode()).digest()).rstrip(b"=").decode()
    assert thumbprint == trusted, (file, "untrusted key")
    # Raises InvalidSignature when the signature is wrong.
    Ed25519PublicKey.from_public_bytes(decode(key["x"])).verify(
        decode(signature), f"{header}.{payload}".encode()
    )
    checkpoint = json.loads(decode(payload))
    sequence, head = checkpoint["sequence"], checkpoint["headHash"]
    assert checkpoint["format"] == "eudiplo-event-checkpoint/1", file
    assert checkpoint["tenantId"] == manifest["tenantId"], file
    assert os.path.basename(file) == f"{sequence:016}-{head}.jwt", (file, "name of another checkpoint")
    assert attested.setdefault(sequence, head) == head, (sequence, "conflicting checkpoints")
    if sequence in hashes:
        assert hashes[sequence] == head, (sequence, "register was rewritten")
        compared += sequence >= first
    else:
        print("not in this export:", sequence, "signed at", checkpoint["iat"])
assert compared > 0, "no checkpoint attests an event of the export"
assert manifest["from"] or first == 1, "the first events are missing"
print("valid", compared)
```

It prints the checkpoints outside the export instead of judging them, which the CLI does. Events are missing when a printed checkpoint attests an event after the last one and was signed at least a minute before the export was generated and before its `to`, or an event before the first one and was signed at least a minute after `from`.
