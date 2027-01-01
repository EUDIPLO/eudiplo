---
title: Supported Protocols
description: Standards support matrix for issuance, presentation, credential formats, status and trust.
---

# Supported protocols

This page lists every standard and feature EUDIPLO implements, grouped by area, with a link to the guide that explains how to use it. EUDIPLO implements only the protocols of the EUDI Wallet ecosystem, so it stays interoperable with the reference wallets and uses one trust model. Which element of a qualified electronic attestation of attributes each feature produces is mapped in [QEAA profile mapping](qeaa-profile.md).

**Legend:** ✅ supported · ⚠️ partial or experimental (see note) · ❌ not supported

## Specifications

| Specification                                                                                                                                       | Role in EUDIPLO                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| [OpenID for Verifiable Credential Issuance 1.0](https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html) (OID4VCI)               | Issuance to wallets                             |
| [OpenID for Verifiable Presentations 1.0](https://openid.net/specs/openid-4-verifiable-presentations-1_0.html) (OID4VP)                            | Presentation requests and verification          |
| [SD-JWT-based Verifiable Credentials](https://datatracker.ietf.org/doc/draft-ietf-oauth-sd-jwt-vc/) (SD-JWT VC)                                    | Credential format `dc+sd-jwt`                   |
| [ISO/IEC 18013-5](https://www.iso.org/standard/69084.html) (mdoc)                                                                                   | Credential format `mso_mdoc`; `x5chain` in the unprotected IssuerAuth header unless an attestation key chain sets `protectedX5chain` ([Where the mDOC carries `x5chain`](../trust/credential-certificate-headers.md#where-the-mdoc-carries-x5chain)) |
| ISO/IEC 18013-7 Annex C                                                                                                                             | mdoc presentation over the Digital Credentials API |
| [Token Status List](https://datatracker.ietf.org/doc/draft-ietf-oauth-status-list/)                                                                 | Revocation and suspension                       |
| [OAuth 2.0 PAR (RFC 9126)](https://www.rfc-editor.org/rfc/rfc9126), [PKCE (RFC 7636)](https://www.rfc-editor.org/rfc/rfc7636), [DPoP (RFC 9449)](https://www.rfc-editor.org/rfc/rfc9449) | Authorization servers hosted by EUDIPLO         |
| [OAuth 2.0 Attestation-Based Client Authentication, draft 08](https://www.ietf.org/archive/id/draft-ietf-oauth-attestation-based-client-auth-08.html) | Wallet attestation ([known deviations](#attestation-based-client-authentication-draft-08)) |
| ETSI TS 119 602 List of Trusted Entities (LoTE)                                                                                                     | Trust lists                                     |
| ETSI TS 119 612 V2.4.1 Trusted Lists                                                                                                                | Trusted Lists for QEAAs (read only)             |
| [OpenID Federation 1.0](https://openid.net/specs/openid-federation-1_0.html)                                                                        | Federation-based trust (partial)                |

### Attestation-Based Client Authentication: draft 08

EUDIPLO verifies wallet attestations as [draft-ietf-oauth-attestation-based-client-auth-08](https://www.ietf.org/archive/id/draft-ietf-oauth-attestation-based-client-auth-08.html) describes. OpenID4VCI 1.0 references [draft 07](https://www.ietf.org/archive/id/draft-ietf-oauth-attestation-based-client-auth-07.html), which requires an `iss` claim in both JWTs that draft 08 removed. Known deviations:

- From draft 07: a Client Attestation JWT without `iss` is accepted, and an `iss` that is present is not checked.
- From draft 07: a Client Attestation PoP JWT without `iss` is accepted. For wallets that follow draft 07, a PoP that carries `iss` must still name the attestation's `sub` ([Require wallet attestation](../trust/attestation.md#2-require-wallet-attestation)); draft 08 would ignore the claim.
- From drafts 07 and 08 (item 13 of the verification rules): a `client_id` in the request is compared with the attestation's `sub` only at the token endpoint of the built-in authorization server, for the authorization code and refresh token grants. It is not compared at the pushed authorization request endpoints, for the pre-authorized code grant, or at the chained and OID4VP-based authorization servers.
- From [draft 12](https://www.ietf.org/archive/id/draft-ietf-oauth-attestation-based-client-auth-12.html), the latest draft: a Client Attestation JWT without `iat` is accepted. Draft 12 makes `iat` required in the Client Attestation JWT (section 4) and has the server check that all required claims are present (section 7.1, item 2), while draft 08 leaves it optional. The attestation's `exp` is required and checked, so its lifetime stays bounded. EUDIPLO applies no freshness policy based on the attestation's `iat` (draft 12, section 7.1, item 6).

A wallet that follows draft 07 and sends `iss` is accepted, as is one that follows draft 08 and leaves it out. A wallet that follows draft 08 and leaves out `iat` is accepted as well.

## OID4VCI (issuance)

| Feature                                    | Status | Notes                                                                                                                                       | Guide                                                         |
| ------------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Pre-authorized code flow                   | ✅     | Optional `tx_code`; the code is locked after too many wrong attempts                                                                        | [Credential offers](../issuance/credential-offers.md)         |
| Authorization code flow                    | ✅     | Built-in, external, chained and OID4VP-based authorization servers                                                                          | [Authorization servers](../issuance/authorization-servers.md) |
| Pushed authorization requests (PAR)        | ✅     | Required by every authorization server EUDIPLO hosts; wallet-initiated requests without `issuer_state` are accepted by the built-in server, except for configurations with `iaeActions`, and by chained and OID4VP-based ones for the redirect URIs in `walletInitiatedRedirectUris`                      | [Authorization servers](../issuance/authorization-servers.md) |
| PKCE                                       | ✅     | `S256` only, for every authorization code                                                                                                   | [Authorization servers](../issuance/authorization-servers.md) |
| Refresh tokens                             | ✅     | On by default for hosted authorization servers, 30-day lifetime                                                                             | [Authorization servers](../issuance/authorization-servers.md) |
| DPoP                                       | ✅     | Proofs verified per RFC 9449 (signature, `htm`/`htu`, freshness, single-use `jti`, `ath`, key binding)                                      | [Authorization servers](../issuance/authorization-servers.md) |
| Chained authorization server               | ✅     | EUDIPLO issues the tokens and delegates user login to an upstream OpenID Connect provider                                                   | [Authorization servers](../issuance/authorization-servers.md) |
| OID4VP-based authorization server          | ✅     | The wallet authorizes issuance by presenting a credential                                                                                   | [Authorization servers](../issuance/authorization-servers.md) |
| Interactive authorization endpoint         | ⚠️     | Experimental; behavior may change                                                                                                           | [Interactive authorization](../issuance/interactive-authorization.md) |
| Nonce endpoint                             | ✅     | `POST /issuers/{tenant}/vci/nonce`; nonces are single use                                                                                   | [Issuance under the hood](../concepts/issuance.md)            |
| Batch issuance                             | ✅     | Enabled when `batchSize` is greater than 1; one credential per holder key                                                                   | [Issuance configuration](../issuance/issuance-configuration.md) |
| Deferred issuance                          | ✅     | Your backend completes or fails the transaction later                                                                                       | [Deferred issuance](../issuance/deferred-issuance.md)         |
| Notification endpoint                      | ✅     | Can be disabled per tenant                                                                                                                  | [Notifications](../issuance/notifications.md)                 |
| Credential request and response encryption | ✅     | Offered in the issuer metadata; can be made mandatory per tenant                                                                            | [Issuance configuration](../issuance/issuance-configuration.md) |
| Signed issuer metadata                     | ✅     | Returned for `Accept: application/jwt`, signed with the default access key chain or the one `signedMetadata.keyChainId` names; `signedMetadata.enabled: false` turns it off | [Issuance configuration](../issuance/issuance-configuration.md#signed-metadata) |
| Wallet attestation                         | ✅     | `OAuth-Client-Attestation` headers at PAR and token endpoints of hosted authorization servers; status list or identifier list check `best_effort` by default (`walletAttestationStatusCheckMode`), from `status`, TS3 1.5 `client_status`, or both | [Wallet and key attestation](../trust/attestation.md)         |
| Key attestation                            | ✅     | `attestation` proof type, or a `key_attestation` header in `jwt` proofs; status list or identifier list check `best_effort` by default (`walletAttestationStatusCheckMode`), from `status`, TS3 1.5 `key_storage_status`, or both; the `nonce` of an attestation in a `key_attestation` header is [not enforced](../trust/attestation.md) | [Wallet and key attestation](../trust/attestation.md) |

## OID4VP (presentation)

| Feature                                   | Status | Notes                                                                                                                             | Guide                                                         |
| ----------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Signed request object by reference        | ✅     | `request_uri` with `GET` (`request_uri_method` `get`; a wallet's `wallet_nonce` is not supported)                                                                                                | [Presentation requests](../presentation/requests.md)          |
| `direct_post.jwt` response mode           | ✅     | Responses are always encrypted; plain `direct_post` is not accepted                                                              | [Presentation requests](../presentation/requests.md)          |
| DCQL                                      | ⚠️     | Including `credential_sets`, `claim_sets`, `values`, `multiple` and `trusted_authorities`; `vct_values` is matched exactly, SD-JWT VC type inheritance (`extends`) is not followed, so a `vct` that only extends a listed one is rejected | [DCQL](../presentation/dcql.md)                               |
| Session separation and response code (§13.3) | ✅  | Wallet-facing identifier separate from the session ID; one-time `response_code` on same-device redirects                         | [Sessions](../concepts/sessions.md)                           |
| Client identifier prefixes                | ✅     | `x509_hash` (default), `x509_san_dns` and `openid_federation` (the tenant's federation entity, request object with `kid`); other prefixes are not supported | [Presentation requests](../presentation/requests.md)          |
| Transaction data                          | ✅     | Hashes checked in the SD-JWT VC key binding JWT; TS12 types (`urn:eudi:sca:*`) are validated                                       | [Transaction data](../presentation/transaction-data.md)       |
| Registration certificate in the request   | ✅     | Sent as `verifier_info`                                                                                                           | [Registration certificates](../trust/registration-certificates.md) |
| Digital Credentials API                   | ✅     | `dc_api.jwt` response mode with `expected_origins`                                                                                | [Presentation requests](../presentation/requests.md)          |
| ISO 18013-7 Annex C                       | ✅     | `org-iso-mdoc` over the Digital Credentials API; does not use `redirectUri` and `clientIdScheme` of the request, refuses `transaction_data`                     | [Presentation requests](../presentation/requests.md)          |
| Status check of presented credentials     | ✅     | `statusCheckMode`: `strict` (default), `best_effort` or `disabled`                                                                | [Configure verification](../presentation/configure-verification.md) |

## Credential formats

| Format                         | Issue | Verify | Notes                                                                                                   | Guide                                                             |
| ------------------------------ | ----- | ------ | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| SD-JWT VC (`dc+sd-jwt`)        | ✅    | ✅     | Issuer trust signaled with an `x5c` header (default) or, with `sdJwtTrustFormat: federation`, by `iss` and a `kid` from the published `openid_credential_issuer` metadata, which only verifiers that use OpenID Federation can check (EUDIPLO serves no JWT VC Issuer Metadata)          | [Credential configuration](../issuance/credential-configuration.md) |
| mdoc (`mso_mdoc`)              | ✅    | ✅     | Over OID4VCI, OID4VP and ISO 18013-7 Annex C                                                            | [Credential configuration](../issuance/credential-configuration.md) |
| mdoc proximity (BLE, NFC)      | ❌    | ❌     | No device engagement or offline presentation flows                                                      |                                                                   |
| W3C VCDM formats               | ❌    | ❌     | `jwt_vc_json`, `ldp_vc` and similar are not supported                                                   |                                                                   |

## Status

| Feature                     | Status | Notes                                                                                      | Guide                                       |
| --------------------------- | ------ | ------------------------------------------------------------------------------------------ | ------------------------------------------- |
| Token Status List (publish) | ✅     | Served as JWT or CWT depending on the `Accept` header; status values 1 = revoked, 2 = suspended. Optionally also pushed to object storage, with one URI per format there ([publication target](../issuance/revocation.md#publish-status-lists-outside-eudiplo)) | [Revocation](../issuance/revocation.md)     |
| Status list aggregation     | ✅     | Enabled by default (`STATUS_ENABLE_AGGREGATION`)                                           | [Revocation](../issuance/revocation.md)     |
| Token Status List (verify)  | ✅     | Checked for presented credentials according to `statusCheckMode`                          | [Configure verification](../presentation/configure-verification.md) |
| CRL for presented certificates | ✅ | The issuer's certificate path below the listed certificate, according to `statusCheckMode`; not for SD-JWT VC issuers trusted through OpenID Federation, which have no certificate path; OCSP is not supported | [Trust lists](../trust/trust-lists.md#how-a-trust-list-is-used) |

## Trust

| Feature                                  | Status | Notes                                                                                                                       | Guide                                                              |
| ---------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| LoTE trust lists                         | ✅     | Host signed lists per tenant and consume external ones. Managed lists follow ETSI TS 119 602 Annex D (`pid-providers`) or Annex E (`wallet-providers`), or are EAA lists with EUDIPLO-defined identifiers (`eaa-providers`); previous versions are served publicly. Not enforced: that the signing certificate names the scheme territory `EU` and the scheme operator (clause 6.8.0), which a save only reports as a warning | [Trust lists](../trust/trust-lists.md), [Trust List Profiles](../trust/trust-list-profiles.md) |
| ETSI TS 119 612 Trusted Lists            | ⚠️     | Read, not published: QEAA issuers from granted `Svctype/EAA/Q` services, directly or through a list of trusted lists such as the EU LOTL; the current service status decides, the service history (status at issuance) and service information extensions are not evaluated | [Trusted Lists for QEAAs](../trust/trust-lists.md#trusted-lists-for-qeaas) |
| OpenID Federation                        | ⚠️     | Trust chains are resolved and verified, locally or by an external trust engine (EUDIPLO-specific API); trust anchor keys are registered per tenant, trust marks and naming constraints are not evaluated, protocol keys only from `jwks`. EUDIPLO publishes its own entity configuration as a leaf entity (signed locally or by a trust engine) and supports the `openid_federation` client identifier; it offers no fetch, list, resolve or trust mark endpoints | [OpenID Federation](../trust/federation.md)                        |
| Access certificates                      | ✅     | X.509 certificate of the access key chain signs requests and signed metadata and determines the `client_id`                  | [Keys and certificates](../trust/keys-and-certificates.md)         |
| Registration certificates                | ✅     | For verifiers (`verifier_info`) and issuers (`issuer_info`), issued by a registrar                                          | [Registration certificates](../trust/registration-certificates.md) |
| Credential reuse policy                  | ✅     | `credentialReusePolicy` published in the credential metadata                                                                | [Credential configuration](../issuance/credential-configuration.md) |
| Embedded disclosure policy               | ✅     | `embeddedDisclosurePolicy`: `none`, `allowList`, `rootOfTrust` or `attestationBased`. Revoking the credentials issued under a changed policy (ARF EDP_11) is opt-in per update (`revokeOnDisclosurePolicyChange`) | [Credential configuration](../issuance/credential-configuration.md#revoke-credentials-when-the-policy-changes) |

## Conformance

EUDIPLO is tested against the [OpenID Foundation conformance suite](https://openid.net/certification/about-conformance-suite/) for OID4VCI and OID4VP. To run the suite yourself, see [Testing](../contributing/testing.md). Results with individual wallets are recorded in [Wallet compatibility](wallet-compatibility.md).
