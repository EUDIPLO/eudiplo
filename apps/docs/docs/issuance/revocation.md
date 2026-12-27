---
title: Revoke and suspend credentials
sidebar_label: Revocation
---

Revoke or suspend credentials you issued, using Token Status Lists ([draft-ietf-oauth-status-list](https://datatracker.ietf.org/doc/draft-ietf-oauth-status-list/)). EUDIPLO assigns every credential an entry in a signed status list that verifiers fetch; you change entries per issuance session, per [reference](#revoke-by-reference) or [in bulk](#revoke-in-bulk). For an end-to-end walkthrough, see the [revocable credentials cookbook](../cookbooks/revocable-credentials.md).

**Prerequisites:** a [credential configuration](credential-configuration.md) and a client with the `issuance:manage` role, which covers configuration and revocation, or `credentials:status` for revocation only. To open the session in the Web Client, the user needs `issuance:offer` (which `issuance:manage` includes) or `sessions:read`.

## 1. Enable status management

Set `statusManagement: true` on the credential configuration. Every credential issued afterwards carries a status reference:

```json
{
    "status": {
        "status_list": {
            "idx": 4711,
            "uri": "https://eudiplo.example.com/issuers/membership-demo/status-management/status-list/3f1c…"
        }
    }
}
```

SD-JWT VCs carry it as the `status` claim, mDOCs in the Mobile Security Object. Credentials issued before you enabled the setting have no status entry and cannot be revoked.

:::warning[Suspension needs 2 bits per entry]
Status lists use 1 bit per entry by default (`STATUS_BITS=1`), which only distinguishes valid and revoked. Suspending a credential on such a list is rejected with `400`. If you want to suspend credentials, set `bits` to `2` or more in the tenant's status list settings (or `STATUS_BITS`) **before** issuing. The `bits` of an existing list cannot be changed.
:::

## 2. Revoke or suspend

Use the session ID returned when you [created the offer](credential-offers.md):

```bash
curl -X POST "$EUDIPLO_URL/api/session/revoke" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "a6318799-dff4-4b60-9d1d-58703611bd23",
    "credentialConfigurationId": "membership",
    "status": 1,
    "reason": "attribute_invalid",
    "comment": "Membership ended on 2026-11-30"
  }'
```

| Field | Required | Description |
| --- | --- | --- |
| `sessionId` | yes | Issuance session that issued the credentials. |
| `credentialConfigurationId` | no | Restrict the change to one credential type. Without it, all credentials of the session change. |
| `status` | yes | `0` = valid, `1` = revoked, `2` = suspended. |
| `reason` | no | Why the status changes, one of the [reason codes](#reasons-and-requester). Another code is rejected with `400`. |
| `comment` | no | Free text, at most 500 characters. Stored and reported like `reason`; do not put personal data here that the audit log must not keep. |

- The call answers `204 No Content`. It updates every credential of the session and type, including all credentials of a batch; without `credentialConfigurationId` it updates all credentials of the session. If the session has no status entry for the type, it answers `409`, as it does when the client is [limited to some credential configurations](../operate/tenants-and-access.md#api-clients-with-least-privilege) and the change covers a credential of another one. A value that does not fit a list's bits per entry (for example `2` on a 1-bit list) is rejected with `400` before anything is changed.
- Allowed roles: `credentials:status` or `issuance:manage`. `issuance:offer` creates offers but cannot change the status.
- Revocation is final: setting `0` or `2` on a revoked credential is rejected with `409`, and nothing is changed. A suspension can be lifted (`0`) or turned into a revocation (`1`).
- A wallet can no longer use its refresh token once a credential it would renew is revoked, and cannot while one is suspended: the token endpoint of the built-in, chained and OID4VP authorization servers answers `invalid_grant`. A [refresh token that carries the claims](authorization-servers.md#refresh-tokens-that-carry-the-claims) stops with any credential of its grant, any other refresh token with a credential of its issuance session. Changes EUDIPLO makes for a renewal (`active_credentials`, `disclosure_policy_changed`) stop neither, with the [same exceptions](authorization-servers.md#refresh-tokens-that-carry-the-claims) for both kinds of token. The credential endpoint refuses by the same rule, with `credential_request_denied`, so a new credential request with an access token the wallet already holds is refused. A [deferred transaction](deferred-issuance.md) that was accepted before is still delivered when it is completed; reject it if it should not be. Sessions of an [external authorization server](authorization-servers.md) are not affected.
- To revoke every credential of a credential configuration when you change its embedded disclosure policy, update the configuration with `revokeOnDisclosurePolicyChange=true` ([details](credential-configuration.md#revoke-credentials-when-the-policy-changes)).

In the web client, open the session under **All Sessions**. The **Credential Status** card lists the credentials of the session per credential type and offers **Revoke**, **Suspend** and **Reinstate** where the change is allowed; the confirmation asks for a reason (from the configured codes) and an optional comment, keeps both when the change fails, and the card shows the cause, reason and requester of the last change. Suspend only appears when every list of that type has at least 2 bits per entry. Opening the session needs `issuance:offer`, `presentation:request` or `sessions:read`, and changing the status on the card needs `credentials:status` or `issuance:manage`: `issuance:offer` alone shows the status without the buttons.

When the session belongs to a refresh grant that carries the claims, the session page shows its ID under **Refresh grant**, and the confirmation of **Revoke** and **Suspend** says that the wallet's refresh token stops working for the whole grant. To stop the refresh token without changing a credential status, use **Stop refresh grant** in that row (`credentials:status` or `issuance:manage`); it asks for a confirmation, cannot be undone, and the credentials already issued keep their status ([details](authorization-servers.md#refresh-tokens-that-carry-the-claims)). After a reload the page cannot tell a stopped grant from a running one and offers the button again; stopping it again changes nothing.

### Reasons and requester

Every status change records, with each credential it changes, its reason code, the comment, what caused it and who requested it: the client, or the user together with the client they used. None of this is published in the status list. The reason codes are configured with `STATUS_CHANGE_REASONS` (comma-separated, lower case, digits and underscores) and listed by `GET /api/status-change-reasons` (role `credentials:status` or `issuance:manage`); the default list is:

| Code | Use |
| --- | --- |
| `subject_request` | The holder asked for it. |
| `subscriber_request` | The subscriber (for example the employer or the organisation that ordered the credential) asked for it. |
| `attribute_invalid` | An attested attribute is no longer correct. |
| `source_changed` | The authentic source of an attribute changed. |
| `fraud` | The credential was obtained or used fraudulently. |
| `security_compromise` | A key or system was compromised. |
| `policy_non_compliance` | The credential no longer complies with the issuer's policy. |
| `wallet_revoked` | The wallet the credential was issued to was revoked. |
| `legal_requirement` | A legal obligation or court order. |
| `other` | Anything else; explain it in `comment`. |

`reason` is optional on `POST /api/session/revoke`, so existing integrations keep working; a [bulk revocation](#revoke-in-bulk) requires it. EUDIPLO also records the changes it makes itself, as `system` with their cause and a fixed reason code, also when `STATUS_CHANGE_REASONS` does not list it:

| Cause | Reason | When |
| --- | --- | --- |
| `api` | as requested | `POST /api/session/revoke` or `POST /api/session/revoke-by-reference` |
| `bulk_revocation` | as requested | a [bulk revocation](#revoke-in-bulk) |
| `active_credentials` | `other` | [`activeCredentials`](credential-configuration.md#keep-one-active-credential-per-subject) revoked a previous credential |
| `wallet_unit_revoked` | `wallet_revoked` | [`revokeWithWalletUnit`](../trust/attestation.md#revoke-credentials-with-their-wallet-unit) revoked it |
| `disclosure_policy_changed` | `policy_non_compliance` | a [change of the embedded disclosure policy](credential-configuration.md#revoke-credentials-when-the-policy-changes) revoked it |
| `reconcile` | the reason of the re-applied change (dropped when `STATUS_CHANGE_REASONS` no longer lists it) | [reconciling the status lists](../operate/database.md#reconcile-status-lists-after-a-restore) re-applied a change that a database restore had undone; recorded as `system` at startup and as the caller for `POST /api/status-lists/reconcile` |

Every change of a credential's status, requested or automatic, writes one `credential_status_changed` entry per session and credential type (per session, credential type and status list for bulk revocations and disclosure-policy changes, which work one list at a time) to the [audit log](../operate/logging.md#audit-log), with the old and new status, cause, reason, comment, the status list entries, and when the status list was published again. It is also sent as the [`credentials.status_changed` webhook event](../reference/webhook-events.md#credential-status-webhook) to webhooks that list it, which lets your backend inform the holder. A change that sets the value a credential already has is not recorded.

### Revoke by reference

When you created the offers with your own [`reference`](../concepts/sessions.md#your-own-reference), change the status of everything issued for that reference without looking up the sessions:

```bash
curl -X POST "$EUDIPLO_URL/api/session/revoke-by-reference" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "reference": "order-4711", "status": 1, "reason": "subject_request" }'
```

```json
{ "sessions": 2, "credentials": 3, "changed": 3, "sessionIds": ["a631…", "c0de…"] }
```

The body takes `credentialConfigurationId`, `status`, `reason` and `comment` like `POST /api/session/revoke`. The answer states how many sessions and credentials the reference covered and how many changed (the others had the status already). EUDIPLO records the reference with every status entry at issuance, so credentials of deleted sessions are found too; credentials issued before this was recorded are found only while their session exists. The same `409` and `400` rules apply, and a reference that covers more than 1,000 credentials is refused with `409`: use a bulk revocation for those.

### Revoke in bulk

After a key compromise or an attribute error, revoke every credential that matches a filter with one job:

```bash
curl -X POST "$EUDIPLO_URL/api/bulk-revocations" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "keyChainId": "pid-signing", "reason": "security_compromise" }'
```

| Field | Description |
| --- | --- |
| `keyChainId` | Credentials signed with this key chain. |
| `credentialConfigurationId` | Credentials of this credential type. |
| `issuedFrom`, `issuedTo` | Credentials issued in this time range (ISO 8601, bounds included). |
| `references` | Credentials issued for offers with one of these `reference`s (at most 1,000). |
| `reason` | Required, one of the reason codes. |
| `comment` | Optional, as above. |

Give at least one filter; every given filter must match. EUDIPLO records the signing key chain, the issuance time and the reference with every status entry at issuance. Credentials issued before that was recorded are not matched by `keyChainId`, `issuedFrom`, `issuedTo` or `references`; revoke those by `credentialConfigurationId`, which every entry has.

The call answers `202` with the job. The job revokes the matching credentials that were issued before it was created, one status list at a time, and publishes each list once (with `immediateUpdate`). It continues after a restart: a job whose worker stopped is taken over within about five minutes. Credentials that are revoked already count as processed and stay as they are, so running the same job again is safe. Only one job per tenant runs at a time: creating another while one is pending or running answers `409`. Follow it with `GET /api/bulk-revocations/{id}` (or the list of the 100 newest jobs, `GET /api/bulk-revocations`):

| Field | Description |
| --- | --- |
| `state` | `pending`, `running`, `completed` or `failed` (with `error`). |
| `requested` | Matching credentials when the job was created. |
| `processed` | Matching credentials handled so far; equals `requested` when the job is completed, unless a status list was deleted meanwhile. |
| `revoked` | Credentials this job revoked; the other processed ones were revoked before. |
| `published` | Processed credentials whose status list was signed again right away; `0` without `immediateUpdate`. |

A failed job keeps its counts; create a new job with the same filter to finish it. The new job also matches credentials issued between the two jobs; add `issuedTo` with the failed job's `createdAt` to leave them out. The job and every credential it revokes are recorded in the audit log (`bulk_revocation_created`, `credential_status_changed` with cause `bulk_revocation`) and each change sends `credentials.status_changed`. Allowed roles: `credentials:status` or `issuance:manage`. A client limited to some credential configurations revokes only credentials of those and sees only the jobs it created.

## 3. Check the result

Read the current status of a session's credentials:

```bash
curl "$EUDIPLO_URL/api/session/a6318799-dff4-4b60-9d1d-58703611bd23/credential-status" \
  -H "Authorization: Bearer $TOKEN"
```

```json
[
  {
    "credentialConfigurationId": "membership",
    "statusListId": "8f1c…",
    "index": 42,
    "status": 1,
    "bits": 2,
    "statusUpdatedAt": "2026-10-21T09:12:44.000Z",
    "cause": "api",
    "reason": "attribute_invalid",
    "comment": "Membership ended on 2026-11-30",
    "changedBy": { "type": "client", "id": "membership-backend", "display": "membership-backend" }
  }
]
```

There is one entry per issued credential that carries a status, so a batch issuance returns several entries for the same type. The list is empty when no credential of the session carries a status. `statusUpdatedAt` is when the status value last changed, by any of the [causes](#reasons-and-requester): an API call, a bulk revocation or an automatic revocation. An update that sets the value the credential already has, or is rejected, does not change it. It is absent if the status has not changed since issuance, or only changed before this field was recorded. `cause`, `reason`, `comment`, `changedBy` and, for a bulk revocation, `bulkRevocationId` describe the last change ([Reasons and requester](#reasons-and-requester)); they are absent while the status has not changed since they were recorded. `comment` and `changedBy` are only returned to callers with `credentials:status` (included in `issuance:manage`) or `audit:read`. Allowed roles: `issuance:offer`, `issuance:manage`, `credentials:status` or `sessions:read`.

Verifiers resolve `status_list.uri` and read the bit at `idx`. Status list tokens are cached:

- By default a token is re-signed only after its `ttl` has passed (`STATUS_TTL`, 3600 seconds). A change becomes visible to verifiers within that time.
- With `immediateUpdate: true` (tenant setting or `STATUS_IMMEDIATE_UPDATE`), EUDIPLO re-signs the list after every change.

Verifiers may cache the token themselves until its `exp`.

## Public endpoints

These endpoints are wallet- and verifier-facing and have no `/api` prefix.

| Endpoint | Response |
| --- | --- |
| `GET /issuers/{tenant}/status-management/status-list/{listId}` | Status list token. JWT (`application/statuslist+jwt`) by default; CWT (`application/statuslist+cwt`) when the `Accept` header contains `application/statuslist+cwt`. |
| `GET /issuers/{tenant}/status-management/status-list-aggregation` | `{"status_lists": ["<uri>", …]}` with all lists of the tenant. |

The JWT has `typ: statuslist+jwt` and the signing certificate in `x5c`; its payload contains `sub` (the list URI), `iat`, `exp` (`iat` + `ttl`), `ttl` and `status_list` (`bits`, compressed `lst`). A token never outlives its signing certificate chain: when the chain ends before `iat` + `ttl`, `exp` is the end of the chain and `ttl` is shortened to the time until then. Once the chain has expired, no token is signed and the status list endpoint answers `503` until the key chain is rotated or its certificate renewed; the backend log names the list and the date. A status update in that time still succeeds and is stored; the token with the change is signed on the first request after that ([Certificate validity covers the credentials](../trust/keys-and-certificates.md#certificate-validity-covers-the-credentials)). With aggregation enabled (`STATUS_ENABLE_AGGREGATION`, default `true`), tokens include `aggregation_uri` and the metadata of the built-in authorization server advertises `status_list_aggregation_endpoint` (Token Status List, Section 9).

Turning aggregation off, with `STATUS_ENABLE_AGGREGATION=false` or `enableAggregation: false` for a tenant, only stops advertising the aggregation endpoint: both fields are left out, but the endpoint still answers with all lists of the tenant, so that verifiers that already know its URL keep working. Its path follows from the tenant ID, so anyone who knows the tenant can request it and read from the lists how many entries the tenant uses for revoked or suspended credentials. To close it, block `/issuers/*/status-management/status-list-aggregation` in your reverse proxy; verifiers do not need it to check a credential.

## Manage status lists

EUDIPLO allocates entries automatically: first from lists bound to the credential configuration, then from shared lists, and when all are full it creates a new shared list. Indices are assigned in random order. You only need the management API to pre-create, bind or re-key lists. Changes require `issuance:manage` (reconciling also `credentials:status`), reading lists `issuance:read`, and the publication history `audit:read`.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/status-lists`, `GET /api/status-lists/{listId}` | List status lists with `bits`, `capacity`, `usedEntries`, `availableEntries`, `uri` (the URI SD-JWT VCs reference), `cwtUri` (the one mDOCs reference; the same unless the list is served from the publication target), token `expiresAt` and `publication` (state of the push to the publication target: `pending`, `publishedAt`, `attempts`, `retryAt`, `error`). `usedEntries` includes the indexes of credentials whose signing failed, which are retired ([When signing fails](../operate/kms.md#when-signing-fails)). |
| `POST /api/status-lists` | Create a list: `credentialConfigurationId` (bind it to one type; omit for a shared list), `keyChainId` (signing key: a `statusList` or `attestation` key chain; default: the tenant's status list key, else its attestation key), `bits` (1, 2, 4 or 8), `capacity` (1000 to 1,000,000). |
| `PATCH /api/status-lists/{listId}` | Change `credentialConfigurationId` or `keyChainId` (`null` resets to shared or default). `bits` and `capacity` are fixed. |
| `DELETE /api/status-lists/{listId}` | Delete an unused list. Lists with entries of credentials answer `409`; retired indexes of credentials that were not issued do not count. |
| `POST /api/status-lists/reconcile` | Re-apply revocations and suspensions from the event register, for example after a database restore; see [Reconcile status lists after a restore](../operate/database.md#reconcile-status-lists-after-a-restore). |
| `GET`, `PUT`, `DELETE /api/status-list-config/publication` | The tenant's [publication target](#publish-status-lists-outside-eudiplo). |
| `GET /api/status-lists/{listId}/publications` | The list's [publication history](#publication-history), newest first. Query: `limit` (1–100, default 20), `beforeSequence` (pass the `sequence` of the last entry of the previous page). Needs `audit:read`, like the event register it reads. |
| `GET`, `PUT`, `DELETE /api/status-list-config` | Tenant defaults: `capacity` (100 to 1,000,000), `bits`, `ttl` (minimum 60 seconds), `immediateUpdate`, `enableAggregation`. `PUT` replaces the whole object; omitted fields fall back to the environment defaults. `DELETE` resets to them. |

The environment defaults are `STATUS_CAPACITY` (10000), `STATUS_BITS` (1), `STATUS_TTL` (3600), `STATUS_IMMEDIATE_UPDATE` (`false`) and `STATUS_ENABLE_AGGREGATION` (`true`); see [Environment variables](../reference/environment-variables.md#status). `capacity` and `bits` apply to lists created afterwards. Status lists can also be managed as files; see [Configuration as code](../operate/configuration-as-code.md). In the web client, open **Status Lists**.

### Publication history

Every time a list signs and stores a new token pair, EUDIPLO records a `status_list.published` event in the [event register](../concepts/event-register.md): when and why the tokens were published, the SHA-256 digests of the JWT and the CWT exactly as the [public endpoint](#public-endpoints) serves them, and the status changes they include for the first time. The [event register reference](../reference/event-register.md#status-list-publication-record) lists the details and how a token is matched to its status changes.

To find out when a token a verifier holds was published and which revocations it contains, hash it and look the digest up:

```bash
TOKEN_DIGEST="sha-256:$(curl -s "$EUDIPLO_URL/issuers/$TENANT/status-management/status-list/$LIST_ID" | shasum -a 256 | cut -d' ' -f1)"
curl -s "$EUDIPLO_URL/api/status-lists/$LIST_ID/publications?limit=100" -H "Authorization: Bearer $TOKEN" \
  | jq --arg d "$TOKEN_DIGEST" '.[] | select(.jwtDigest == $d)'
```

This searches the newest 100 publications. For an older token, read on with `beforeSequence` set to the `sequence` of the last entry until a page comes back empty.

`GET /api/status-lists/{listId}/publications` reads the history of a list that still exists. The events stay in the register after a list is deleted; read them with `GET /api/events?type=status_list.published` (role `audit:read`). In the web client, the status list page shows the history under **Publication History** to callers with `audit:read`, with the digests and the number of status changes of each publication. Tokens published before 11.0 have no record.

To keep only one valid credential per person, combine status management with [`activeCredentials`](credential-configuration.md#keep-one-active-credential-per-subject). To revoke credentials when the wallet provider revokes the wallet unit they were issued to, set [`revokeWithWalletUnit`](../trust/attestation.md#revoke-credentials-with-their-wallet-unit).

## Publish status lists outside EUDIPLO

Verifiers fetch a status list token from the `uri` in the credential. By default that is EUDIPLO's [public endpoint](#public-endpoints), so verifiers depend on EUDIPLO being reachable; a CDN in front of it only caches the token for its `ttl`. With a publication target, EUDIPLO also pushes every signed token to object storage, where verifiers can fetch it while EUDIPLO is down or under load.

The target belongs to the tenant and applies to all of its status lists. Today it is S3-compatible object storage (AWS S3, MinIO, RustFS, Ceph and others). Set it in the Web Client (**Credential Issuance → Status Lists**, then **Publication target**), with `PUT /api/status-list-config/publication` (role `issuance:manage`), or as `statusListPublication` in the tenant's `info.json` ([Configuration as code](../operate/configuration-as-code.md)). The Web Client page also shows the target and removes it; for the secret access key it offers **Enter a value** or **Use a secret**, which lists the tenant's secrets that this field may use and says when one does not allow the endpoint's origin. Reading the target (`GET`, also the page) needs `issuance:read`; without `issuance:manage` the page is read-only. A caller without `tenant:admin` sees **Public base URL** locked, and **Endpoint** and **Bucket** too while lists are served from the target. While lists are served from it, **Key prefix** and **Public base URL** are locked and **Remove Target** is unavailable for every caller; the page says why. The target is set as:

```json
{
    "type": "s3",
    "endpoint": "https://s3.eu-central-1.amazonaws.com",
    "region": "eu-central-1",
    "bucket": "acme-status",
    "prefix": "status-lists/",
    "accessKeyId": "AKIA…",
    "secretAccessKey": { "secretRef": "status-bucket-key" },
    "publicBaseUrl": "https://status.acme.example"
}
```

| Field | Meaning |
| --- | --- |
| `endpoint` | The S3 API. It is checked against the [outbound URL policy](../reference/webhooks.md#redirect-and-limits) when stored and on every push, and every connection checks the address it resolves to, so it cannot reach a private address unless `OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS` or `OUTBOUND_URL_ALLOW_PRIVATE_NETWORK` allows it. `http:` needs `OUTBOUND_URL_ALLOW_HTTP`. |
| `region`, `bucket` | Where the objects go. |
| `prefix` | Key prefix: empty, or path segments ending in `/`; default `status-lists/`. A list's tokens are written to `<prefix><list ID>.jwt` (`application/statuslist+jwt`) and `<prefix><list ID>.cwt` (`application/statuslist+cwt`), with `Cache-Control: public, max-age=<seconds>`: half the `ttl`, when the token is renewed, or less if the token expires sooner. |
| `forcePathStyle` | `true` for most S3-compatible servers. |
| `accessKeyId`, `secretAccessKey` | Credentials that may write the objects. Give them `s3:PutObject` on the prefix only. The secret is write-only: responses show `<redacted>`, sending `<redacted>` keeps it while `endpoint` and `bucket` stay the same, and it is encrypted at rest. It can also be a [secret reference](../operate/secret-references.md) to an operator secret that a `bound` grant gives the tenant for the field `Tenant:statusListPublication.secretAccessKey`; the tenant's own variables and Vault secrets, also a whole `${EUDIPLO_ACME__…}` in `info.json`, are refused here and go through a secret of the tenant ([outbound fields](../operate/secret-references.md#outbound-fields)). An [export](../reference/config-bundle-format.md#exported-secrets) writes a stored value as a new `Secret` document and names it. Or it names a [secret of the tenant](../operate/secrets.md#use-a-secret-in-a-field), `{ "secretRef": "<id>" }`, whose `uses` list that field and whose `destinations` the origin of `endpoint`: every push reads it, so a replaced value is used at the next push, and responses and exports show the `secretRef` as written. |
| `publicBaseUrl` | Optional HTTPS URL under which the bucket's objects are public, for example a CDN or the bucket's website endpoint, so that `<publicBaseUrl>/<key>` serves an object. Setting or changing it through the API needs `tenant:admin`: it decides which server answers for the status of every new credential. While lists are served from the target, so does changing `endpoint` or `bucket`. See below. |

### What is pushed, and when

- Every time a list's tokens are signed: when the list is created, after a status change with `immediateUpdate`, and when its tokens are renewed.
- Nobody fetches a published list from EUDIPLO, which would sign it on demand, so EUDIPLO signs the tokens of every list again once half their `ttl` is over and pushes them. The copy at the target never expires while EUDIPLO runs. Without `immediateUpdate`, a status change reaches the target with that renewal, at the latest after half the `ttl` and the next sweep (every 15 seconds).
- After the target is set or changed to write somewhere else (endpoint, bucket or prefix), every list is pushed again.
- EUDIPLO keeps serving every list at its own endpoint as before.

A push always sends the newest tokens, read from the database, so a failed push never loses an update. It is retried with exponential backoff from 30 seconds up to one hour; setting the target again retries at once. Only one instance pushes a list at a time, so an older token never overwrites a newer one. The list's `publication` field shows the state; removing the target clears it. The first failure since the last successful push, and the push that ends a series of failures, are recorded in the [event register](../reference/event-register.md#event-types) (`status_list.pushed`, outcome `failure` or `success`) and in the [audit log](../operate/logging.md#audit-log) (`status_list_publication_failed`, `status_list_publication_recovered`, by the system); the retries in between are logged as warnings. Changes of the target are audited as `status_list_publication_updated` and `status_list_publication_removed`.

### Serve status lists from the target

With `publicBaseUrl`, status lists **created afterwards** carry URIs at the target, once their first tokens were pushed there; a list whose first push fails, or whose imported ID has characters other than letters, digits, `.`, `_` and `-`, is served from EUDIPLO instead, and the log says why. Creating such a list (`POST /api/status-lists`, an import, or a full list during issuance) waits for that first push. A list whose ID has other characters is never pushed. The URIs are `<publicBaseUrl>/<prefix><list ID>.jwt` for SD-JWT VCs and `<publicBaseUrl>/<prefix><list ID>.cwt` for mDOCs. Object storage serves one object per URL and ignores the `Accept` header, so the two formats have two URIs. Each token's `sub` is its URI, as the Token Status List specification requires, and the aggregation endpoint lists both.

:::warning[A list keeps its URI]
The URI of a list is part of every credential issued with it. Lists that exist when you set `publicBaseUrl` keep EUDIPLO's URI; their tokens are pushed too, but name EUDIPLO's URI as `sub`, so the copy at the target is a backup, not what verifiers fetch. A list created with a target URI keeps it, also when `publicBaseUrl` changes later: the old URL must go on serving it. For the same reason, while a list's URI points to the target, `DELETE /api/status-list-config/publication` answers `409`, and so does a `PUT` or a configuration bundle that changes `publicBaseUrl` or `prefix` (moving to another endpoint or bucket behind the same URL is allowed: copy the objects first). A startup import of `info.json` skips this check: pushes of such lists then fail and are recorded as described above. A target in `info.json` whose endpoint the outbound URL policy refuses, or whose secret reference is refused, keeps the whole file from being applied (for a new tenant, from being created); the log says why. A named secret that the tenant does not have yet passes, since the folder's secrets are imported after `info.json`; a push fails, and says why, while the secret is missing or not meant for the target. Removing `statusListPublication` from `info.json` leaves the stored target in place; remove it in the Web Client or through the API.
:::

The `aggregation_uri` in the tokens and the aggregation endpoint stay on EUDIPLO.
