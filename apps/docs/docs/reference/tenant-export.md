---
title: Tenant Export Format
description: The export of a tenant's data (configuration, sessions, evidence, status lists, certificates, event register, audit log and more) as one ZIP archive with a manifest of counts and SHA-256 digests, and how to verify it without EUDIPLO.
---

# Tenant Export Format

One archive with a tenant's data, for an exit, a hand-over to another provider or an audit: the configuration, the sessions with their logs and evidence, deferred transactions, webhook events, legal holds, status lists with their entries, bulk revocations and wallet unit links, certificates, credential configuration versions, published trust lists, the [event register](event-register.md) and the audit log. A manifest lists each part with its record count, size and SHA-256 digest, so the archive can be checked without EUDIPLO.

## Export

```bash
eudiplo export --all --output acme-2026-12.zip
```

The CLI streams the archive to `<output>.partial`, renames it once the download is complete (a broken download leaves no file), then verifies it as `eudiplo export verify` does and, when it verifies, prints the digest of the manifest. `--variant` chooses the [variant](#variants); `--instance`, `--token` and `EUDIPLO_TOKEN` work as for the other commands that call the management API.

Through the API: `GET /api/export` returns `application/zip`. The optional query parameter `variant` is `full` or `audit`.

The archive is written while it is sent: for the JSON Lines parts the instance reads one batch of rows at a time and keeps no copy, so a large tenant takes longer, not more memory. Only `configuration.json` is built whole, as the configuration export builds it. There is no size limit; the archive uses ZIP64. The parts are read one after the other, not in one database snapshot: an issuance that runs during the export can have events in `events.jsonl`, which is read late, but no record in `sessions.jsonl`, which was read before it started. A download through the API that breaks off leaves an archive without a valid end, which fails verification.

Every export is recorded in the audit log as `tenant_exported` with the variant, before the first byte is sent. An export that cannot be recorded is refused.

## Variants

| Variant | Role | Parts |
| --- | --- | --- |
| `full` | `tenant:admin` | All parts below |
| `audit` | `audit:read` | `legal-holds`, `events`, `audit-log`: what `audit:read` can read through the API |

Without `variant`, a token with `tenant:admin` gets `full`, any other `audit`. Asking for `full` without `tenant:admin` answers 403, as it does for a client limited to some issuance or presentation configurations (`allowedIssuanceConfigs`, `allowedPresentationConfigs`), which would otherwise read the sessions of every configuration. Such a client gets 403 also without `variant`, as its default is `full`; it asks for `variant=audit`. No variant contains secrets or private keys: the audit variant only leaves out the parts `audit:read` may not read, chiefly the personal data in sessions and evidence.

## Archive

A ZIP archive. Every file is deflated and written in ZIP64 form, which `unzip`, `bsdtar` and Python's `zipfile` read. The files, in this order:

| File | Part | One record is |
| --- | --- | --- |
| `configuration.json` | `configuration` | The [configuration bundle](config-bundle-format.md) as `GET /api/config-bundles/export` returns it; the records are its `documents` |
| `sessions.jsonl` | `sessions` | A session |
| `session-logs.jsonl` | `session-logs` | A log entry of a session |
| `evidence.jsonl` | `evidence` | The presented credentials and verification results of a presentation session |
| `deferred-transactions.jsonl` | `deferred-transactions` | A [deferred issuance](../issuance/deferred-issuance.md) transaction |
| `webhook-events.jsonl` | `webhook-events` | A webhook event with its payload and delivery state |
| `legal-holds.jsonl` | `legal-holds` | A [legal hold](../operate/data-retention.md#legal-hold) |
| `status-lists.jsonl` | `status-lists` | A status list with its published token |
| `status-entries.jsonl` | `status-entries` | The status entry of an issued credential |
| `bulk-revocations.jsonl` | `bulk-revocations` | A bulk revocation request and its progress |
| `wallet-units.jsonl` | `wallet-units` | The wallet unit a credential is revoked with |
| `certificates.jsonl` | `certificates` | A key chain's certificates and public keys |
| `credential-config-versions.jsonl` | `credential-config-versions` | A version of a credential configuration, as sessions were issued under it |
| `trust-list-versions.jsonl` | `trust-list-versions` | A published version of a trust list |
| `events.jsonl` | `events` | An [event register export](event-register.md#export-format) of the whole register, manifest line first |
| `audit-log.jsonl` | `audit-log` | An audit log entry |
| `manifest.json` | | The [manifest](#manifest) |

A `.jsonl` file holds one JSON object per line, UTF-8, each line ending in `\n`; an empty part is an empty file. Lines are ordered by the record's ID (a random UUID for sessions, session log entries and audit log entries, so not by time); events by sequence; status entries by status list and index; wallet units by status list, index and kind. Times are ISO 8601 in UTC. Absent values are `null`.

### Contents

- **Configuration**: the same bundle as the configuration export, so secrets, such as a client secret, are `${env:EUDIPLO_<TENANT>__…}` references, the access key of the status list publication target names an exported `Secret` document, and key chains held in the database come without their private keys, with a `PRIVATE_KEY_REQUIRED` requirement instead. It can be imported into another instance as a bundle.
- **Sessions**: every stored column except the ones that would let someone act on the session or decrypt its response, the same ones `GET /api/session/{id}` hides from a reader with `sessions:read`: the hashes of the authorization code and refresh token, the PAR `request_uri`, the authorization request (`auth_queries`), the credential offer and its URL (they carry the pre-authorized code), the request URL, request object, response URI and `vp_nonce` (they carry the `walletNonce` handle and the nonce a wallet answers with), the `walletNonce`, the `responseCode` and the response encryption key. The transaction code (`credentialPayload.tx_code`) is left out too. Claims (`credentialPayload`), the external subject and subject-binding digests are exported as stored: a session whose claims were removed, after its [retention](../operate/data-retention.md) or, for the session of a sealed refresh, shortly after its access token expired, has them as `null`, and a deleted session is not exported. API keys of webhooks are `<redacted>`, as in `GET /api/session/{id}`. The presented credentials are in `evidence.jsonl` instead.
- **Evidence**: `sessionId` and `credentials` of each session that still holds them.
- **Deferred transactions**: every column, the claims waiting for issuance and the approvals included, except the credential waiting for the wallet to fetch it; its digest is in the event register.
- **Webhook events**: every column, the payload included, except the inline webhook configuration, which carries its API key.
- **Status lists**: ID, description, credential configuration, key chain, `bits`, `elements` (the status value of each index), the published JWT and CWT, `expiresAt`, `version` and `createdAt`, plus the publication state: the `uri` and `cwtUri` at the tenant's publication target, whether the tokens wait to be pushed, the target fingerprint, the last push time, failed attempts, the next retry and the last error. The lease a worker holds while it pushes is left out. The history of status changes, with reason and requester, is in the event register (`credential.status_changed`) and the audit log (`credential_status_changed`).
- **Status entries**, **bulk revocations**, **wallet units**: every column. A status entry holds its list and index, session, credential configuration, issuance set, reference, key chain, issue time, the [refresh grant](../issuance/authorization-servers.md#refresh-tokens-that-carry-the-claims) it was issued under and whether it stops the refresh token of that grant or of its session, and the last status change with its time, reason, comment, cause, requester and bulk revocation.
- **Certificates**: for each key chain its ID, description, usage, KMS provider and external key IDs, the active, previous and root certificate chains (PEM), the retired keys with their certificates, the credential headers (`x5u`, certificate thumbprint and the protected mDOC `x5chain`), rotation settings and times, and `activePublicKey`, `previousPublicKey` and `rootPublicKey`: only the public members (`kty`, `alg`, `kid`, `use`, `crv`, `x`, `y`, `n`, `e`) of the stored keys, also for the retired keys.
- **Credential configuration versions**: every stored version of each credential configuration with its content; credential configurations hold no secrets. Sessions name the versions they were issued under (`credentialConfigVersions`).
- **Trust list versions**: every published version with its data, entity configuration and signed JWT.
- **Legal holds**, **session logs**, **audit log**: every stored column, the fields the API returns. Audit log entries of a deleted tenant that had the same ID are left out.

Not exported: secrets and private keys in any form, the stored values of the tenant's [secrets](../operate/secrets.md) (`configuration.json` holds each secret without it), the values listed above, caches, the webhook delivery sequence and per-endpoint delivery state (with its signing secret), the [marks of endpoints that offers named](webhooks.md#who-may-change-an-endpoint) and the [sides recorded on webhook endpoints](webhooks.md#sides-recorded-on-the-endpoint) (`sides`), the configuration import journal, the sign-ins of the [OpenID Provider](../operate/oidc-provider.md), active-credential slots, trust list sequence counters and the state of running authorization flows (nonces, DPoP proofs, interactive and chained authorization sessions).

## Manifest

`manifest.json`, the last file:

```json
{
  "format": "eudiplo-tenant-export/1",
  "tenantId": "acme",
  "variant": "full",
  "instanceVersion": "11.0.0",
  "generatedAt": "2026-12-01T10:20:00.000Z",
  "completedAt": "2026-12-01T10:21:42.512Z",
  "hashAlgorithm": "sha-256",
  "eventRegister": {
    "lastSequence": 11014,
    "headHash": "a41b…"
  },
  "parts": [
    {
      "name": "sessions",
      "file": "sessions.jsonl",
      "count": 1204,
      "bytes": 3518211,
      "sha256": "9f2c…"
    }
  ]
}
```

| Field | Content |
| --- | --- |
| `format` | `eudiplo-tenant-export/1` |
| `tenantId` | The exported tenant |
| `variant` | `full` or `audit` |
| `instanceVersion` | Version of the EUDIPLO instance that wrote the export, as `GET /api/version` reports it |
| `generatedAt`, `completedAt` | When the export started and when its last part was read |
| `hashAlgorithm` | `sha-256` |
| `eventRegister` | `lastSequence` and `headHash` of the manifest line of `events.jsonl`: the register's chain head at export time; both `null` when the register is empty |
| `parts` | One entry per file, in archive order |
| `parts[].count` | Records: lines of a `.jsonl` file, without the manifest line of `events.jsonl`; documents of `configuration.json` |
| `parts[].bytes`, `parts[].sha256` | Size and lowercase hex SHA-256 of the file as extracted |

New parts and manifest fields may be added in later releases with the same `format`; a verifier must accept them. A new format of an existing part changes `format`.

## Verify without EUDIPLO

```bash
eudiplo export verify acme-2026-12.zip
```

The check passes when:

- every file the manifest lists is in the archive, with the listed `bytes`, `sha256` and `count`, and its ZIP CRC-32 matches;
- the archive holds no file the manifest does not list;
- the manifest lists every part of its `variant`;
- `events.jsonl` verifies as an [event register export](event-register.md#verify-without-eudiplo) and its manifest line has the tenant, `lastSequence` and `headHash` of `eventRegister`.

On its own, the check only proves that the archive is consistent: whoever changes a part can also rewrite the manifest. `eudiplo export verify` prints the SHA-256 of `manifest.json`; keep it apart from the archive, for example in the hand-over record, and check against it later with `--manifest-sha256 <hex>`. The event register's `headHash` anchors the register the same way: compare it with the `firstPrevHash` of a later event register export.

Without the CLI, extract the archive and compare each file with the manifest:

```bash
unzip -q acme-2026-12.zip -d acme
cd acme
jq -r '.parts[] | "\(.sha256)  \(.file)"' manifest.json | sha256sum -c
jq -r '.parts[] | select(.file | endswith(".jsonl")) | "\(.file) \(.count)"' manifest.json
wc -l *.jsonl
```

`wc -l` counts the manifest line of `events.jsonl` too, one more than its `count`.
