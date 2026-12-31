---
title: Deferred issuance
---

Issue a credential later, for example after a manual review or a background check. Your attribute provider tells EUDIPLO to defer, the wallet polls with a transaction ID, and your backend completes or fails the transaction through the management API. A [`subjectBinding`](attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) action `defer` holds a request for review the same way, also without an attribute provider. A credential configuration can also hold every credential until a person approves it ([Approve before issuance](#approve-before-issuance)).

**Prerequisites:** an [attribute provider](attribute-provider.md) (or offer `webhook` source) for the credential configuration, and a client with the `issuance:offer` role. Deferring for approval needs neither: set `approval` on the configuration, and give the people who decide the `issuance:approve` role ([Approve before issuance](#approve-before-issuance)).

```mermaid
sequenceDiagram
    autonumber
    participant W as Wallet
    participant E as EUDIPLO
    participant B as Your backend
    W->>E: Credential request
    E->>B: Attribute provider request
    B-->>E: {"deferred": true, "interval": 5}
    E-)B: Webhook deferred.pending {"transaction_id", "session"} (optional)
    E-->>W: 202 {"transaction_id", "interval"}
    W->>E: Deferred credential request
    E-->>W: 202 {"transaction_id", "interval"}
    B->>E: POST /api/issuer/deferred/{transactionId}/complete
    W->>E: Deferred credential request
    E-->>W: 200 {"credentials": [{"credential"}]}
```

## 1. Defer in the attribute provider

Answer the attribute provider request with:

```json
{ "deferred": true, "interval": 5 }
```

EUDIPLO stores the wallet's holder key (for a configuration that needs key proofs, see below) and answers the wallet with HTTP `202` and `{ "transaction_id": "…", "interval": 5 }`. When the request asked for an encrypted response, this answer is encrypted like a credential. `interval` (seconds, default 5) is the polling interval suggested to the wallet.

Deferred requests for a configuration that needs key proofs must carry exactly one key proof with a `nonce`; a request with more `jwt` proofs than [`batchSize`](issuance-configuration.md) is refused with `invalid_credential_request` like any other, and batch requests within it (several proofs) are rejected with `invalid_proof`, or with `credential_request_denied` when a `subjectBinding` action `defer` holds them or the configuration requires [approval](#approve-before-issuance). A credential configuration that needs no key proof (an SD-JWT VC without `keyBinding` and without `config.keyAttestationsRequired`, see [Credential configuration](credential-configuration.md#4-choose-key-binding-and-proofs)) is deferred without proofs, and its credential is bound to no key.

## 2. Let the wallet poll

The wallet polls `POST /issuers/{tenant}/vci/deferred_credential` with `{"transaction_id": "…"}` and the access token of the issuance (with DPoP when `dPopRequired` is set). Like the credential request, the poll can be encrypted and can ask for an encrypted response; see [Encryption flags](issuance-configuration.md#encryption-flags). While the transaction is pending, it receives HTTP `202` with the same `transaction_id` and the polling interval ([OID4VCI 1.0, Section 9.2](https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html#name-deferred-credential-respons)), encrypted when the poll asks for an encrypted response:

```json
{ "transaction_id": "…", "interval": 5 }
```

## 3. Complete or fail the transaction

When your process has finished, provide the claims:

```bash
curl -X POST "$EUDIPLO_URL/api/issuer/deferred/$TRANSACTION_ID/complete" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "claims": { "name": "Max", "member_id": "M-001" } }'
```

Unless the configuration has `approval` ([below](#approve-before-issuance)), EUDIPLO signs the credential immediately and answers `200` with `{ "transactionId", "status": "ready", "message" }`. The claims are validated against the configuration's `fields` like every other [claim source](claims.md#validation); `claims` holds the claim values directly, not keyed by configuration ID.

Optionally send `valid_until`, when the claims stop being valid (an RFC 3339 date-time that, rounded down to the hour, is in the future, else `400`): the credential expires then at the latest ([Validity from the attribute provider](attribute-provider.md#validity-from-the-attribute-provider)). With approval, it is part of the dataset: the transaction shows it as `claimsValidUntil` (**Data valid until** in the Web Client, which no longer offers the approval once it has passed), and the digest covers it. If it passes before the credential is issued, the transaction is marked `failed`.

Optionally send `session`, the session ID your attribute provider received: a completion that names another session, or none while the credential configuration has a [`subjectBinding`](attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) rule, answers `400` and leaves the transaction pending. With such a rule, the completed claims are compared with the presented credential before signing. With the action `issue` the credential is issued; with `reject` the transaction is marked failed and returned with status `failed` and the `message` `subject_binding_<outcome>: Subject binding <outcome>`, for example `subject_binding_mismatch: Subject binding mismatch`, which the wallet also receives (the differing claims are on the session and in the event register); with `defer` the claims are stored as the dataset of the transaction, which stays `pending` until a person with `issuance:approve` approves or rejects it ([Approve before issuance](#approve-before-issuance)); the transaction then needs at least one approval, also without `approval` on the configuration and also for claims of a later completion that match. A completion is always checked against the rule, so claims that a reviewer accepts despite a mismatch are issued by approving them, not by completing again.

If the credential must not be issued:

```bash
curl -X POST "$EUDIPLO_URL/api/issuer/deferred/$TRANSACTION_ID/fail" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "error": "Identity verification failed" }'
```

`error` is optional; the wallet's next poll receives HTTP `400` with `credential_request_denied` and `error` as `error_description` (or `Transaction marked as failed`), and should stop polling ([OID4VCI 1.0, Section 9.3](https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html#name-deferred-credential-error-r)). The wallet receives the text of `error`, so do not put internal details in it. OID4VCI allows only printable ASCII without `"` and `\` in `error_description`: other characters, such as umlauts and line breaks, are replaced with a space, and a text with no allowed character is left out. The deferred transaction API returns the unchanged text as `errorMessage` until the transaction is deleted. `complete` answers `404` for an unknown transaction, one that is no longer pending, or one of a credential configuration outside the client's `allowedIssuanceConfigs`; `fail` for an unknown transaction or one of a credential configuration outside the client's `allowedIssuanceConfigs` ([API clients with least privilege](../operate/tenants-and-access.md#api-clients-with-least-privilege)). `complete` answers `409` and leaves the transaction pending when another call changed the transaction at the same time (retry), or when the credential would be valid longer than its signing certificate chain; the `message` names the key chain and both dates. Rotate the key chain or shorten `lifeTime` (an offer's `credentialLifetimeSeconds` is stored with the session and cannot be changed, so with one, rotation is the remedy unless `lifeTime` drops below it), then complete the transaction again ([Certificate validity covers the credentials](../trust/keys-and-certificates.md#certificate-validity-covers-the-credentials)). `complete` answers `503` and leaves the transaction pending when the KMS or CSC provider failed to sign the credential; complete it again once the provider is back ([When signing fails](../operate/kms.md#when-signing-fails)). With `revokeWithWalletUnit`, `complete` marks the transaction failed instead of issuing when the status maintenance period of its wallet or key attestation has ended in the meantime, and returns it with status `failed` ([Expiry within the status maintenance period](../trust/attestation.md#expiry-within-the-status-maintenance-period)).

## Learn the transaction ID

The attribute provider request carries only the session ID, not the `transaction_id`: the transaction is created after your provider answered, and only when the credential request is deferred. To learn it, let a [webhook endpoint](../reference/webhooks.md#webhook-endpoints) list `deferred.pending` in its `events`: the endpoint of the credential configuration when it names one, otherwise the endpoint of the offer. An endpoint on the credential configuration takes all its deferred events, also when it does not list them, so add the events there:

```json
{
    "id": "attribute-provider-events",
    "name": "Deferred transactions",
    "url": "https://backend.example.com/eudiplo/deferred",
    "auth": { "type": "none" },
    "events": ["deferred.pending", "deferred.completed", "deferred.failed", "deferred.rejected", "deferred.delivered"]
}
```

When a credential request is deferred, whether by your attribute provider, by a [`subjectBinding`](attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) action `defer` or for [approval](#approve-before-issuance), the endpoint receives `deferred.pending` with the `transaction_id`, the `session`, your `reference`, the credential configuration and the `cause`, stored before the wallet receives the `transaction_id`. The other `deferred.*` events report the transaction's later changes. No claim values are sent. Payload and fields: [Deferred transaction webhook](../reference/webhook-events.md#deferred-transaction-webhook).

Without such a webhook, list the pending transactions (`GET /api/issuer/deferred?status=pending`, see [List transactions](#list-transactions)); each names its `sessionId`.

## Approve before issuance

Set `approval` on a credential configuration to hold every credential of it until a person approves the data to be issued:

```json
{
  "id": "membership",
  "approval": { "fourEyes": true }
}
```

| Field | Meaning |
| --- | --- |
| `approval` | Present (also `{}`): every credential is deferred and waits for one approval. Absent or `null`: credentials are issued without approval. |
| `approval.fourEyes` | Two different people approve. The person (user or API client) who created the offer cannot give the second approval. |

Under an [issuance policy](issuance-policies.md) with `issuanceMode: deferred-with-approval`, a credential configuration must have `approval`; under `immediate` it must not. The policy does not require `fourEyes`.

The four-eyes rule tells people apart by their user or API client. Someone who may create API clients or users (`clients:manage`, `users:manage`, `tenant:admin`) and also holds `issuance:approve` can create a second identity and approve twice; keep those roles apart from the approvers.

The wallet's credential request is then answered with a `transaction_id` as in step 1, without asking your attribute provider to defer. The claims EUDIPLO resolved for the credential (from the offer, the attribute provider or the configuration's defaults) wait with the transaction as its dataset. A configuration whose attribute provider defers (`"deferred": true`) waits for `complete` first; with `approval`, `complete` checks the claims against the configuration's `fields`, stores them as the dataset and leaves the transaction `pending` instead of issuing (`"message": "Claims stored; …"`); claims that do not match answer `409` and nothing is stored. Claims resolved at the credential request are checked the same way before they wait; for claims that do not match, the wallet receives `credential_request_denied`. Calling `complete` again replaces the dataset and drops the approvals given so far. As for every deferred request, the wallet sends exactly one key proof.

A wallet that renews with a refresh token goes through approval again for every new batch. An authorization server with [`refreshTokenClaims: "token"`](authorization-servers.md#refresh-tokens-that-carry-the-claims) therefore issues no refresh token when a granted configuration has `approval`.

Approving and rejecting needs the `issuance:approve` role, which `issuance:offer` and `issuance:manage` do not include ([Roles](../reference/roles.md#how-roles-include-each-other)). In the web client, **Credential Issuance → Deferred Issuance** lists the transactions that wait and shows the data, the checks and the approvals of each, with **Approve** and **Reject**.

### Review the dataset

`GET /api/issuer/deferred/{transactionId}` returns the transaction with the `claims` to be issued and its `datasetDigest`: SHA-256 (base64url) over the canonical JSON (keys sorted, no whitespace) of the credential configuration ID, the claims and the holder key. When the claims came with `valid_until`, the response also holds `claimsValidUntil`, and the digest covers it as `validUntil` in the same format (UTC with milliseconds, such as `2027-06-30T23:59:59.000Z`). `checks` holds the outcome of the checks before the transaction was deferred:

| Check | Values |
| --- | --- |
| `keyProof` | `verified`, or `not_required` for a configuration that needs no key proof |
| `keyAttestation` | `verified` when the key proof carried a key attestation, otherwise `none` |
| `walletAttestation` | `verified` when the token request carried an accepted wallet attestation, otherwise `none` |
| `presentation` | `verified` when a presentation, for example of a PID, was verified during issuance, otherwise `none` |

`subjectBinding` holds the latest [subject-binding check](attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) of the credential configuration on the session, as on the session itself: the outcome, the action, the compared claim paths with their result and keyed digests, but no claim values. With the action `defer`, the claims wait for approval because of it.

### Approve

```bash
curl -X POST "$EUDIPLO_URL/api/issuer/deferred/$TRANSACTION_ID/approve" \
  -H "Authorization: Bearer $APPROVER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "datasetDigest": "'"$DATASET_DIGEST"'" }'
```

The approval names the digest the approver reviewed. The approval that completes the required number (one, or two with `fourEyes`) signs the credential and answers with status `ready`; an earlier one answers with status `pending` and the approvals given. With `revokeWithWalletUnit`, the completing approval answers with status `failed` instead when the status maintenance period of the wallet or key attestation has ended in the meantime, as `complete` does; so does an approval after `claimsValidUntil` has passed. The response codes:

| Status | When |
| --- | --- |
| `400` | The transaction ID is not a UUID, or the body is not `{ "datasetDigest": "…" }` |
| `403` | The caller lacks `issuance:approve` |
| `404` | No pending transaction with this ID, or one of a credential configuration outside the client's `allowedIssuanceConfigs` |
| `409` | The caller approved this transaction already, created the offer and would give the second approval, or has a token that names neither a user nor a client. The digest is not the one of the current dataset (the claims changed since the review), the transaction holds no dataset yet, another decision came first, or the credential would outlive its signing certificate. In the last case the approval is withdrawn, so the transaction can be approved again once the key chain is rotated or `lifeTime` shortened. |
| `503` | The KMS or CSC provider failed to sign the credential. The approval is withdrawn and the transaction stays pending; approve it again once the provider is back ([When signing fails](../operate/kms.md#when-signing-fails)). |

### Reject

```bash
curl -X POST "$EUDIPLO_URL/api/issuer/deferred/$TRANSACTION_ID/reject" \
  -H "Authorization: Bearer $APPROVER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "reason": "subject_mismatch", "text": "Surname differs from the PID" }'
```

It answers `400` for a transaction ID that is not a UUID or an invalid body, `403` without `issuance:approve`, `404` for no pending transaction with this ID or one outside the client's `allowedIssuanceConfigs`, and `409` when another decision came first or the token names neither a user nor a client. `reason` is one of the coded reasons below; `text` (optional, at most 2,000 characters) is recorded but not sent to the wallet. The wallet's next poll receives `credential_request_denied` with the reason's description, and the transaction is `rejected`. Any pending transaction can be rejected, also one that waits for claims.

| `reason` | `error_description` the wallet receives |
| --- | --- |
| `identity_not_verified` | The identity of the subject could not be verified |
| `attributes_not_verified` | The attributes could not be verified |
| `subject_mismatch` | The attributes do not belong to the subject of the presented identification |
| `policy_violation` | The request does not meet the issuance policy |
| `suspected_fraud` | The request was rejected |
| `other` | The request was rejected |

### Recorded decisions

Every approval and rejection is recorded in the tenant's [activity log](../operate/logging.md#audit-log) as `deferred_transaction_approved` or `deferred_transaction_rejected`: who decided, when, the transaction, session and credential configuration, the dataset digest, the approvals given and required, and for a rejection the reason and text. The [event register](../reference/event-register.md) records `deferred.approved` and `deferred.rejected` with the transaction, credential configuration, a [keyed](../reference/event-register.md#event) digest of the dataset digest, approvals and the reason code, but not who decided or the text; the approval that issues comes with `deferred.completed` (or `deferred.failed`), which the register records first. Claim values are not recorded. The transaction itself keeps its approvals (approver, time, digest) and the rejection until it is deleted 24 hours after it was created; the claims are removed once the transaction is decided.

## List transactions

`GET /api/issuer/deferred` lists the tenant's deferred transactions, newest first, with `issuance:offer` or `issuance:approve`. A client limited by `allowedIssuanceConfigs` sees only the transactions of those configurations. The list leaves out the claims; get one transaction for them.

| Query parameter | Meaning |
| --- | --- |
| `status` | Only transactions in this status (see below) |
| `awaitingApproval` | `true`: only pending transactions whose dataset still needs approvals; not combined with `status` (`false` is refused) |
| `credentialConfigurationId` | Only transactions of this configuration |
| `minAgeSeconds`, `maxAgeSeconds` | Only transactions created at least or at most this many seconds ago (up to 366 days; `minAgeSeconds` must not exceed `maxAgeSeconds`) |
| `page`, `pageSize` | Page (from 1) and page size (1 to 100, default 25); `total` counts all matches |

## Transaction states

| Status | Meaning | Wallet's next poll |
| --- | --- | --- |
| `pending` | Waiting for complete or fail, or for approval | `202` with `{"transaction_id": "…", "interval": 5}` |
| `ready` | Credential signed | `{"credentials": [{"credential": "…"}]}` (once) |
| `retrieved` | The wallet fetched the credential | `invalid_transaction_id` |
| `failed` | Marked as failed, or its deferral could not be encrypted for the wallet, which then never got the `transaction_id` | `credential_request_denied` |
| `rejected` | Rejected by an approver | `credential_request_denied` |
| `expired` | 24 hours passed since the transaction was created | `invalid_transaction_id` |

Expired transactions are deleted every hour. A poll with an access token of an authorization server that the credential configuration [does not allow](credential-configuration.md#limit-the-authorization-servers) answers `credential_request_denied` in every state. A poll with an access token that does not belong to the transaction's session also answers `invalid_transaction_id`.
