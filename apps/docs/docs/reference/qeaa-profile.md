---
title: QEAA profile mapping
description: Which EUDIPLO feature produces each element a qualified electronic attestation of attributes must carry, for SD-JWT VC and mdoc.
---

# QEAA profile mapping

This page maps each element that a qualified electronic attestation of attributes (QEAA) must or should carry to the EUDIPLO setting, claim or header that produces it, for SD-JWT VC and mdoc. It covers what EUDIPLO can put into the credential; whether you may issue QEAAs at all depends on your status as a qualified trust service provider, which is outside EUDIPLO.

**Status:** **Automatic**, EUDIPLO adds it without configuration · **Configuration**, you set it up as described in the linked guide · **Not supported**, EUDIPLO cannot produce it yet; where an issue tracks it, the cell links it · **Outside EUDIPLO**, an obligation of the provider or its certificate authority.

## Sources

The texts below were read on 2 December 2026.

| Source | What it requires |
| --- | --- |
| [Regulation (EU) No 910/2014](http://data.europa.eu/eli/reg/2014/910/oj), Annex V, as inserted by [Regulation (EU) 2024/1183](http://data.europa.eu/eli/reg/2024/1183/oj) | The content of a QEAA, points (a) to (i) |
| [Commission Implementing Regulation (EU) 2025/1569](http://data.europa.eu/eli/reg_impl/2025/1569/oj) | Article 3 and Annex II: issuance; Article 4: revocation. Its annexes are I to III; the content requirements are those of Annex V of Regulation (EU) No 910/2014 |
| [Commission Implementing Regulation (EU) 2024/2979](http://data.europa.eu/eli/reg_impl/2024/2979/oj), Annex II, as replaced by [Commission Implementing Regulation (EU) 2026/1731](http://data.europa.eu/eli/reg_impl/2026/1731/oj), Article 2(11) and Annex IV | The format. CIR 2025/1569, Annex II, point (1), requires a format "according to one of the standards listed in Annex II" of CIR 2024/2979, which now makes clauses 2 to 6 of ETSI TS 119 472-1 V1.2.1 apply, with adaptations |
| [ETSI TS 119 472-1 V1.2.1 (2026-02)](https://www.etsi.org/deliver/etsi_ts/119400_119499/11947201/01.02.01_60/ts_11947201v010201p.pdf) | Profiles for SD-JWT VC (clause 5) and ISO/IEC mdoc (clause 6). Requirement IDs on this page are from this document; in clauses 4.2.11.1, 4.2.13, 5.2.10.1 and 6.2.10.1 they follow the text as adapted by CIR 2026/1731, Annex IV |

The high-level requirements of the EUDI Wallet Architecture and Reference Framework (ARF Annex 2) could not be retrieved for this page and are not mapped. Neither are scheme-specific attestation rulebooks: they add attributes, not the elements below.

## Elements of a QEAA

| Element | Requirement | SD-JWT VC | mdoc | How EUDIPLO produces it | Status |
| --- | --- | --- | --- | --- | --- |
| Qualified status | Annex V (a); QEAA-5.2.2.2-01/02, QEAA-6.2.2.2-01/02 | Claim `category` with the value `urn:etsi:esi:eaa:eu:qualified` | Data element `category` in the namespace `org.etsi.01947201.010101`, same value | A claim field with `defaultValue`, not disclosable in SD-JWT VC ([example](#example-configuration)) | Configuration |
| Issuer: name, Member State, registration number | Annex V (b); QEAA-5.2.4.2-01 to 03, QEAA-6.2.4.2-01, EAA-6.2.4.1-01/03 | The qualified certificate in `x5c`. Because the credential carries that certificate, the claims `issuing_authority`, `issuing_country` and `iss_reg_id` must be left out (EAA-5.2.4.1-03, -07, -11). EUDIPLO sets `iss` to `{PUBLIC_URL}/issuers/{tenant}` | The qualified certificate in `x5chain`, and the data element `issuing_authority_unicode` (or `issuing_authority` for an mDL), optionally `issuing_country` | The certificate of the attestation key chain that `keyChainId` selects ([Import a key and certificate](../trust/keys-and-certificates.md#import-a-key-and-certificate)); the mdoc data elements as claim fields | Configuration |
| Subject | Annex V (c); EAA-5.5-01/06 (should), EAA-6.5-01/02 (shall). Every attribute refers to the subject: QEAA-5.2.5.5-01, QEAA-6.2.5.5-01 | Holder key in `cnf` | Device key in `deviceKeyInfo` of the Mobile Security Object | `keyBinding: true` for SD-JWT VC; always for mdoc ([Key binding](../issuance/credential-configuration.md#4-choose-key-binding-and-proofs)). EUDIPLO does not mark pseudonyms | SD-JWT VC: Configuration; mdoc: Automatic |
| Attested attributes | Annex V (d) | Claims, disclosable as configured | `IssuerSignedItem` per data element | `fields[]` and the claim sources ([Claims](../issuance/claims.md)); per-claim sources, freshness and authentic sources ([Claim sources and authentic sources](../issuance/authentic-sources.md)) | Configuration |
| Validity period | Annex V (e); EAA-5.2.7.1-01 to 04, EAA-6.2.7.1-01 to 05 | `nbf` and `exp` | `validFrom` and `validUntil` in `validityInfo` | `exp` and `validUntil` from `lifeTime`, rounded up to `timeGranularity` (by default the hour); mdoc defaults to one year ([Lifetime](../issuance/credential-configuration.md#5-set-the-lifetime-and-signing-key)). An offer can shorten it per credential configuration with `credentialLifetimeSeconds`, never extend it ([Credential lifetime](../issuance/credential-offers.md#credential-lifetime)), and so can the attribute provider with [`valid_until`](../issuance/attribute-provider.md#validity-from-the-attribute-provider). SD-JWT VCs carry `nbf` equal to `iat`, the issuance time rounded down to `timeGranularity`; EUDIPLO's verifier rejects an SD-JWT VC whose `nbf` lies further ahead than [`skewSeconds`](presentation-configuration.md) of the presentation configuration, or of the [request](../presentation/requests.md) | mdoc: Automatic; SD-JWT VC `exp`: Configuration; per offer: Configuration; `nbf`: Automatic |
| Attestation identity code | Annex V (f); EAA-4.2.3-01, EAA-5.2.3-02, EAA-6.2.3-01 | `jti` (optional in the profile) | Data element `document_number` (mandatory) | mdoc: a claim field whose value the [attribute provider](../issuance/attribute-provider.md) or the offer supplies. SD-JWT VCs carry no `jti` | mdoc: Configuration; SD-JWT VC: Not supported |
| Scheme of the attestation | Annex V (f); EAA-5.2.1.2-01 to 03 | `vct` pointing to the type metadata, and `vct#integrity` | `docType` | `vct` (an object makes EUDIPLO host the type metadata) and `config.docType`. For type metadata EUDIPLO hosts, `vct#integrity` is the SHA-256 digest of the document served at the `vct` URL; a `vct` URI is issued without `vct#integrity` ([Credential format and type](../issuance/credential-configuration.md#1-choose-format-and-type)). Every change of issued content gives the configuration a new `version`, which the session and the event register record ([Versions](../issuance/credential-configuration.md#versions)) | Configuration; `vct#integrity`: Automatic for hosted type metadata, Not supported for a `vct` URI ([#1781](https://github.com/EUDIPLO/eudiplo/issues/1781)) |
| Qualified electronic seal or signature | Annex V (g); QEAA-5.6.2-01, QEAA-6.6.2-01, QEAA-4.6.2-04 | Compact JWS | COSE_Sign1 `IssuerAuth` | EUDIPLO signs with the attestation key chain. It is a qualified seal only when the certificate is a qualified certificate following ETSI TS 119 412-6 and the key is held as your QTSP rules require, for example in an HSM or a CSC service ([KMS](../operate/kms.md)). SD-JWT VCs and mdocs are signed by the key chain's provider, CSC included; a failed signing call issues nothing, the wallet sends the request again, and the status list index of the failed attempt is never given to a credential ([When signing fails](../operate/kms.md#when-signing-fails)) | Configuration; certificate and key custody: Outside EUDIPLO |
| Location of the certificate | Annex V (h); QEAA-5.6.2-02/03, QEAA-6.6.2-02 to 04 | Protected header `x5u` and `x5t#S256` (shall), `x5c` (should) | Protected header `x5u` and `x5t` with SHA-256 (shall), `x5chain` (should, protected) | The chain is always in `x5c` (protected) and in `x5chain` (by default in the unprotected header of `IssuerAuth`, as ISO/IEC 18013-5 places it). `credentialHeaders` on the attestation key chain, `{ "x5u": true, "thumbprint": true }`, adds `x5u` and `x5t#S256` (SD-JWT VC) or `x5u` and `x5t` (mdoc) to the protected header, and EUDIPLO serves the chain at the `x5u` URL; `"protectedX5chain": true` moves `x5chain` into the protected header, which verifiers that follow only ISO/IEC 18013-5 do not read ([Certificate headers in credentials](../trust/credential-certificate-headers.md#where-the-mdoc-carries-x5chain)) | `x5c`, `x5chain`: Automatic; `x5u`, `x5t#S256`, `x5t`, `x5chain` protected: Configuration |
| Validity status service | Annex V (i); QEAA-5.2.10.2-01, QEAA-6.2.10.2-01, EAA-5.2.10.1-06 and EAA-6.2.10.1-13 as adapted by CIR 2026/1731 | Claim `status` with `status_list` (`idx`, `uri`) | `status` with `status_list` in the Mobile Security Object | `statusManagement: true` ([Revocation](../issuance/revocation.md)); an issuance policy can require it. The `shortLived` component that would replace the status reference is not produced | Configuration; `shortLived`: Not supported |

A policy OID is not an element of Annex V or of the profile. EUDIPLO adds one as `credential_policy_oid` when the credential configuration references an [issuance policy](../issuance/issuance-policies.md#what-the-credential-and-the-session-carry); verifiers have to know that name. `schemaMeta` (TS11 schema metadata, including `rulebookURI`) is stored with the configuration and puts nothing into the credential.

The texts above set no format for a provider's records. EUDIPLO keeps these, which a provider can use as evidence:

- the [event register](event-register.md), with the policy version, configuration version and lifetime each credential was signed under, and every published status list token with its digest ([Publication history](../issuance/revocation.md#publication-history));
- `deferred.pending` and the other `deferred.*` webhook events, which give your backend the `transaction_id` of a deferred issuance ([Learn the transaction ID](../issuance/deferred-issuance.md#learn-the-transaction-id));
- the [tenant export](tenant-export.md), one archive of the tenant's data with a manifest of SHA-256 digests.

## Issuance and revocation duties

CIR 2025/1569 and the adaptations of CIR 2026/1731 also set duties for issuing and revoking:

| Requirement | How EUDIPLO meets it | Status |
| --- | --- | --- |
| Annex I: issue according to ETSI EN 319 401 | Organisational requirements for the provider | Outside EUDIPLO |
| Annex II (2)(c): process only the attributes needed | Only the claims of `fields[]` are issued | Configuration |
| Annex IV: verify attributes against authentic sources | [Claim sources and authentic sources](../issuance/authentic-sources.md): per-claim source rules, the ETSI TS 119 478 HTTP / OAuth interface (I2 Verify, I3 Retrieve) with the person's authorization in the issuance flow, a holder binding to the presented PID, and evidence of each call in the event register. Signatures on Annex IV results, mutual TLS and the ISO 15000 binding are not supported | Configuration; signed results, mTLS, ISO 15000: Not supported |
| Annex II (3)(a): authenticate to the wallet unit | Signed issuer metadata for wallets that send `Accept: application/jwt` (OpenID4VCI 1.0, sections 12.2.2 and 12.2.3), signed by default with the default access key chain; `signedMetadata` (`enabled`, `keyChainId`, `lifetimeSeconds`) selects another key chain and the `exp` of the JWT ([Signed metadata](../issuance/issuance-configuration.md#signed-metadata)). Also the [issuer registration certificate](../trust/registration-certificates.md#issuer-registration-certificate) | Automatic; key chain and lifetime: Configuration |
| Annex II (3)(b): verify that the wallet unit is not revoked or suspended | Wallet attestation and key attestation with `walletAttestationStatusCheckMode: strict`, which also rejects an attestation that names no status entry ([Wallet and key attestation](../trust/attestation.md#2-require-wallet-attestation)). Status is read from Token Status Lists and from identifier lists, the two mechanisms of EAA-6.2.10.1-02, which EAA-6.2.10.1-16 (both as adapted by CIR 2026/1731) requires providers to support for wallet and key attestations ([Identifier lists](../trust/attestation.md#identifier-lists)). Identifier list entries are checked at issuance, not followed afterwards by revocation chaining | Configuration |
| Article 4(2) and (3): only the provider revokes; revoke attestations valid for more than 24 hours on request or compromise | Revocation through the management API ([Revoke or suspend](../issuance/revocation.md#2-revoke-or-suspend)) | Configuration |
| Article 4(4): privacy-preserving revocation | Token Status Lists: the verifier fetches the whole list, not one entry | Automatic |
| Article 4(5): integrity and authenticity of status information | Status list tokens are signed, as JWT or as CWT with `x5chain` in the protected header and an `exp` claim | Automatic |
| EAA-4.2.11.1-06/06.1 and EAA-6.2.10.1-03, -04 (CIR 2026/1731): only "revoked", permanently. EAA-6.2.10.1-12.1 (mdoc): 1 bit per status list entry | Keep the default of 1 bit per status list entry (`STATUS_BITS`), which also gives SD-JWT VCs only "valid" and "invalid", and do not suspend QEAAs; EUDIPLO does not enforce this per credential configuration | Configuration |
| Article 4(1): measures for ensuring the availability of the validity status information | EUDIPLO serves the status lists, and can push every signed token to S3-compatible storage and serve new lists from there; a failed push is retried and recorded as `status_list.pushed` ([Publish status lists outside EUDIPLO](../issuance/revocation.md#publish-status-lists-outside-eudiplo)). After a database restore, status lists can be reconciled with the event register ([Reconcile status lists after a restore](../operate/database.md#reconcile-status-lists-after-a-restore)) | Configuration |

## Example configuration

A policy and two credential configurations for one QEAA type, in the [configuration folder format](config-bundle-format.md). They pass `eudiplo config validate tenant` and the backend's checks of the policy rules. The key chain `qeaa-seal` has to hold the qualified certificate and its key, with `credentialHeaders` set to `{ "x5u": true, "thumbprint": true }`, and `member_id` and the mdoc `document_number` come from your [attribute provider](../issuance/attribute-provider.md).

`issuance/policies/qeaa.json`:

```json
{
  "$schema": "https://eudiplo.dev/schemas/v2/IssuancePolicyConfigFile.schema.json",
  "spec": {
    "id": "qeaa",
    "oid": "1.3.6.1.4.1.99999.1.1",
    "description": "Qualified attestations of membership",
    "rules": {
      "statusManagementRequired": true,
      "keyAttestationRequired": true,
      "maxCredentialLifetimeSeconds": 31536000
    }
  }
}
```

`issuance/credentials/membership-qeaa.json` (SD-JWT VC):

```json
{
  "$schema": "https://eudiplo.dev/schemas/v10/CredentialConfigFile.schema.json",
  "spec": {
    "id": "membership-qeaa",
    "description": "Membership as a qualified attestation (SD-JWT VC)",
    "config": {
      "format": "dc+sd-jwt",
      "display": [{ "name": "Membership", "locale": "en" }],
      "keyAttestationsRequired": {
        "key_storage": ["iso_18045_high"],
        "user_authentication": ["iso_18045_high"]
      }
    },
    "vct": {
      "name": "Membership",
      "description": "Qualified attestation of membership"
    },
    "keyChainId": "qeaa-seal",
    "policyId": "qeaa",
    "keyBinding": true,
    "statusManagement": true,
    "lifeTime": 31536000,
    "schemaMeta": {
      "version": "1.0.0",
      "rulebookURI": "https://issuer.example.com/rulebooks/membership-1.0.0",
      "attestationLoS": "iso_18045_high",
      "bindingType": "key"
    },
    "fields": [
      {
        "path": ["category"],
        "type": "string",
        "mandatory": true,
        "disclosable": false,
        "defaultValue": "urn:etsi:esi:eaa:eu:qualified"
      },
      {
        "path": ["member_id"],
        "type": "string",
        "mandatory": true,
        "disclosable": true,
        "display": [{ "locale": "en", "name": "Member ID" }]
      }
    ]
  }
}
```

`issuance/credentials/membership-qeaa-mdoc.json` (mdoc):

```json
{
  "$schema": "https://eudiplo.dev/schemas/v10/CredentialConfigFile.schema.json",
  "spec": {
    "id": "membership-qeaa-mdoc",
    "description": "Membership as a qualified attestation (mdoc)",
    "config": {
      "format": "mso_mdoc",
      "docType": "com.example.membership.1",
      "display": [{ "name": "Membership", "locale": "en" }],
      "keyAttestationsRequired": {
        "key_storage": ["iso_18045_high"],
        "user_authentication": ["iso_18045_high"]
      }
    },
    "keyChainId": "qeaa-seal",
    "policyId": "qeaa",
    "statusManagement": true,
    "lifeTime": 31536000,
    "fields": [
      {
        "namespace": "org.etsi.01947201.010101",
        "path": ["category"],
        "type": "string",
        "mandatory": true,
        "defaultValue": "urn:etsi:esi:eaa:eu:qualified"
      },
      {
        "namespace": "org.iso.23220.1",
        "path": ["issuing_authority_unicode"],
        "type": "string",
        "mandatory": true,
        "defaultValue": "Example Trust Services S.p.A."
      },
      {
        "namespace": "org.iso.23220.1",
        "path": ["issuing_country"],
        "type": "string",
        "mandatory": true,
        "defaultValue": "IT"
      },
      {
        "namespace": "org.iso.23220.1",
        "path": ["document_number"],
        "type": "string",
        "mandatory": true
      },
      {
        "namespace": "com.example.membership.1",
        "path": ["member_id"],
        "type": "string",
        "mandatory": true
      }
    ]
  }
}
```

For a document type other than the mDL, EAA-6.1-03 also requires the data elements of clause 6.3 of ISO/IEC 23220-2 in the namespace `org.iso.23220.1`; add the ones that standard makes mandatory as fields. The SD-JWT VC example names no issuer claims, because its qualified certificate in `x5c` carries the issuer's name and country.
