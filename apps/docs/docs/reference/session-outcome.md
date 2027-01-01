---
title: Session Outcome
---

Statuses, result fields and failure codes of EUDIPLO sessions, as returned by `GET /api/session/{id}`, sent in [SSE events](../presentation/receive-results.md#server-sent-events) and in [webhooks](webhooks.md). How to receive them is described in [Receive Results](../presentation/receive-results.md).

## Statuses

| Status      | Presentation session                                                                                           | Issuance session                                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `active`    | Request created; the wallet has not fetched it yet.                                                            | Offer created.                                                                                    |
| `fetched`   | The wallet fetched the request object. ISO 18013-7 and Digital Credentials API sessions skip this status.      | The first credential of the session was issued.                                                   |
| `completed` | The presentation was verified.                                                                                 | The wallet reported `credential_accepted` ([Notifications](../issuance/notifications.md)).        |
| `failed`    | Verification failed, or the wallet sent an error response (for example the user declined).                    | The wallet reported `credential_failure` or `credential_deleted`; see [Issuance notifications](#issuance-notifications). |
| `expired`   | `expiresAt` passed before the session finished.                                                                | The offer expired before it was redeemed ([Credential Offers](../issuance/credential-offers.md)). |
| `cancelled` | An operator cancelled the request.                                                                             | An operator [cancelled](../concepts/sessions.md#cancelling-an-offer) the offer before it was redeemed. |

Sessions only move forward: `active` → `fetched` → `completed`, `failed`, `expired` or `cancelled`. The last four are terminal; a later offer redemption or presentation request is rejected with `400`, and a late presentation response never overwrites the final status. A late [issuance notification](#issuance-notifications) is accepted and recorded but leaves status and result alone.

Expiry is enforced when a wallet uses the session: a presentation request or response after `expiresAt` gets `400` ("The session has expired"). The status itself changes to `expired` when the session maintenance job runs, every `SESSION_TIDY_UP_INTERVAL` seconds (default 3600). Until then an overdue session still shows `active` or `fetched`.

## Result fields

| Field              | Content                                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`           | See above.                                                                                                                                                                                  |
| `credentials`      | Only when `completed`. OpenID4VP: `[{ "id": "<query id>", "values": [ { <claims> } ] }]`, one `values` entry per presented credential. ISO 18013-7: `[{ "id", "format": "mso_mdoc", "docType", "claims" }]`. |
| `outcome`          | Structured result, see below. Set on `completed` and `failed`, for issuance once the wallet sent a notification.                                                                                                                              |
| `failureCode`      | Stable code of a classified failure, see [failure codes](#failure-codes). Absent or `null` otherwise.                                                                                        |
| `errorReason`      | Short, display-safe description of the failure.                                                                                                                                             |
| `lastIssuanceError` | Issuance only: the latest refused credential request, see [Failed credential requests](#failed-credential-requests); `null` when there is none. |
| `cancelReason`     | The `reason` given when the session was [cancelled](../concepts/sessions.md#cancelling-an-offer); `null` when none was given or the session was cancelled before 10.0.                                                                |
| `responseCode`     | One-time code of a completed OpenID4VP or ISO 18013-7 presentation; compare it with the `response_code` of a [same-device redirect](../presentation/receive-results.md#same-device-redirect). Left out for callers that read the session only through `sessions:read`. |
| `consumedAt`       | When the presentation completed.                                                                                                                                                            |
| `expiresAt`        | When the request expires (presentation configuration `lifeTime`, default 300 seconds).                                                                                                      |
| `transaction_data` | The [transaction data](../presentation/transaction-data.md) sent with the request.                                                                                                          |

mDOC data elements are CBOR values; their claims hold them as JSON, in the session and in webhooks. The claims are keyed by element name across namespaces: an element the query requests as `[namespace, element]` carries the value of that namespace and is left out when that namespace does not disclose it; any other element carries the value of the last namespace that has it. A map, such as the PID's `place_of_birth`, becomes an object (keys that are not text become text, a byte string key base64url) and a set an array. A `full-date` becomes `YYYY-MM-DD` text such as `"1964-08-12"`, a `tdate` or epoch date an ISO 8601 date-time with milliseconds such as `"2026-01-02T03:04:05.000Z"`. An integer outside ±(2^53 − 1) becomes a decimal string. NaN, infinity, `undefined` and an invalid date become `null`, and a value with an unknown tag becomes `{ "value", "tag" }`. A byte string, such as a `portrait`, is not converted and appears as an object holding its bytes as numbers. A DCQL [`values`](../presentation/dcql.md#accept-specific-values) check compares these JSON values.

## Outcome

```json
{
    "result": "failed",
    "source": "verifier",
    "error": "trust_chain_not_trusted",
    "message": "The credential issuer is not in the trusted list.",
    "credentials": [
        {
            "id": "pid",
            "format": "mso_mdoc",
            "docType": "eu.europa.ec.eudi.pid.1",
            "verified": false,
            "error": "trust_chain_not_trusted",
            "message": "The credential issuer is not in the trusted list."
        }
    ]
}
```

| Field                      | Content                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `result`                   | `success` or `failed`.                                                                                                                                             |
| `source`                   | Who decided the result: `wallet` for a wallet error response or an OpenID4VCI notification, `verifier` when EUDIPLO verified the presentation.                      |
| `error`                    | Failure code; same value as `failureCode`. Only for classified failures.                                                                                           |
| `message`                  | Short, display-safe message; same value as `errorReason`.                                                                                                          |
| `description`              | The wallet's own text: `error_description` of a wallet error response, or `event_description` of a `credential_failure` or `credential_deleted` notification. Wallet-controlled; show it as plain text only.    |
| `credentials[]`            | Per credential query. On success every presented query with `"verified": true`; on a classified verification failure the credential that failed, with its `error` and `message`. |
| `credentials[].format`, `docType` | Credential format and, for mDOC, the docType, when known.                                                                                                    |
| `credentials[].trust`      | Success only, when an issuer was matched: the matched trust list entry (`matchedIssuer`: the entry's name, else the subject of its issuance certificate; `issuanceThumbprint`, `matchMode`, `revocationThumbprint`), or under OpenID Federation the issuer's entity ID with `matchMode` `federation`. For the first presented credential of each query. |
| `credentials[].warnings[]` | Reserved for non-fatal conditions (`code`, `message`) observed while verifying the credential; currently never set.                                                |

Branch on `error`; treat `message` as display text. Detailed diagnostics of a failure, such as certificate subjects or trust list URLs, are never part of the outcome; they go to the server log and the [session log](#session-logs).

## Failure codes

### Credential verification

The same codes are used for SD-JWT VC and mDOC, in OpenID4VP and ISO 18013-7 flows. A minor release may add codes; treat an unknown code like `verification_error`. An issuer listed only in a trust list discarded as outdated, or in a Trusted List that a list of trusted lists points to and that could not be loaded, counts as not listed (`no_trust_chain_to_root` or `trust_chain_not_trusted`); the server log line `Discarded outdated trust list(s) ...` or `Discarded outdated or unavailable trust list(s) ...` names the discarded lists, and so does the [session log](#session-logs) when it is enabled.

| Code                      | Message                                                                          | Cause                                                                                                                  |
| ------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `signature_invalid`       | The credential signature is invalid.                                             | Issuer or device signature does not verify: tampered credential, wrong session transcript or key mismatch. For an SD-JWT VC, also the signature of its status list. |
| `no_trust_chain_to_root`  | The credential issuer does not chain to a trusted root.                          | No certificate path could be built from the credential's certificate, or from the signing certificate of an SD-JWT VC's status list: one past the [size limits](../trust/trust-lists.md#size-limits) or a circular one (for an mDOC, when EUDIPLO's own check of the issuer's path finds it after the mDOC library's check passed); a path that breaks the [certificate path constraints](../trust/trust-lists.md#certificate-path-constraints), such as an issuing certificate in the path without `cA` or an unsupported critical extension, also in the path of its status list signer (or an mDOC's identifier list signer); or, under OpenID Federation, no valid trust chain from the SD-JWT VC's issuer to a trust anchor, or no key `kid` in its metadata. |
| `trust_chain_not_trusted` | The credential issuer is not in the trusted list.                                | The certificate path matches no PID, Pub-EAA or EAA issuance entry of the trust list, nor a granted qualified QEAA service of a Trusted List ([Trusted Lists for QEAAs](../trust/trust-lists.md#trusted-lists-for-qeaas)): the issuer is not listed, or, for example, it ends at the `WalletSolution/Issuance` certificate of an entity that is also listed with one of these issuance services ([Trust lists](../trust/trust-lists.md#how-a-trust-list-is-used)). Also when the issuer's service is ignored for its `ServiceStatus` or a missing type ([Service status and type](../trust/trust-lists.md#service-status-and-type)). Also a status list (or an mDOC's identifier list) that is not signed under the signer the trust list requires, or, under OpenID Federation, an SD-JWT VC status list signed with a key its issuer does not list. |
| `trust_list_unavailable`  | The trusted list, a status list or a certificate revocation list could not be loaded, so the credential could not be validated. | A configured trust list could not be fetched, parsed or signature-checked, the lists of an `etsi_tl` entry hold more than 1,000 certificates together ([Size limits](../trust/trust-lists.md#size-limits)), or every list of the entry is outdated (with several entries, the reason of the first one when none trusts the issuer): no valid `NextUpdate` or one that has passed, or no valid `LoTESequenceNumber` or `TSLSequenceNumber` or a lower one than a list accepted before. For a Trusted List, also when it is not signed by one of its `signingCertificates`, when none of the lists its list of trusted lists points to could be loaded and no other list of the `etsi_tl` entry is left, or when it points to more than 64 lists to follow ([Trusted Lists for QEAAs](../trust/trust-lists.md#trusted-lists-for-qeaas)); or, under OpenID Federation, the federation statements or the trust engine could not be reached. EUDIPLO fails closed. Also, with `statusCheckMode` `strict`, a status list that could not be fetched, or a CRL of the issuer's certificate path that could not be fetched, does not verify, is outdated or cannot be used for the certificate (a delta CRL, a CRL whose issuing distribution point does not cover the certificate, or one with a critical extension EUDIPLO cannot process), whose check did not finish within 15 seconds, or that covers only some revocation reasons and does not list the certificate while no CRL for every reason could be checked ([How a trust list is used](../trust/trust-lists.md#how-a-trust-list-is-used)); `best_effort` accepts the credential then. This is a verifier-side problem. |
| `certificate_expired`     | The credential issuer certificate is expired or not yet valid.                  | A certificate in the path is outside its validity period. Also a certificate from its status list signer (or an mDOC's identifier list signer) up to the certificate the trust list requires it to be signed under. |
| `certificate_revoked`     | The credential issuer certificate has been revoked.                              | A certificate of the issuer's path below the certificate the trust list lists is on the CRL its CRL distribution point names ([How a trust list is used](../trust/trust-lists.md#how-a-trust-list-is-used)), with `statusCheckMode` `strict` or `best_effort`. Also a certificate on hold (reason `certificateHold`): after its CA lifts the hold, the credential verifies again once EUDIPLO has fetched a CRL that no longer lists the certificate. The server log, and the session log when it is enabled, names the reason. |
| `x5c_missing`             | The credential is missing its issuer certificate chain.                         | The credential carries no `x5c` certificate chain.                                                                     |
| `credential_revoked`      | The credential has been revoked.                                                 | The credential's status list entry is `0x01` (Invalid), or an mDOC's identifier is in its identifier list. The issuer revoked it; it will not verify again. |
| `credential_suspended`    | The credential is suspended.                                                     | The credential's status list entry is `0x02` (Suspended). The issuer may reinstate it, after which it verifies again. |
| `verification_error`      | The credential could not be verified.                                            | Any other verification error, including a status list entry with an application-specific or unassigned status, such as `0x03`, an SD-JWT VC status list that cannot be read or is outside its time claims, a status list or mDOC identifier list whose `ttl` is not a positive number, a malformed `x5c`, an `x5c` or `x5chain` of more than 10 certificates (the credential's, its status list's or an mDOC identifier list's), an mDOC whose certificate path, or that of its status list or identifier list, exceeds the [size limits](../trust/trust-lists.md#size-limits), an mDOC presentation that is not base64url without padding, an mDOC in which a CBOR map repeats a key, such as a COSE header label, or whose status list or identifier list does, an SD-JWT VC without `iss` or `kid` under OpenID Federation, and an mDOC whose issuer signature verifies and whose only trusted authority is an OpenID Federation (with a signature that does not verify, it fails with `signature_invalid`).                              |

### DCQL credential types and claim values

| Code                   | Message                                                                                     | Cause                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `claim_value_mismatch` | `Disclosed claim values do not match the requested values for credential '<id>': <paths>` | A disclosed claim is not one of the [`values`](../presentation/dcql.md#accept-specific-values) of its claim query. With `claim_sets`, no set matched and at least one disclosed claim had another value. |
| `credential_type_mismatch` | `Credential '<id>' is not of a requested type: vct_values accepts <types>` (or `doctype_value accepts <docType>`) | The presented SD-JWT VC's `vct` is not one of the query's `meta.vct_values`, or the mDOC's docType is not its `meta.doctype_value` ([Credential type](../presentation/dcql.md#credential-type)). Also in ISO 18013-7 flows, where the wallet receives the code and message as for credential verification failures. |

The messages name the credential query, the claim paths and the accepted types from the configuration, never the disclosed values or the presented type. The outcome has no `credentials` entry for these codes. A type mismatch is reported before value mismatches, and a value mismatch before missing claims of the same credential.

### Wallet error responses

When the wallet answers with an OAuth error instead of a presentation, for example because the user declined, EUDIPLO records the wallet's code as `failureCode` (`access_denied`, `invalid_request`, `vp_formats_not_supported`, `wallet_unavailable`, ...). `errorReason` and `outcome.message` read `Wallet error: <error>: <error_description>`; `outcome.source` is `wallet` and `outcome.description` holds the wallet's `error_description` on its own. The wallet gets HTTP `200`, as OpenID4VP 1.0 §8.2 requires, with a `redirect_uri` carrying `error` and `error_description` if a redirect is configured. EUDIPLO accepts the error both as form parameters and inside an encrypted `direct_post.jwt` response.

### Failed credential requests

A refused credential request does not end an issuance session, because the wallet can send it again: with the same access token while that is valid, or after a token refresh. The status does not change: it usually stays `active`, or `fetched` when another credential of the session was issued. `lastIssuanceError` says what went wrong. The Web Client shows it on the session page and `eudiplo session show` prints it. Typical causes are an attribute provider that does not answer, claims that do not match the credential configuration, an invalid key proof or a failed signature.

```json
{
    "lastIssuanceError": {
        "credentialConfigurationId": "membership",
        "error": "invalid_credential_request",
        "message": "Error sending claims webhook: the webhook answered with HTTP 500",
        "occurredAt": "2026-12-22T18:01:12.000Z"
    }
}
```

`error` is the code the wallet received. `message` never holds claim values; an unexpected failure is recorded as `Internal error`, with the details in the server log. A failed signature and a signing certificate that ends before the credential would are recorded with the general text the wallet gets; the server log names the cause ([troubleshooting](../troubleshooting.md), [when signing fails](../operate/kms.md#when-signing-fails)). Only the latest failure is kept: a later one replaces it, and it becomes `null` once a credential of the same configuration is issued or deferred in this session. A refresh token that [carries the claims](../issuance/authorization-servers.md#refresh-tokens-that-carry-the-claims) continues in a new session, so the earlier one keeps its error. The [event register](event-register.md) lists every refusal as `issuance.rejected`. Requests refused before EUDIPLO knows the session, for example with an invalid access token or without a key proof, are not recorded on it.

### Issuance notifications

When a wallet sends an [OpenID4VCI notification](../issuance/notifications.md), EUDIPLO records its result on the issuance session, with `outcome.source` set to `wallet`; for `credential_failure` and `credential_deleted`, the notification's `event_description` becomes `outcome.description`:

| Event                 | Status      | `failureCode` | `errorReason` and `outcome.message`         |
| --------------------- | ----------- | ------------- | ------------------------------------------- |
| `credential_accepted` | `completed` | none          | none                                        |
| `credential_deleted`  | `failed`    | `credential_deleted` | `The wallet user rejected the credential` |
| `credential_failure`  | `failed`    | `credential_failure` | `The wallet could not store the credential` |

Only the first event finishes the session: it moves a `fetched` session to `completed` or `failed` and writes the fields above. A wallet that received several credentials in one session can notify for each, and may notify again; those later events are stored on their entry in `notifications` and sent to the webhook, but status, `outcome`, `failureCode` and `errorReason` keep the first event's result. Before 10.0 the latest event decided.

### Other failures

Some failures have no code; `failureCode` and `outcome.error` are absent and `errorReason` describes the problem. Examples:

- `Missing required credentials: ...` or `Missing required claims for credential '...': ...`: the response does not satisfy the DCQL query.
- `Presentation validation failed: ...`: for example a transaction data hash mismatch, an invalid key binding, or several presentations for a query without `multiple`.
- `HPKE decryption failed`: an ISO 18013-7 response that cannot be decrypted.

### What the wallet or browser receives

An OpenID4VP response that fails verification is answered with `400` and an error body with `statusCode`, `timestamp` and `path` but no `message`; the session status says why. With a configured redirect the body also contains `redirect_uri` with `error=invalid_request` and the message as `error_description`, unless the redirect URI [cannot be used](../presentation/receive-results.md#same-device-redirect). An encrypted OpenID4VP response that cannot be decrypted, uses encryption the request did not advertise ([Keys and algorithms](../concepts/security-model.md#keys-and-algorithms)), or whose `nbf` or `exp` is out of range, is answered with `400` and a `message` starting `Could not decrypt the authorization response`, without `redirect_uri`; the session keeps its status, so the wallet can send the response again. The same holds for a decrypted response that is no valid DCQL authorization response, for example one whose `vp_token` entries are not non-empty arrays of strings: it is answered with `400` and a `message` starting `Invalid authorization response`, without `redirect_uri`. An ISO 18013-7 response that fails verification is answered with `400` and the code:

```json
{
    "statusCode": 400,
    "timestamp": "2026-10-03T10:01:12.000Z",
    "path": "/presentations/3f0c1d9e-4c1b-4f63-9a59-2f4f0b6a2c11/iso-18013-7",
    "error": "trust_chain_not_trusted",
    "message": "The credential issuer is not in the trusted list."
}
```

## Session logs

`GET /api/session/{id}/logs` returns the log entries stored for a session (`timestamp`, `level` (`info`, `warn` or `error`), `stage`, `message`, `detail`). Entries are only stored with `LOG_ENABLE_SESSION_LOGGER=true` and `LOG_SESSION_STORE` set to `errors` (warnings and errors), `all` or `verbose` (also the stack trace of each error, in `detail.errorStack`); by default nothing is stored. [Logging](../operate/logging.md#session-logs) lists which steps are stored at which level; the variables are in [Environment Variables](environment-variables.md#logging).
