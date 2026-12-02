---
title: Deferred issuance
---

Issue a credential later, for example after a manual review or a background check. Your attribute provider tells EUDIPLO to defer, the wallet polls with a transaction ID, and your backend completes or fails the transaction through the management API. A [`subjectBinding`](attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) action `defer` holds a request for review the same way, also without an attribute provider.

**Prerequisites:** an [attribute provider](attribute-provider.md) (or offer `webhook` source) for the credential configuration, and a client with the `issuance:offer` role.

```mermaid
sequenceDiagram
    autonumber
    participant W as Wallet
    participant E as EUDIPLO
    participant B as Your backend
    W->>E: Credential request
    E->>B: Attribute provider request
    B-->>E: {"deferred": true, "interval": 5}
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

EUDIPLO stores the wallet's holder key (for a configuration that needs key proofs, see below) and answers the wallet with HTTP `202` and `{ "transaction_id": "…", "interval": 5 }`. `interval` (seconds, default 5) is the polling interval suggested to the wallet.

Deferred requests for a configuration that needs key proofs must carry exactly one key proof with a `nonce`; batch requests (several proofs) are rejected with `invalid_proof`, or with `credential_request_denied` when a `subjectBinding` action `defer` holds them. A credential configuration that needs no key proof (an SD-JWT VC without `keyBinding` and without `config.keyAttestationsRequired`, see [Credential configuration](credential-configuration.md#4-choose-key-binding-and-proofs)) is deferred without proofs, and its credential is bound to no key.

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

EUDIPLO signs the credential immediately and answers `200` with `{ "transactionId", "status": "ready", "message" }`. The claims are validated against the configuration's `fields` like every other [claim source](claims.md#validation); `claims` holds the claim values directly, not keyed by configuration ID.

Optionally send `session`, the session ID your attribute provider received: a completion that names another session, or none while the credential configuration has a [`subjectBinding`](attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) rule, answers `400` and leaves the transaction pending. With such a rule, the completed claims are compared with the presented credential before signing. With the action `issue` the credential is issued; with `reject` the transaction is marked failed and returned with status `failed` and the `message` `subject_binding_<outcome>: Subject binding <outcome>`, for example `subject_binding_mismatch: Subject binding mismatch`, which the wallet also receives (the differing claims are on the session and in the event register); with `defer` the request answers `409` and the transaction stays pending for your review. A completion is always checked against the rule, so claims that a reviewer accepts despite a mismatch cannot be issued through this endpoint yet.

If the credential must not be issued:

```bash
curl -X POST "$EUDIPLO_URL/api/issuer/deferred/$TRANSACTION_ID/fail" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "error": "Identity verification failed" }'
```

`error` is optional; the wallet's next poll receives HTTP `400` with `credential_request_denied` and `error` as `error_description` (or `The credential issuance has failed`), and should stop polling ([OID4VCI 1.0, Section 9.3](https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html#name-deferred-credential-error-r)). The wallet receives `error` as it is, so do not put internal details in it. `complete` answers `404` for an unknown transaction, one that is no longer pending, or one of a credential configuration outside the client's `allowedIssuanceConfigs`; `fail` for an unknown transaction or one of a credential configuration outside the client's `allowedIssuanceConfigs` ([API clients with least privilege](../operate/tenants-and-access.md#api-clients-with-least-privilege)). `complete` answers `409` and leaves the transaction pending when the credential would be valid longer than its signing certificate chain; the `message` names the key chain and both dates. Rotate the key chain or shorten `lifeTime`, then complete the transaction again ([Certificate validity covers the credentials](../trust/keys-and-certificates.md#certificate-validity-covers-the-credentials)). With `revokeWithWalletUnit`, `complete` marks the transaction failed instead of issuing when the status maintenance period of its wallet or key attestation has ended in the meantime, and returns it with status `failed` ([Expiry within the status maintenance period](../trust/attestation.md#expiry-within-the-status-maintenance-period)).

:::caution[Transaction ID]
EUDIPLO currently does not send the `transaction_id` to your backend: the attribute provider request carries only the session ID, and no management endpoint lists transactions. Only the wallet receives the ID.
:::

## Transaction states

| Status | Meaning | Wallet's next poll |
| --- | --- | --- |
| `pending` | Waiting for complete or fail | `202` with `{"transaction_id": "…", "interval": 5}` |
| `ready` | Credential signed | `{"credentials": [{"credential": "…"}]}` (once) |
| `retrieved` | The wallet fetched the credential | `invalid_transaction_id` |
| `failed` | Marked as failed | `credential_request_denied` |
| `expired` | 24 hours passed since the transaction was created | `invalid_transaction_id` |

Expired transactions are deleted every hour. A poll with an access token that does not belong to the transaction's session also answers `invalid_transaction_id`.
