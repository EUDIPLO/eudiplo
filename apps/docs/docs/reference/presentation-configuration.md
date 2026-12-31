---
title: Presentation Configuration
---

import SchemaReference from "@site/src/components/SchemaReference";

Fields of a presentation configuration, as accepted by `POST /api/verifier/config` and in the `spec` of `config/<tenant>/presentation/<id>.json`. `PATCH /api/verifier/config/{id}` accepts the same fields, all optional. For the task-oriented guide see [Configure Verification](../presentation/configure-verification.md).

## Fields

The table is generated at build time from the Zod schema the backend validates with. The schema is strict: unknown fields are rejected. `dcql_query.credentials[]` has one shape per format (`mso_mdoc` and `dc+sd-jwt`).

<SchemaReference name="presentation-configuration" mode="table" />

## Defaults and behavior

| Field                   | Default and behavior                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                    | Used as `requestId` in [presentation requests](../presentation/requests.md).                                                                                                                                                               |
| `description`           | Internal only; not shown to the wallet user.                                                                                                                                                                                               |
| `lifeTime`              | `300`. Seconds until a request created from this configuration expires (`expiresAt` of the session).                                                                                                                                      |
| `skewSeconds`           | `60`. Clock skew tolerance for credential time checks; a request can override it.                                                                                                                                                         |
| `statusCheckMode`       | `strict` (default): status lists are checked and verification fails if a status list cannot be fetched or validated, or if a credential's status (SD-JWT VC `status` claim, mDOC MSO `status`) names only another status mechanism. Credentials without status information are accepted, except a PID whose validity period is longer than 24 hours, which fails with `verification_error` (ARF Annex 2, VCR_01, VCR_01b and VCR_14). A credential is a PID when its certificate chain matches a certificate listed with a `PID/Issuance` service in the trust lists (a CA it was issued under, or its own end-entity certificate), also if that certificate is listed with another service as well. Its validity period runs from `nbf` (else `iat`) to `exp` of the SD-JWT VC, where a selectively disclosable `iat` counts only if the wallet discloses it, or from `validFrom` to `validUntil` of the mDOC's MSO; a PID without a start or an end counts as longer than 24 hours. EAAs, Pub-EAAs and QEAAs without status information are left to the relying party's policy and accepted. `best_effort`: verification continues without the status result when the status list is unavailable (an mDOC that names a status list and an identifier list is still checked against the one that can be fetched), and accepts such a PID with a warning. Both reject a status list that is not ZLIB-compressed or decompresses to more than 16 MiB (SD-JWT VC) or 1 MiB (mDOC), and for an mDOC a status list or identifier list token in which a CBOR map repeats a key. Both fail with `verification_error`, without fetching a list, on a malformed status reference: an SD-JWT VC `status` claim that is not a non-empty object, a `status_list` that is not an object, a `uri` that is not an absolute URI, or an `idx` that is not a non-negative integer, and for an mDOC an MSO `status` that names no mechanism or a status list or identifier list `uri` that is not an absolute URI. The same mode governs the CRLs of the issuer's certificate path ([How a trust list is used](../trust/trust-lists.md#how-a-trust-list-is-used)): a revoked certificate fails with `certificate_revoked` in `strict` and `best_effort`, a CRL that cannot be fetched or verified fails with `trust_list_unavailable` in `strict` only. `disabled`: no status or CRL check. Applies to SD-JWT VC and mDOC, including ISO 18013-7. |
| `dcql_query`            | See [DCQL](../presentation/dcql.md). `<TENANT_URL>` anywhere in the query is replaced with `<PUBLIC_URL>/issuers/<tenant>`.                                                                                                               |
| `transaction_data`      | Sent with every request unless the request sets its own `transaction_data`. An ISO 18013-7 request answers `400` unless it sends `"transaction_data": []`. See [Transaction Data](../presentation/transaction-data.md).                                                                          |
| `registration_cert`     | `jwt` (the certificate from a registrar, attached to every request), `purpose` and `privacy_policy` (kept for requesting a new one). See [Registration Certificates](../trust/registration-certificates.md). |
| `webhookEndpointId`     | ID of a [webhook endpoint](webhooks.md) that receives results. A request can override it with an inline `webhook`.                                                                                                                        |
| `attached`              | Stored with the configuration; currently not sent to the wallet.                                                                                                                                                                          |
| `redirectUri`           | Same-device redirect target: an absolute URI, also with an app scheme, but not `javascript:`, `data:`, `vbscript:`, `file:`, `blob:` or `about:`. `{sessionId}` is replaced with the session ID. A request can override it, except for ISO 18013-7. See [Receive Results](../presentation/receive-results.md). |
| `accessKeyChainId`      | Access key chain that signs the request, determines the `client_id` and signs `readerAuth`. Without it, EUDIPLO uses the tenant's [default access key chain](../trust/keys-and-certificates.md#default-access-key-chain): `access` of its key chain defaults, else one picked by rule, which prefers a registrar or other CA-issued certificate. |
| `allowedOrigins`        | Unset or empty: any `expected_origin` is accepted. When set, `dc-api` and `iso-18013-7` requests must name one of these origins, or none if exactly one is listed. Not used for `uri` requests. See [Allowed origins](../presentation/configure-verification.md#allowed-origins-digital-credentials-api). |
| `readerAuth`            | `false`. ISO 18013-7 only: sign the `DeviceRequest` with the access key chain, through its KMS provider.                                                                                                                                    |
| `allowUntrustedIssuers` | `false`. `true` accepts credential queries without `trusted_authorities`; their credentials are verified without checking the issuer, so any issuer with a valid signature is accepted. For development and interoperability tests only. See [DCQL](../presentation/dcql.md#accept-only-trusted-issuers). |
| `allowOverasking`       | `false`. `true` attaches a `registration_cert.jwt` that does not authorize every credential and claim of the DCQL query instead of refusing it; the certificate's other checks still apply. No effect without a registration certificate. For development and interoperability tests only. See [Overasking check](../trust/registration-certificates.md#overasking-check). |
| `dropUnrequestedClaims` | `false`: the result contains every claim the wallet presented. `true` drops the claims the DCQL query does not request before the result is stored and published; the presentation is still accepted, and a `rawToken` is not changed. See [Drop claims that were not requested](../presentation/dcql.md#drop-claims-that-were-not-requested). |

## Validation rules

Rules that the table cannot show:

- `dcql_query.credentials` needs at least one entry; credential query IDs contain only letters, digits, `_` and `-`, and are unique.
- `meta` is required: `vct_values` (at least one) for `dc+sd-jwt`, `doctype_value` for `mso_mdoc`.
- Every credential query needs `trusted_authorities` with an `etsi_tl` trust list or an `openid_federation` trust anchor, unless `allowUntrustedIssuers` is `true`. See [DCQL](../presentation/dcql.md#accept-only-trusted-issuers).
- Every ID in `claim_sets` must reference the `id` of a claim in the same credential query; claim IDs are unique.
- Each `allowedOrigins` entry is an origin in serialized form: `https` or `http` scheme, lower-case host, a port only if it is not the default (`443`, `80`), no path, query, credentials or trailing slash. At most 100 entries.
- `transaction_data` entries whose `type` starts with `urn:eudi:sca:` must be a supported [TS12 type with a valid payload](../presentation/transaction-data.md#ts12-sca-transaction-data).
- `transaction_data` entries must name in `credential_ids` only `dc+sd-jwt` queries of the DCQL query ([Which credentials an entry may reference](../presentation/transaction-data.md#which-credentials-an-entry-may-reference)).

## Server-managed fields

Responses also contain `createdAt` and `updatedAt`. They are read-only and not part of the schema, so the API rejects them in a request body.
