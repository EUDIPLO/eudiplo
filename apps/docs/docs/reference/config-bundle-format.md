---
title: Config Bundle Format
---

# Config Bundle Format

The format of configuration documents, tenant config folders and export bundles,
as read by the startup import, the bundle API and the CLI. For the workflow
(validate, export, plan, import), see [Configuration as code](../operate/configuration-as-code.md).

## Document envelope

Every portable resource is one JSON document:

```json
{
    "$schema": "https://eudiplo.com/schemas/v8/PresentationConfigFile.schema.json",
    "metadata": { "generation": 3, "ownership": "file-managed" },
    "spec": { "id": "age-check" }
}
```

| Field                 | Required | Meaning                                                                                                   |
| --------------------- | -------- | --------------------------------------------------------------------------------------------------------- |
| `$schema`             | yes      | Resource type and format version. Only the canonical URLs below are accepted; they are resolved from schemas bundled with the backend and CLI, never fetched. |
| `metadata.generation` | no       | Integer ≥ 1. A bundle import whose generation is lower than the stored one is blocked (`STALE_GENERATION`); the startup import skips that resource instead. |
| `metadata.ownership`  | no       | `unmanaged` or `file-managed`. Reported on export, where a detached resource is reported as `unmanaged`; ignored on import, which always records `file-managed`. |
| `spec`                | yes      | The desired configuration, without runtime state. The ID is `spec.id`, for clients `spec.clientId`, which is unique across tenants: a client ID another tenant uses blocks the plan (`CLIENT_ID_TAKEN`). |

Tenant, KMS and issuance settings and the key chain defaults exist
once per tenant and have no ID.
Every file of a tenant config folder must be such a document; a document with
an unknown `$schema` or a newer version than the backend supports is rejected.
A *bare* file, which holds only the `spec` content, is refused with
`BARE_CONFIG_FILE` and fails the folder like any other file that does not
import ([tenant folder layout](#tenant-folder-layout)). The one exception is
`kms.json`: 10.x wrote the tenant's `kms.json` in that form, and the backend
reads both forms
([KMS Config](kms-config.md)), and is read as the version given below. Up to
10.x the importer wrapped bare files and, since they name no version, read
them as version 1, except key chain, key chain defaults, credential, KMS,
tenant and presentation files with fields of a later version (below).
`eudiplo config upgrade <config-folder>` wraps them the same way, so the
documents it writes mean what the files meant to 10.x. A bare file with a
field that only a later version has, which 10.x therefore refused, gets the
first version with that field: a presentation file with
`allowUntrustedIssuers` or `allowOverasking` becomes v6 and one with
`dropUnrequestedClaims` v8, and a trust list file with `website` or
`phone` in an entity's `info`, as `GET /api/trust-list/{id}/export` of 10.x
writes it, v2, whose upgrade then stops at the v2 → v3 step with the
required inputs of TrustList v3; one with `scheme` or `profile`, as the export
of 11.0 writes it, becomes v3; a webhook endpoint file with `events` becomes
v2 and one whose API key names a secret (`secretRef`) v3; an attribute
provider file whose API key names a secret becomes v2; an issuance configuration file
whose upstream client secret names a secret becomes v8; a credential
configuration file with `timeGranularity`, or with `revokeWithWalletUnit` but without
`config.keyAttestationsRequired`, becomes v13, and one with `authorizationServers` v15. The upgrade leaves a bare `kms.json` as it is.
`eudiplo config validate` refuses the other bare files with the backend's
message.
`GET /api/config-bundles/resources/:kind/:id/document` and the Web Client's
download buttons write documents ([single resources](#single-resources)).
Bundles and single documents sent to the API always need the envelope.

## Resource types and versions

The URL is `https://eudiplo.com/schemas/v<version>/<File>.schema.json`. It is an
identifier: every version has exactly one URL, and the same path on another host
is rejected.

EUDIPLO 12.0 moved the URLs from eudiplo.dev, the project's former domain, to
eudiplo.com. Each kind got a new version for this, whose content is the same as that
of the version before: the current one below, except for `PresentationConfig`,
where it was v7. All earlier versions keep `https://eudiplo.dev/schemas/…` and
are still read.

Older versions are migrated on import and by `eudiplo config upgrade`; a backend
rejects versions newer than its own.

| Kind                 | `<File>`                      | Current version | Singleton |
| -------------------- | ----------------------------- | --------------- | --------- |
| `Tenant`             | `TenantConfigFile`            | 7               | yes       |
| `Client`             | `ClientConfigFile`            | 6               |           |
| `KmsConfig`          | `KmsConfigFile`               | 4               | yes       |
| `KeyChain`           | `KeyChainConfigFile`          | 6               |           |
| `KeyChainDefaults`   | `KeyChainDefaultsConfigFile`  | 3               | yes       |
| `IssuanceConfig`     | `IssuanceConfigFile`          | 12              | yes       |
| `CredentialConfig`   | `CredentialConfigFile`        | 15              |           |
| `PresentationConfig` | `PresentationConfigFile`      | 8               |           |
| `AttributeProvider`  | `AttributeProviderConfigFile` | 3               |           |
| `WebhookEndpoint`    | `WebhookEndpointConfigFile`   | 4               |           |
| `TrustList`          | `TrustListConfigFile`         | 4               |           |
| `FederationTrustAnchor` | `FederationTrustAnchorConfigFile` | 2         |           |
| `IssuancePolicy`     | `IssuancePolicyConfigFile`    | 3               |           |
| `StatusList`         | `StatusListConfigFile`        | 2               |           |
| `Secret`             | `SecretConfigFile`            | 2               |           |

IssuanceConfig v2 and PresentationConfig v2 and v3 were introduced with EUDIPLO
9.0; 8.x cannot read them:

- **IssuanceConfig v2** adds the optional `offerLifetimeSeconds`. A v1 document
  is migrated unchanged.
- **PresentationConfig v2** replaces `registration_cert.body.provided_attestations`
  with the registrar's `provides_attestations` (a list of credential type
  identifiers). The migration removes `provided_attestations` with the warning
  `PROVIDED_ATTESTATIONS_REMOVED`; set `provides_attestations` yourself.
- **PresentationConfig v3** accepts integer and boolean DCQL claim `values`
  besides strings and requires them to be non-empty. A v2 document is migrated
  unchanged; an empty `values` array stops the migration with a validation
  error.

**IssuanceConfig v3** came after 9.0. It adds the optional `verifierKeyPem`
(PEM public key of the list signer) to `walletProviderTrustLists` entries. A v2
document is migrated unchanged; releases that only know v2, such as 9.0, cannot
read v3 files.

**TrustList v2** came with EUDIPLO 10.0. Entity info follows ETSI TS 119 602:
`country` and `lang` codes, an absolute `uri`, and the required e-mail address
(`contactUri`) and web site (`website`), with an optional `phone`
([Trust lists](../trust/trust-lists.md#publish-a-managed-trust-list)). v1 has no
`website`, so the v1 step only reports: it stops with the required input
`TRUST_LIST_WEBSITE_MISSING` at `/spec/entities/<index>/info/website` and names
the other values to change; rewrite the file as v3. `eudiplo config upgrade` wraps a bare trust
list file with `website` or `phone` in an entity's `info` as v2 (10.x read it
as v1 and refused it); its upgrade then stops at the v2 → v3 step. 9.x cannot
read v2 files.

**TrustList v3** comes with EUDIPLO 11.0. It replaces the entities'
`providerType` with one `profile` per list (`eaa-providers`, `pid-providers`,
`wallet-providers`) and adds the required `scheme`, the optional `identifiers`
of an `eaa-providers` list, `walletSolution` on the entities of a wallet
providers list and `info.tradeName`; PID and wallet providers lists also need
each entity's `memberState`, `country`, `phone`, `streetAddress` and `uri` ([Trust List Profiles](../trust/trust-list-profiles.md)). No v2
value supplies the scheme, so the v2 step only reports: it stops with
`TRUST_LIST_SCHEME_MISSING` at `/spec/scheme`, `TRUST_LIST_PROFILE_MIXED` at
`/spec/entities` for a list that mixed wallet and attestation providers, and
the missing fields of each wallet provider; rewrite the file as v3.
`eudiplo config upgrade` wraps a bare trust list file with `scheme` or
`profile`, as the export of 11.0 writes it, as v3. 10.x cannot read v3 files.

**PresentationConfig v4** came with EUDIPLO 10.0. It adds the optional
`allowedOrigins`, the web origins that may request the presentation over the
Digital Credentials API ([Allowed origins](../presentation/configure-verification.md#allowed-origins-digital-credentials-api)),
and `format`, `signingCertificates` and `schemeTerritories` in `etsi_tl` values
for ETSI TS 119 612 Trusted Lists ([Trusted Lists for QEAAs](../trust/trust-lists.md#trusted-lists-for-qeaas)).
A v3 document is migrated unchanged, and `eudiplo config upgrade` wraps a bare presentation file with
`allowedOrigins`, or with an `etsi_tl` value that has `format`, as v4 (as 10.x
read it).
9.x cannot read v4 files.

**PresentationConfig v5** came with EUDIPLO 10.0. `registration_cert` holds the
certificate (`jwt`) and the `purpose` and `privacy_policy` it is requested with
([Registration Certificates](../trust/registration-certificates.md)); `id`,
`body` and the flat `registrationCert*` form fields are removed. The v4 to v5
step moves `body.purpose` and `body.privacy_policy` up a level (from the form
fields when no `registration_cert` is set), drops `id` and the other `body`
fields with the warning `REGISTRATION_CERT_FIELD_REMOVED`, drops purposes
without language or text with `REGISTRATION_CERT_PURPOSE_INCOMPLETE`, and warns
with `REGISTRATION_CERT_NOT_REQUESTED` when the certificate was requested from
the registrar and no `jwt` is set. `eudiplo config upgrade` wraps a bare presentation file with
`registration_cert.purpose` or `.privacy_policy` as v5 (as 10.x read it). 9.x
cannot read v5 files.

**PresentationConfig v6** came with EUDIPLO 11.0. It adds the optional
`allowUntrustedIssuers` and `allowOverasking`, which replace the removed
`SKIP_TRUST_AUTHORITY` and `SKIP_OVERASKING_CHECK` environment variables
([DCQL](../presentation/dcql.md#accept-only-trusted-issuers),
[Overasking check](../trust/registration-certificates.md#overasking-check)).
A v5 file is a valid v6 file, except that a credential query without
`trusted_authorities` stops the v5 to v6 step with
`TRUSTED_AUTHORITY_REQUIRED`: add a trusted authority to the query, or change
`$schema` to v6 and set `allowUntrustedIssuers` to `true`. The step does not
set `allowOverasking`: a registration certificate that does not cover the
query is refused on import (`REGISTRATION_CERTIFICATE_REFUSED`) until the file
sets it. `eudiplo config upgrade` wraps a bare presentation file with
`allowUntrustedIssuers` or `allowOverasking` as v6 (10.x read it as v5 and
refused it). 10.x cannot read v6 files.

**PresentationConfig v8** came with EUDIPLO 12.1. It adds the optional
`dropUnrequestedClaims`
([DCQL](../presentation/dcql.md#drop-claims-that-were-not-requested)). A v7
file is a valid v8 file and is migrated unchanged; its results keep every
presented claim. `eudiplo config upgrade` wraps a bare presentation file with
the field as v8. 12.0 cannot read v8 files. EUDIPLO 12.1 also refuses a file of
any version whose `redirectUri` is not an absolute URI or uses a scheme such as
`javascript:` ([Fixes in 12.x](../upgrade/12.x-fixes.md#redirect-uris-of-presentations-are-checked-and-stay-encoded)).

**IssuanceConfig v4** came with EUDIPLO 10.0. It adds the optional
`walletAttestationStatusCheckMode` (`strict`, `best_effort` or `disabled`) to the
issuance configuration and its `built-in`, `chained` and `oid4vp` authorization
servers. A v3 document is migrated unchanged; 9.x cannot read v4 files.

**IssuanceConfig v5** came with EUDIPLO 10.0. It adds the optional `federation`
fields for the published entity configuration (`entityTypes`,
`authorityHints`, `entityKeyChainId`, `entityConfigurationLifetimeSeconds`,
`trustMarks`, `entityMetadata`, `includeTrustChain`) and requires a non-empty
`federation.entityId` to be an `https` or `http` URL with a host and without
query, fragment, credentials or whitespace, written as the URL it stands for.
When the document is applied, the server refuses `http` unless
`OUTBOUND_URL_ALLOW_HTTP=true` ([OpenID Federation](../trust/federation.md#configure-federation-for-issuance)).
A v4 document with a valid or empty `entityId` is migrated unchanged. Another
value stops the migration with the required input
`FEDERATION_ENTITY_ID_INVALID` at `/spec/federation/entityId`; the value is not
rewritten, and nothing is written until you set it.

**IssuanceConfig v6** came with EUDIPLO 10.0. It removes the top-level
`signingKeyId`, which only chose the key chain for the access tokens of the
built-in authorization server. Access tokens are now signed only by key chains
with usage type `authorizationServer`, which no earlier key chain has
([Authorization server key chain](../trust/keys-and-certificates.md#authorization-server-key-chain)).
The v5 to v6 step therefore drops a set value with the warning
`ISSUANCE_SIGNING_KEY_ID_REMOVED` instead of moving it; the built-in
authorization server then uses the tenant's authorization server key chain. To choose
one, set `token.signingKeyId` of its entry. A `token.signingKeyId` of an
authorization server stays and gets the warning `AUTHORIZATION_SERVER_KEY_CHAIN_REQUIRED`
at its path: from v6 on it must name a key chain with usage type `authorizationServer`,
else the plan reports `KEY_CHAIN_USAGE_MISMATCH`, as a warning when the stored
configuration already has the value. A document without either field is migrated unchanged;
9.x cannot read v6 files.

**IssuanceConfig v7** came with EUDIPLO 10.0. `registrationCertificate.mode`
and `.renewal` are removed: the issuer metadata carries the configured `jwt`
only ([Registration Certificates](../trust/registration-certificates.md#issuer-registration-certificate)).
The v6 to v7 step drops both. In `generate` mode, which was the default, a
`jwt` was not served; the step drops it too, with the warning
`ISSUER_REGISTRATION_CERTIFICATE_JWT_DROPPED`, so that it does not start to be
published. An enabled certificate in `generate` mode then without `jwt` gets the
warning `ISSUER_REGISTRATION_CERTIFICATE_NOT_GENERATED`. 9.x cannot read v7
files.

**IssuanceConfig v8** came with EUDIPLO 11.0. It adds the optional
`signedMetadata` (`enabled`, `keyChainId`, `lifetimeSeconds`): whether the
credential issuer metadata is signed, the access key chain that signs it
instead of the default access key chain, and the lifetime of the JWT
([Signed metadata](../issuance/issuance-configuration.md#signed-metadata)). A
v7 document is a valid v8 document and is migrated unchanged; its metadata
is still signed with the default access key chain. `signedMetadata.keyChainId` must name a key chain with
usage type `access` and a CA-issued certificate, else the plan reports
`KEY_CHAIN_USAGE_MISMATCH` (another usage type) or
`KEY_CHAIN_CERTIFICATE_REFUSED` (a self-signed or unreadable certificate), as
a warning when the stored configuration already has the value. For a key
chain of the same bundle the plan checks only the usage type; applying checks
the certificate. Exports write `signedMetadata: null` when it is not set, so
applying an export resets it to the defaults. In v8 the upstream client
secret of a chained authorization server can also name a
[secret of the tenant](../operate/secrets.md#use-a-secret-in-a-field)
(`"clientSecret": { "secretRef": "<id>" }`). 10.x cannot read v8 files.

**IssuanceConfig v9**, after EUDIPLO 11.0, adds the optional
`authenticSources`: ETSI TS 119 478 authentic sources for claim source rules
and the authentic source authorization step
([Claim sources and authentic sources](../issuance/authentic-sources.md#2-add-an-authentic-source)).
The `keyChainId` of a source must name a key chain with usage type `access`,
else the plan reports `KEY_CHAIN_USAGE_MISMATCH`, as a warning when the stored
configuration already has the value for that source.
The v8 to v9 step changes nothing, and `eudiplo config upgrade` wraps a bare
issuance configuration file with `authenticSources` as v9. 11.0 cannot read
v9 files.

**IssuanceConfig v10**, after EUDIPLO 11.0, adds the optional
`token.refreshTokenClaims` (`session`, `token`) on `built-in`, `chained` and
`oid4vp` authorization servers: with `token`, the refresh token carries the
claims ([Refresh tokens that carry the claims](../issuance/authorization-servers.md#refresh-tokens-that-carry-the-claims)).
`token` is refused together with `refreshTokenEnabled: false`. The v9 to v10
step changes nothing, and `eudiplo config upgrade` wraps a bare issuance
configuration file that sets the field as v10. Earlier releases cannot read
v10 files.

**IssuanceConfig v11**, after EUDIPLO 11.0, adds the optional
`walletInitiatedRedirectUris` on `chained` and `oid4vp` authorization servers:
redirect URIs of wallets that may start without a credential offer. A v10 document is a
valid v11 document, so the v10 to v11 step changes nothing. Earlier releases
cannot read v11 files.

**CredentialConfig v2** came with EUDIPLO 10.0. It accepts `x509` as
`frameworkType` of `schemaMeta.trustedAuthorities` entries, with the root
certificate in `value`. A v1 document is migrated unchanged; 9.x cannot read v2
files.

**CredentialConfig v3** came with EUDIPLO 10.0 as well. Claim field
`constraints`, also those of `children`, accept only JSON Schema validation and
annotation keywords ([Constraints](../issuance/claims.md#constraints)). The v2
to v3 step removes every other key, also inside subschemas, and subschema
keywords whose value is not an object or boolean, each with the warning
`CLAIM_CONSTRAINT_KEYWORD_REMOVED` at its path, for example
`/spec/fields/0/constraints/widget`. v3 also matches claim patterns with RE2
([Constraints](../issuance/claims.md#constraints)): a `pattern` or
`patternProperties` key RE2 cannot run stops the migration with the required
input `CLAIM_PATTERN_UNSUPPORTED` at its path, for example
`/spec/fields/0/constraints/pattern`; the pattern is not rewritten, and nothing
is written until you change it.

**CredentialConfig v4** came with EUDIPLO 10.0 as well. `config.display[]`
colors must be CSS Color Level 3 numerical values (`#rgb`, `#rrggbb`, lowercase
`rgb()`, `rgba()`, `hsl()` or `hsla()` with comma-separated values, or
`transparent`), and each locale may appear once, compared case-insensitively.
The v3 to v4 step trims colors and lowercases their function names, removes an
empty color, and removes any other color with the warning
`DISPLAY_COLOR_REMOVED` at its path, for example
`/spec/config/display/0/text_color`, so wallets use their own. A second entry for
one locale stops the migration with the required input
`DISPLAY_LOCALE_DUPLICATE` at `/spec/config/display/<index>/locale`, and nothing
is written until you remove or change it. 9.x cannot read v4 files.

**CredentialConfig v5** came with EUDIPLO 10.1. It adds the optional `format`
(`date`, `date-time`) on `string` claim fields, which mDOC issuance encodes as
`full-date` (CBOR tag 1004) or `tdate` (CBOR tag 0); see
[Dates](../issuance/claims.md#dates). The v4 to v5 step changes nothing, and
`eudiplo config upgrade` wraps a bare credential configuration file with `format` on a field, nested
ones included, as v5 (as 10.x read it). 10.0 cannot read v5 files.

**CredentialConfig v6** comes with EUDIPLO 11.0. It adds the optional `policyId`,
the [issuance policy](../issuance/issuance-policies.md) the configuration must
meet. The v5 to v6 step changes nothing, and `eudiplo config upgrade` wraps a
bare credential configuration file with `policyId` as v6. 10.x cannot read v6
files.

**CredentialConfig v7**, also with EUDIPLO 11.0, adds the optional
`subjectBinding`, a
[check that the claims belong to the presented person](../issuance/attribute-provider.md#check-that-the-claims-belong-to-the-presented-person).
The v6 to v7 step changes nothing, and `eudiplo config upgrade` wraps a bare
credential configuration file with `subjectBinding` as v7. 10.x cannot read v7 files.

**CredentialConfig v8**, also with EUDIPLO 11.0, adds the optional `approval`:
every credential waits until a person with `issuance:approve` approves it
([Approve before issuance](../issuance/deferred-issuance.md#approve-before-issuance)).
The v7 to v8 step changes nothing, and `eudiplo config upgrade` wraps a bare
credential configuration file with `approval` as v8. 10.x cannot read v8 files.

**Secret v1**, a new kind in `secrets/`, comes with 11.0: a
[secret of the tenant](../operate/secrets.md#secrets-in-files-and-bundles),
without the value of a stored one. 10.x cannot read it.

**IssuancePolicy v1**, a new kind in `issuance/policies/`, also comes
with 11.0, and **IssuancePolicy v2**, in which a credential configuration with
`approval` can name a policy with `issuanceMode: deferred-with-approval`.

**CredentialConfig v9**, also with EUDIPLO 11.0, adds the claim field format `byte`: a base64 or base64url value that mDOC issuance encodes as a byte string. In an mDOC configuration, the image data elements (`portrait` and `signature_usual_mark` of the mDL, `portrait` of `org.iso.23220.1` and the PID) require it. The v8 to v9 step sets `format: "byte"` on such a `string` field without a format, nested fields of objects included, with the warning `MDOC_IMAGE_FORMAT_BYTE`, and stops on one typed otherwise (`MDOC_IMAGE_FORMAT_BYTE`, required input). A bare file with a `byte` field is wrapped as v9. 10.x cannot read v9 files. See [Images](../issuance/claims.md#images).

**CredentialConfig v10**, also with EUDIPLO 11.0, adds the optional `disabled`:
new offers of the configuration are refused and it is left out of the issuer
metadata ([Disable a configuration](../issuance/credential-configuration.md#disable-a-configuration)).
The v9 to v10 step changes nothing, and `eudiplo config upgrade` wraps a bare
credential configuration file with `disabled` as v10. 10.x cannot read v10 files.
The configuration's version is instance state and not part of the document.

**CredentialConfig v11**, after EUDIPLO 11.0, adds the optional `claimSources`
(per-claim source rules) and the interactive authorization action
`authentic_source_authorization`
([Claim sources and authentic sources](../issuance/authentic-sources.md)).
The v10 to v11 step changes nothing, and `eudiplo config upgrade` wraps a bare
credential configuration file with `claimSources` or that action as v11.
11.0 cannot read v11 files.

**CredentialConfig v12**, after EUDIPLO 11.0, lets hosted type metadata (a `vct`
object) carry the SD-JWT VC `display` and `claims` and the EUDI Wallet TS12
`category` and `transaction_data_types`
([Issue an SCA attestation](../presentation/transaction-data.md#issue-an-sca-attestation)).
The v11 to v12 step changes nothing, and `eudiplo config upgrade` wraps a bare
credential configuration file whose `vct` object has one of these members as
v12. Earlier versions cannot read v12 files.

**CredentialConfig v15** came with EUDIPLO 12.1. It adds the optional
`authorizationServers`, the authorization servers that may authorize the credential
([Limit the authorization servers](../issuance/credential-configuration.md#limit-the-authorization-servers)).
A v14 file is a valid v15 file.

**CredentialConfig v13**, with EUDIPLO 12.0, allows `revokeWithWalletUnit`
without `config.keyAttestationsRequired`: a wallet attestation required by the
built-in authorization server can name the wallet unit instead
([Revoke credentials with their wallet unit](../trust/attestation.md#revoke-credentials-with-their-wallet-unit)).
The plan warns with `WALLET_UNIT_NOT_FOLLOWED` when neither is required once the
import is applied, if the import changes the credential configuration or the
issuance configuration. It also adds the optional `timeGranularity`, the seconds
the issuance and expiry times are rounded to
([Set the lifetime and signing key](../issuance/credential-configuration.md#5-set-the-lifetime-and-signing-key)).
The v12 to v13 step changes nothing, and `eudiplo config upgrade` wraps a bare
credential configuration file with `timeGranularity`, or with the flag and
without the key attestation, as v13. Earlier versions cannot read v13 files.

**KeyChain v2** came with EUDIPLO 10.0. It adds the optional `type`
(`standalone` or `internalChain`), which exports write. For a `private-jwk` key
source without `activeJwk` it says whether `jwk` is the signing key or a CA key
under which the import creates a new signing key, as `type` does for
[`POST /api/key-chain/import`](../trust/keys-and-certificates.md#import-a-key-and-certificate).
For `regenerate` it is the type of the new key chain, like
`keySource.keyChainType`; without either, a document with `activeCertificate`
becomes an internal chain. For the other key sources, and for a `regenerate`
key source with both, it must match the key chain they describe, or the plan
reports `KEY_CHAIN_TYPE_MISMATCH`. A v1 document is migrated unchanged;
9.x cannot read v2 files. `eudiplo config upgrade` wraps a bare key chain file with `type`, as
`GET /api/key-chain/{id}/export` writes it, as v2 (as 10.x read it).

**KeyChain v4** came with EUDIPLO 10.0. It adds the usage type `authorizationServer`
for the key chains that sign access tokens
([Authorization server key chain](../trust/keys-and-certificates.md#authorization-server-key-chain)).
A v3 document is migrated unchanged; `eudiplo config upgrade` wraps a bare key chain file with usage
type `authorizationServer` as v4 (as 10.x read it).

**KeyChain v5** comes with EUDIPLO 11.0. It adds the optional
`credentialHeaders` (`x5u`, `thumbprint`, `protectedX5chain`) of attestation key chains
([Certificate headers in credentials](../trust/credential-certificate-headers.md)).
A v4 document is migrated unchanged; `eudiplo config upgrade` wraps a bare key
chain file with `credentialHeaders` as v5.

**KeyChainDefaults v1** came with EUDIPLO 10.0. The singleton
`KeyChainDefaults/defaults` (`key-chain-defaults.json`) holds the tenant's key
chain per usage type, used where no configuration names one. v1 has one entry,
`access`: the
[default access key chain](../trust/keys-and-certificates.md#default-access-key-chain).
The document replaces all entries, so leaving `access` out of a document that is
applied removes it, and the tenant picks its access key chain by rule again. The
plan reports `MISSING_RESOURCE_REFERENCE` when an entry names a key chain that is
neither stored nor in the bundle, and `KEY_CHAIN_USAGE_MISMATCH` when the key
chain's usage type is not the entry's. An export writes the document only while
an entry is set.

**KeyChainDefaults v2** came with EUDIPLO 10.0 as well. It adds the optional
entry `authorizationServer`: the key chain with usage type `authorizationServer` that signs the
access tokens of authorization servers without `token.signingKeyId`
([Authorization server key chain](../trust/keys-and-certificates.md#authorization-server-key-chain)).
A v1 document is migrated unchanged; `eudiplo config upgrade` wraps a bare
`key-chain-defaults.json` with `authorizationServer` as v2 (as 10.x read it).

**Tenant v6** comes with EUDIPLO 11.0. It adds the optional
`statusListPublication`, the target status list tokens are pushed to
([Publish status lists outside EUDIPLO](../issuance/revocation.md#publish-status-lists-outside-eudiplo)),
whose `secretAccessKey` can name a
[secret of the tenant](../operate/secrets.md#use-a-secret-in-a-field)
(`{ "secretRef": "<id>" }`).
A v5 document is migrated unchanged; `eudiplo config upgrade` wraps a bare
`info.json` with the field as v6; 10.x cannot read v6 files.

**Tenant v5** comes with EUDIPLO 11.0. It adds the optional `sessionConfig`
fields `evidenceRetentionSeconds`, `logRetentionSeconds` and
`keepIssuanceRecords` ([Data Retention](../operate/data-retention.md)). A v4
document is migrated unchanged; 10.x cannot read v5 files.

**Tenant v4** came with EUDIPLO 10.0 as well. Tenant v2 and v3, which only
development builds of 10.0 wrote, kept the default key chains in `info.json`
(`defaultAccessKeyChainId`, then `defaultKeyChains`); v4 moves them to
`KeyChainDefaults`. The upgrade to v4 drops the field with the warning
`DEFAULT_KEY_CHAINS_MOVED` and does not apply it; move the value to
`key-chain-defaults.json`. A v1 document is migrated unchanged.
`eudiplo config upgrade` wraps a bare `info.json` with `defaultKeyChains` as v3 and one with
`defaultAccessKeyChainId` as v2 (as 10.x read them). 9.x cannot read v2 to v4 files.

**Client v2** came with EUDIPLO 10.0 as well. It accepts the roles
`audit:read`, `sessions:read`, `credentials:status` and `keys:manage`. A v1
document is migrated unchanged; 9.x cannot read v2 files.

**WebhookEndpoint v2** comes with EUDIPLO 11.0. It adds the optional `events`,
the [events](webhook-events.md#choose-the-events) the endpoint receives. A v1
document is migrated unchanged and keeps the default events. 10.x cannot read
v2 files.

**WebhookEndpoint v3** comes with EUDIPLO 11.0 as well. `events` may also list
the [deferred transaction events](webhook-events.md#deferred-transaction-webhook)
(`deferred.*`), and the API key can name a
[secret of the tenant](../operate/secrets.md#use-a-secret-in-a-field)
(`"value": { "secretRef": "<id>" }`). A v2 document is migrated unchanged.
10.x cannot read v3 files.

**AttributeProvider v2**, also with EUDIPLO 11.0, lets the API key name a
secret of the tenant in the same way. A v1 document is migrated unchanged.
10.x cannot read v2 files.

**Client v3** comes with EUDIPLO 11.0. It accepts the roles `issuance:read`,
`presentation:read` and `keys:export`. Migrating a v2 document adds
`audit:read` to a client with `clients:manage` and `keys:manage` to one with
`issuance:manage` or `presentation:manage`, unless it has `tenant:admin` or
`tenants:manage`, so it keeps the access those roles had in 10.x; the
migration reports each addition as a warning
([role model](../upgrade/10.x-to-11.0.md#operators-role-model)). In v3 an
empty `allowedIssuanceConfigs` or `allowedPresentationConfigs` allows no
configuration; migrating a v2 document removes an empty one, which allowed
every configuration in 10.x, with the warning
`CLIENT_EMPTY_ALLOW_LIST_REMOVED`
([empty allow-lists](../upgrade/10.x-to-11.0.md#integrators-and-operators-empty-client-allow-lists-allow-no-configuration)).
10.x cannot read v3 files.

**Client v4**, also with EUDIPLO 11.0, accepts the roles `issuance:approve` and `secrets:manage`
([Approve before issuance](../issuance/deferred-issuance.md#approve-before-issuance),
[Secrets of a tenant](../operate/secrets.md)), and a `secret` that names a
[secret of the tenant](../operate/secrets.md#use-a-secret-in-a-field)
(`{ "secretRef": "<id>" }`; only with the built-in authorization server).
The v3 to v4 step changes nothing; `eudiplo config upgrade` wraps a bare
client file whose `secret` names a secret as v4. 10.x cannot read v4 files.

**Client v5**, after EUDIPLO 11.0, accepts the role `kms:manage`: the
tenant's own KMS provider settings, which `keys:export` includes
([how roles include each other](roles.md#how-roles-include-each-other)).
The v4 to v5 step changes nothing. Releases before it cannot read v5 files.

**KmsConfig v2** came with EUDIPLO 10.0 as well. It adds the optional
`algorithms` and `defaultAlgorithm` of a provider, which limit the
[signing algorithms](../operate/kms.md#signing-algorithms) of new and imported
key chains, including `KeyChain` documents of a bundle. A bare `kms.json` with
`algorithms` or `defaultAlgorithm` on a provider is read as v2. A
v1 document is migrated unchanged; 9.x cannot read v2 files.

**KmsConfig v3** comes with EUDIPLO 11.0. It adds the optional `tenants` of a
provider, which only the global `kms.json` may set: the tenants that may use
the provider ([assign providers to tenants](../operate/kms.md#assign-providers-to-tenants)).
A `KmsConfig` document of a tenant folder or bundle that sets it is refused
(`KMS_SETTING_REFUSED` in a plan). v3 also lets a credential of a tenant's
provider name a secret of the tenant (`{ "secretRef": "<id>" }`,
[credentials that name a secret](../operate/kms.md#credentials-that-name-a-secret));
a plan blocks one whose secret is missing, also from the bundle, or not meant
for the credential or its address (`NAMED_SECRET_REFUSED`). A bare `kms.json`
with `tenants` or a `secretRef` on a provider is read as v3. A v2 document is
migrated unchanged; 10.x cannot read v3 files.

**RegistrarConfig** was removed in EUDIPLO 10.0 together with the sandbox
registrar integration. A `registrar.json` in a tenant folder and a
`RegistrarConfig` document in a bundle are skipped with the warning
`REGISTRAR_CONFIG_REMOVED`; the rest of the import goes on.
`eudiplo config upgrade` leaves `registrar.json` out of the upgraded folder
with a warning; run on a single `RegistrarConfig` document, it fails with the
same message, as there is no current version to upgrade it to.

## Tenant folder layout

Startup import reads `CONFIG_FOLDER` (`/app/config/config` in the image). Every
directory in it, including symlinked ones, is a tenant folder, except one whose
name contains `\` or is `kms.json`, which is skipped with a warning, or is
`secret-policy.json`, which stops the startup; a tenant
that does not exist yet is created only if its folder contains `info.json`.
Each file is a [document](#document-envelope); only `kms.json` may hold the
bare `spec`. `secret-policy.json` is no tenant configuration but the
[secret policy](../operate/secret-references.md#the-policy-file) of the instance.

```text
<CONFIG_FOLDER>/
├── kms.json                    global KMS providers
├── secret-policy.json          secret policy of the instance, optional
└── <tenant-id>/
    ├── info.json               Tenant (name, description, session and status-list defaults, status list publication target)
    ├── kms.json                tenant KMS providers, used with the global file's (stored in the database by the import)
    ├── key-chain-defaults.json KeyChainDefaults (default key chains: access, authorizationServer)
    ├── clients/<id>.json
    ├── key-chains/<id>.json
    ├── secrets/<id>.json       Secret
    ├── attribute-providers/<id>.json
    ├── webhook-endpoints/<id>.json
    ├── trust-lists/<id>.json
    ├── federation-trust-anchors/<id>.json
    ├── issuance/
    │   ├── issuance.json       IssuanceConfig
    │   ├── policies/<id>.json  IssuancePolicy
    │   ├── credentials/<id>.json
    │   └── status-lists/<id>.json
    ├── presentation/<id>.json
    └── images/<file>           logos and credential images, referenced by file name
```

File names are not significant; the ID comes from the document. In `images/`,
the files `.gitkeep`, `.DS_Store`, `Thumbs.db` and `desktop.ini` are not
imported; every other file is an image.

## Bundle layout

An export is a ZIP archive or the same content as one JSON object
(`{ "manifest": …, "documents": [ … ], "assets": [ … ] }`, assets base64-encoded).
The ZIP uses the folder layout above for one tenant, with two differences:
the files sit at the root of the archive, and the issuance settings are stored as
`issuance/config.json`.

`manifest.json` contains:

| Field           | Content                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------- |
| `format`        | `eudiplo.config-bundle`                                                                  |
| `formatVersion` | `2` for new bundles; version 1 bundles are still read                                    |
| `sourceVersion`, `exportedAt`, `tenant` | Origin of the export                                             |
| `resources[]`   | `kind`, `id`, `$schema`, `path`, `sha256`, `ownership`, `generation` per document        |
| `assets[]`      | `path`, `contentType`, `sha256` per binary file                                          |
| `requirements[]`| Values the target must supply: `code`, `resource`, `path`, `message`, and for a secret `placeholder` (the environment variable) and `reference` (the secret reference the document holds) |
| `warnings[]`    | Warnings of the export: migration warnings, and `CLIENT_MANAGED_BY_IDENTITY_PROVIDER` for each client record left out ([see below](#clients-with-another-identity-provider)) |

**Integrity and limits.** Backend and CLI verify that resource identities, paths
and SHA-256 checksums match the manifest. Duplicate resources, unsafe paths and
ZIP entries not listed in the manifest are rejected. A ZIP may have at most
50 MiB compressed, 100 MiB expanded and 10,000 entries.

## Secret and key policy

Bundle exports (`GET /api/config-bundles/export`) never contain secret values
or database-held private keys. The document of a single key chain is the one
exception, when the operator sets `KEY_CHAIN_PRIVATE_KEY_EXPORT=true`
([single resources](#single-resources)).

| Value                                                                 | In the export                                                | Requirement code         | On import                                                             |
| --------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------ | --------------------------------------------------------------------- |
| Retrievable secrets (KMS, webhook and attribute-provider credentials, upstream client secrets of chained authorization servers, the secret access key of a tenant's status list publication target) | A stored [secret reference](../operate/secret-references.md) as written, with no requirement, and so the `secretRef` of a webhook endpoint, attribute provider, upstream client secret, KMS credential or status list publication key that names a [secret of the tenant](../operate/secrets.md#use-a-secret-in-a-field), and the `source` of a secret that is read from a variable or Vault; the value of a stored secret is exported like every other stored value, as a reference at `source.value`; a stored value as the reference `${env:EUDIPLO_<TENANT>__<KIND>_<ID>_<PATH>}`, in an outbound field through a new `Secret` document whose stored value is that reference ([exported secrets](#exported-secrets)) | `SECRET_REQUIRED` for a stored value | Set the variable in the backend's environment, or replace the reference with the value; the variable is one of the tenant's own and needs no grant. The resource stores the reference and reads it when it is used ([exported secrets](#exported-secrets)); a stored secret of the tenant reads it once, when its document is applied, and stores the value ([secrets in files and bundles](../operate/secrets.md#secrets-in-files-and-bundles)) |
| Client secrets (stored as bcrypt hash)                                | The reference `${env:EUDIPLO_<TENANT>__CLIENT_<ID>_SECRET}`; for a client whose secret names a [secret of the tenant](../operate/secrets.md#use-a-secret-in-a-field), the `secretRef` as written, with no requirement  | `CLIENT_SECRET_REQUIRED` | Set the variable, supply a secret, or `"secret": "!generate"` to get a new one once in `generatedSecrets`. A reference is read when the document is applied; the client stores only the hash. A `secretRef` is stored and read at each login |
| Private keys of `db` key chains                                       | `keySource: { "type": "required", "publicJwk": … }`          | `PRIVATE_KEY_REQUIRED`   | Supply `private-jwk`, or `{ "type": "regenerate" }` for new key material. Its `d` can be a [secret reference](../operate/secret-references.md#where-references-are-read) to one of the [tenant's keys](../operate/secret-references.md#a-tenants-keys) (`${EUDIPLO_ACME__KEY_ROOT}`, `${vault:kv/eudiplo/acme/keys/signing#d}`), read once when the document is applied; the key is stored as if the document had held it |
| Keys in an external KMS                                               | `keySource: { "type": "external-reference", provider, externalKeyId, publicJwk }` | -  | The target provider must reach the same key; checked by signing a challenge, in the plan (not for a key chain the plan leaves `unchanged`) and again on import; only on import (plan warning `KMS_PREFLIGHT_DEFERRED`) when the bundle contains a `KmsConfig` and that makes the provider the tenant's own or the key cannot sign with the KMS configuration in place; without a `KmsConfig` in the bundle, a key that cannot sign blocks the plan (`KMS_REFERENCE_UNAVAILABLE`). On a provider the tenant shares with other tenants, a bundle sent to the API can only name a key the tenant's key chains already hold ([shared providers](../operate/kms.md#keys-of-a-provider-that-tenants-share)) |
| Sessions, status values, caches, the sides recorded on webhook endpoints (`sides`) | not exported                                                 | -                        | -                                                                     |
| Retired keys of a key chain: public keys and certificates of the signing keys a rotation replaced ([Certificate validity covers the credentials](../trust/keys-and-certificates.md#certificate-validity-covers-the-credentials)) | not exported, in bundles, single key chain documents and `GET /api/key-chain/{id}/export` | - | An instance that gets the key chain from an export publishes only its active key, so what earlier keys signed no longer verifies against its OpenID Federation entity configuration or, for a standalone key chain, its trust lists |

### Exported secrets

An export names each secret it leaves out as a secret reference to an
environment variable of the [tenant's own](../operate/secret-references.md#a-tenants-variables),
`${env:EUDIPLO_<TENANT>__<KIND>_<ID>_<PATH>}`, for example
`${env:EUDIPLO_ACME__WEBHOOKENDPOINT_CRM_AUTH_CONFIG_VALUE}`. `<TENANT>` is
the tenant ID in upper case with `_` for every run of characters that are no
letter or digit, and two underscores end it. The tenant names these variables
without a grant or a secret policy, and no other tenant can name them.

An [outbound field](../operate/secret-references.md#outbound-fields) (the
API key of a webhook endpoint or attribute provider, an upstream client
secret, the status list publication key) cannot name such a variable itself.
For one that holds a value, the export writes a stored
[secret of the tenant](../operate/secrets.md) instead and names it in the
field:

```json
"auth": { "type": "apiKey", "config": { "headerName": "x-api-key", "value": { "secretRef": "webhookendpoint-crm-auth-config-value" } } }
```

```json
{
  "kind": "Secret",
  "spec": {
    "id": "webhookendpoint-crm-auth-config-value",
    "description": "auth.config.value of WebhookEndpoint 'crm'",
    "uses": ["WebhookEndpoint:auth.config.value"],
    "destinations": ["https://crm.example"],
    "source": { "type": "stored", "value": "${env:EUDIPLO_ACME__WEBHOOKENDPOINT_CRM_AUTH_CONFIG_VALUE}" }
  }
}
```

The variable is the one earlier exports wrote into the field, and the
requirement (`SECRET_REQUIRED`) names the secret at `/spec/source/value`. The
secret's ID is `<kind>-<id>-<path>` in lower case, at most 63 characters, with
`-2`, `-3`, … added when the tenant already has that ID. The secret may be
used only in that field and sent only to the origin of the resource's `url`
(the issuer of an upstream client secret, the `endpoint` of the publication
target); without one it allows any destination. For an upstream client secret
whose token endpoint lies on another origin than the issuer, add that origin
to the secret's `destinations`. A single document downloaded from
`GET /api/config-bundles/resources/{kind}/{id}/document` names such a
secret but does not contain it: import it together with the secret's
document from a bundle export, or create the secret first. Its ID is the
bundle export's unless two fields map to the same one.

Tenant IDs that differ only in `-` and `_`, such as `acme-shop` and
`acme_shop`, map to the same prefix: EUDIPLO refuses to create the second with
`409`, and when both exist already, neither has variables of its own, so
their exports name variables neither can read. Delete one of them, or replace
the references with the values. Each requirement of a secret names the
variable (`placeholder`) and the reference (`reference`); a private key is
asked for with `keySource: { "type": "required" }` and has neither. Such a reference
works in a tenant folder, in a bundle sent to the API and with
`eudiplo config import`, which leaves it to the backend: `--allow-env` fills
`${VAR}` placeholders only. A plan blocks a client secret or a key chain's
private key `d` whose reference
is refused or whose variable has no value (`SECRET_REFERENCE_REFUSED`), and
a webhook endpoint, attribute provider, issuance configuration, KMS
configuration, client or tenant document (the status list publication key)
that names a [secret of the tenant](../operate/secrets.md#use-a-secret-in-a-field) the
tenant does not have, or one not meant for the field or its address
(`NAMED_SECRET_REFUSED`); a secret the same bundle defines counts. With
Keycloak, a client document that names a secret is blocked with the same
code. It also
blocks a `Secret` document that would be refused
([secrets in files and bundles](../operate/secrets.md#secrets-in-files-and-bundles)),
a document whose secret field names the source of a secret the tenant has
after the import directly as a secret reference
(`SECRET_REFERENCE_REFUSED`, naming the secret; a secret the same bundle
creates or changes counts), and a `Secret` document whose new source a
stored field of the tenant names directly, unless the import also writes
the resource that holds that field (`SECRET_SOURCE_NAMED`).
It blocks a refused reference in an
[outbound field](../operate/secret-references.md#outbound-fields) (a
webhook endpoint's or attribute provider's API key, an upstream client
secret, the status list publication key), such as one of the tenant's own,
without reading it (`SECRET_REFERENCE_REFUSED`).
References in the other fields are checked when the resource is stored. Another tenant cannot
use a reference of this tenant: it is refused, and the import fails with the
reference and the reason, never the value.

A secret that is not set, such as the API key of a webhook endpoint without authentication, is left out of the export and adds no requirement. Exception: with Keycloak (`OIDC` set and `OIDC_PROVIDER` unset or `keycloak`), Keycloak holds the client secrets, so every client gets the reference and `CLIENT_SECRET_REQUIRED`; the value of the reference is set as the client's secret in Keycloak when the document is applied.

`regenerate` keeps the key chain ID but creates a new cryptographic identity:
certificates and anything bound to the old key must be renewed. In `upsert` and
`replace` mode it does so again whenever the document changed
([which documents count as unchanged](#import-modes-and-plan-actions)).

A `private-jwk` key source takes one of two forms:

- With only `jwk`, the document is imported like
  [`POST /api/key-chain/import`](../trust/keys-and-certificates.md#import-a-key-and-certificate)
  and accepts only that request's fields; the plan blocks the resource when
  `d` is missing or does not belong to `x` and `y`. To restore an exported internal
  chain, put its root CA key from `GET /api/key-chain/{id}/export`, which
  needs `KEY_CHAIN_PRIVATE_KEY_EXPORT=true` on the exporting instance
  ([export a key chain](../trust/keys-and-certificates.md#export-a-key-chain)), into `jwk`,
  remove `activeCertificate` and keep `"type": "internalChain"`: EUDIPLO keeps
  the root CA certificate and creates a new signing key under it. Without
  `type` and rotation, the root CA key itself becomes the signing key.
- With `activeJwk` as well, it stores an internal chain as given, in the
  database: `jwk` is the root CA key and `crt` holds exactly its certificate,
  `activeJwk` is the signing key and `activeCertificate` its certificate,
  which may be followed by the root certificate. Both certificates must be
  PEM and match their keys, the root certificate must be a CA certificate,
  and `kmsProvider` must be `db` or left out; the plan blocks the resource
  otherwise. Bundle exports and `GET /api/key-chain/{id}/export` never contain
  the signing key of an internal chain
  ([key chain export](../trust/keys-and-certificates.md#export-a-key-chain));
  `GET /api/config-bundles/resources/KeyChain/{id}/document` writes this form
  when the operator sets `KEY_CHAIN_PRIVATE_KEY_EXPORT=true`
  ([single resources](#single-resources)).

**Placeholders.** Any string value can be `${VAR}` or `${VAR:default}`
(uppercase letters, digits, `_`; an empty variable counts as unset). Values are
substituted once and not interpreted again. `$${` is the escaped form of the
text `${` ([placeholders and the API](#placeholders-and-the-api)). A whole
`${VAR}` in a secret field is no placeholder but the secret reference
`${env:VAR}`, read when the value is used
([reference syntax](../operate/secret-references.md#reference-syntax)); the
rest of this section is about the other values. In tenant folders, a
placeholder without a default whose variable is unset is an error: the import
of the tenant fails, and other tenants continue. Give the placeholder a
default (`${VAR:default}`) where the variable may be unset.

### Variables a file can use

Who wrote a file decides which environment variables of the backend its
placeholders can name. The global `kms.json` is the operator's and can name
the operator's own variables. A file of a tenant folder, the tenant's
`kms.json` included, can name only `PUBLIC_URL` and the
[tenant's own variables](../operate/secret-references.md#a-tenants-variables),
those that start with `EUDIPLO_<TENANT>__`, such as `EUDIPLO_ACME__SHOP_URL`
for the tenant `acme`
([placeholders in tenant folders](../operate/secret-references.md#placeholders-in-tenant-folders)).
The variables that configure EUDIPLO itself
([environment variables](environment-variables.md)) are not available to
tenant files at all, so that a file cannot hand a secret such as
`MASTER_SECRET` to a URL it names.

| Variable                                   | Files of a tenant folder, `kms.json` included | Global `kms.json` |
| ------------------------------------------ | --------------------------------------------- | ----------------- |
| `PUBLIC_URL`                               | resolved                                      | resolved          |
| The tenant's own variables, such as `EUDIPLO_ACME__SHOP_URL` in a file of `acme` | resolved          | resolved          |
| The tenant's keys, `EUDIPLO_<TENANT>__KEY_…`, such as `EUDIPLO_ACME__KEY_ROOT` in a file of `acme` | refused in every file; only a key chain's `d` names them, as a reference | resolved |
| `VAULT_ADDR`, `VAULT_TOKEN`, `AWS_REGION`  | refused                                       | resolved          |
| Every other variable of EUDIPLO            | refused                                       | refused           |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_CONTAINER_AUTHORIZATION_TOKEN`, `AZURE_CLIENT_SECRET`, `AZURE_CLIENT_CERTIFICATE_PASSWORD`, `AZURE_PASSWORD` | refused | resolved |
| Other variables, such as `SHOP_BACKEND_SECRET` or another tenant's `EUDIPLO_BETA__SHOP_URL` | refused | resolved |

The tenant's keys are refused as placeholders in every field and every
file, since a placeholder would copy the key into the value; a whole
`${EUDIPLO_ACME__KEY_ROOT}` in a key chain's `keySource.jwk.d` or
`keySource.activeJwk.d` is a secret reference and the only way to name them
([a tenant's keys](../operate/secret-references.md#a-tenants-keys)). The
credentials of the global `kms.json` are references, which may name no
variable of a tenant, `EUDIPLO_<TENANT>__…`
([Vault](../operate/secret-references.md#vault)).

A file that names a refused variable is rejected, also for
`${VAR:default}`: the import of its
tenant fails, also when the file is the tenant's `kms.json`, whose providers
are then not stored
([KMS placeholders](../operate/kms.md#placeholders-in-a-tenant-kmsjson)).
This holds for placeholders outside a secret field: a whole `${VAR}` in a
secret field, a credential of a `kms.json` included, is a secret reference,
refused when it is used
([KMS secret references](../operate/kms.md#secret-references-in-a-tenant-kmsjson)).
Other tenants continue. The log names, in one start, every file of the tenant
folder that cannot be read: a refused or unset variable, a placeholder in an
identifier of a tenant `kms.json`
([KMS placeholders](../operate/kms.md#placeholders-in-a-tenant-kmsjson)), no
JSON, no document envelope or an upgrade that needs input. Per file it lists
every placeholder in an identifier, every refused variable and every unset
one, separated by semicolons within
a file and by ` | ` between files. A resource the plan blocks once every file
reads is reported by the plan at a later start. `info.json` is applied before
the other files and is not part of this
message:

```text
[acme] Failed to import tenant: webhook-endpoints/shop.json: ${SHOP_URL} is not available to tenant 'acme': its files may name only PUBLIC_URL and the variables starting with EUDIPLO_ACME__. Rename the variable, for example to EUDIPLO_ACME__SHOP_URL
```

Rename the variable into the tenant's prefix, in the file and in the
backend's environment: `${SHOP_URL}` becomes `${EUDIPLO_ACME__SHOP_URL}`. A
value several tenants need is set once per tenant.
`eudiplo config secret-policy suggest` lists every variable to rename
([suggest renames and moves](../operate/secret-references.md#suggest-renames-and-moves)).
A secret belongs in a field that takes [secret references](../operate/secret-references.md#where-references-are-read)
(the API key of a webhook endpoint or attribute provider, the upstream client
secret of a chained authorization server, a client secret, the secret access
key of a status list publication target in `info.json`, the credentials of a
KMS provider in `kms.json`, the private key `d` of a key chain, the value of
a stored secret of the tenant): there a
whole `${EUDIPLO_ACME__SHOP_TOKEN}` is read as the reference
`${env:EUDIPLO_ACME__SHOP_TOKEN}` when it is used and never stored (a client
secret when its document is applied, and only its hash is stored; a private
key and the value of a stored secret once at import, and the key or value is
stored), and `${VAR:default}` fails the
file (in a bundle plan with `SECRET_FIELD_DEFAULT`); `${vault:…}` reads one
of the tenant's Vault secrets below `<mount>/eudiplo/<tenant>/`
([Vault](../operate/secret-references.md#vault)). The API key of a webhook
endpoint or attribute provider, the upstream client secret and the secret
access key of the publication target are the exception: they refuse the
tenant's own references and name a secret of the tenant instead
([outbound fields](../operate/secret-references.md#outbound-fields)).

A tenant `kms.json` with `${VAR:default}` fails the import in the same way:
`kms.json` has no default form. So does one with a placeholder in
`defaultProvider` or the `id` of a provider, whatever the variable. To
use the value of a refused setting of EUDIPLO, set a variable of the tenant
to the same value and name that one.

### Placeholders and the API

Placeholders belong to files. A value stored through the API is text, also when
it contains `${VAR}`: nothing resolves it.

- **Escaped form.** In a configuration file, `$${` stands for the two
  characters `${` and starts no placeholder: `"Price $${AMOUNT}"` is the text
  `Price ${AMOUNT}`. An export writes every `${` of a stored value this way, also in a
  resource ID and in the file name of an uploaded image, and `info.json` is
  read the same way,
  so that the export, placed in a tenant folder, gives the text back and reads
  no variable of the backend. The secret references the export itself writes
  for secrets ([secret and key policy](#secret-and-key-policy)) are not
  escaped.
  A `kms.json` has no escaped form.
- **Bundles sent to the API.** The API reads a bundle as a file but resolves
  no placeholder from the backend's environment. A value that is a
  placeholder and nothing else, also `${VAR:default}`, is planned with the
  issue `SECRET_REQUIRED`, which blocks the resource: replace it with the
  value. In a secret field, a whole `${VAR}` is the reference `${env:VAR}`
  instead, read when it is used under the
  [tenant's variables and grants](../operate/secret-references.md#a-tenants-variables)
  (in an [outbound field](../operate/secret-references.md#outbound-fields),
  one of the tenant's own variables is refused),
  and `${VAR:default}` there is refused with `SECRET_FIELD_DEFAULT`. A placeholder inside a longer value is stored as text, with the plan
  warning `PLACEHOLDER_STORED_AS_TEXT`, unless the field's own check refuses the text, as for a `redirectUri` of a presentation configuration that starts with a placeholder: replace it with the value, or write
  `$${` to say that you mean the text.
- **Requests that create or update a resource**, such as
  `POST /api/issuer/webhook-endpoints`, are no files: they store the value as
  sent, and `$${` has no meaning there. `GET /api/key-chain/{id}/export`
  and `GET /api/trust-list/{id}/export` return configuration files, so a
  value that contained `${` reads `$${` in them, and a create request
  stores that as sent. To bring such an export back through the API without
  changing it, send it as a document in a bundle, which reads the escaped
  form.
- **The KMS configuration** follows its own rule
  ([KMS placeholders](../operate/kms.md#placeholders-in-a-tenant-kmsjson)).

## Import modes and plan actions

| Mode      | Existing resource                        | Resource missing from the bundle                                   |
| --------- | ---------------------------------------- | ------------------------------------------------------------------ |
| `create`  | `skip` (warning `RESOURCE_EXISTS`)       | kept                                                               |
| `upsert`  | `update` or `unchanged`                  | kept                                                               |
| `replace` | `update` or `unchanged`                  | `delete`, only if it was imported earlier from the same source     |

| Plan action | Meaning                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------- |
| `create`    | The resource will be created                                                                |
| `update`    | The resource will change; the plan lists its field changes, secrets redacted. A `KeyChain` document that names another KMS provider than the stored key chain uses gets the warning `KEY_CHAIN_PROVIDER_CHANGED` |
| `unchanged` | Already matches, or a key chain or `!generate` client document this source already applied (see below); only ownership metadata may be updated |
| `skip`      | Exists and is left alone: in `create` mode (`RESOURCE_EXISTS`), in a startup import when the resource was detached from that folder (`RESOURCE_DETACHED`) or has a newer stored generation (`STALE_GENERATION`), or because it is the tenant's encryption key chain (`KEY_CHAIN_ID_RESERVED`), or a client record that `replace` keeps with `OIDC_PROVIDER=generic` (`CLIENT_MANAGED_BY_IDENTITY_PROVIDER`, [see below](#clients-with-another-identity-provider)) |
| `delete`    | Will be removed (`replace` mode)                                                            |
| `blocked`   | Cannot be applied, for example `STALE_GENERATION`, `MISSING_RESOURCE_REFERENCE`, `STATUS_LIST_LAYOUT_IMMUTABLE`, `REGISTRATION_CERTIFICATE_REFUSED` for an imported registration certificate that fails its checks, for example because it is expired or does not cover the DCQL query ([Validation](../trust/registration-certificates.md#validation)), a missing secret or key, `UNSUPPORTED_KEY_ALGORITHM` for a key chain whose key uses an algorithm its KMS provider does not offer ([Signing algorithms](../operate/kms.md#signing-algorithms)), `KMS_PROVIDER_BLOCKED` for a `KeyChain` document the plan updates that names a provider of the tenant's own that is blocked since 11.0, or names none while the tenant's default is that provider, while the stored key chain uses another one ([Moving key chains to a provider with another `id`](../operate/kms.md#moving-key-chains-to-a-provider-with-another-id)), `KMS_PROVIDER_ID_TAKEN` on a `KmsConfig` document, also a tenant folder's `kms.json`, with a provider that takes the `id` of a provider of the global `kms.json` the tenant uses and that the tenant does not have yet, except on the first import of a tenant folder's `kms.json` ([Per-tenant providers](../operate/kms.md#per-tenant-providers)), `KMS_PLACEHOLDER_REFUSED` on a `KmsConfig` document that brings in a `${VAR}` placeholder or keeps one the tenant cannot load ([Placeholders in a tenant `kms.json`](../operate/kms.md#placeholders-in-a-tenant-kmsjson)), `KMS_SETTING_REFUSED` on a `KmsConfig` document, also a tenant folder's `kms.json`, that brings in a `pkcs11` provider, mTLS authentication or an `aws-kms` provider without both credentials, which only the global `kms.json` may hold (one the stored configuration holds unchanged from before 11.0 is kept), sets a `keysPath`, `healthPath` or `apiPath` that leaves the provider's `baseUrl`, sets `tenants` on a provider, which only the global `kms.json` may ([Assign providers to tenants](../operate/kms.md#assign-providers-to-tenants)), names a server the outbound URL policy refuses, or names a secret reference the secret policy does not let the tenant use for that server ([Secret references in a tenant `kms.json`](../operate/kms.md#secret-references-in-a-tenant-kmsjson)) ([servers in a tenant `kms.json`](../operate/kms.md#servers-in-a-tenant-kmsjson); [Files and AWS credentials only in the catalogue](../operate/kms.md#files-and-aws-credentials-only-in-the-catalogue)) (neither `KMS_PLACEHOLDER_REFUSED` nor `KMS_SETTING_REFUSED` is raised on a `KmsConfig` document the plan skips, for example in `create` mode when the tenant has KMS providers of its own, or when the resource is detached from the bundle's source), `KMS_REFERENCE_REFUSED` on a `KeyChain` document that refers to a key of a shared KMS provider that no key chain of the tenant holds, `KMS_PROVIDER_IN_USE` on a `KmsConfig` document, also a tenant folder's `kms.json`, or on the removal of the tenant's KMS configuration by `replace`, that would take a provider of the tenant's own from the key chains that use it ([Keys of a provider that tenants share](../operate/kms.md#keys-of-a-provider-that-tenants-share)), `CLIENT_MANAGED_BY_IDENTITY_PROVIDER` on a `Client` document with `OIDC_PROVIDER=generic` ([see below](#clients-with-another-identity-provider)), `TRUST_LIST_IN_USE` on a trust list that `replace` would delete while a configuration still references it ([Delete a trust list](../trust/trust-lists.md#delete-a-trust-list)), `MISSING_RESOURCE_REFERENCE` on a presentation configuration that names, or the issuance configuration that adds, an OpenID Federation trust anchor neither the tenant nor the bundle registers, `FEDERATION_TRUST_ANCHOR_IN_USE` on a trust anchor that the import would delete or give another entity ID while a configuration still names it ([Delete a trust anchor](../trust/federation.md#delete-a-trust-anchor)), `KEY_CHAIN_IN_USE` on a key chain that `replace` would delete while a configuration still names it ([Delete a key chain](../trust/keys-and-certificates.md#delete-a-key-chain)), `PRESENTATION_CONFIG_IN_USE` on a presentation configuration ([Delete a configuration](../presentation/configure-verification.md#delete-a-configuration)) and `WEBHOOK_ENDPOINT_IN_USE` on a webhook endpoint ([Delete an endpoint](webhooks.md#delete-an-endpoint)) in the same case, `ISSUANCE_POLICY_VIOLATION` on a credential configuration, issuance policy or issuance configuration of the bundle that would contradict an issuance policy once applied, or on a policy that `replace` would delete while a credential configuration still references it ([Issuance policies](../issuance/issuance-policies.md#manage-policies-as-files)), `KEY_CHAIN_CERTIFICATE_REFUSED` on the issuance configuration when its `signedMetadata.keyChainId` names a stored access key chain with a self-signed or unreadable certificate ([Signed metadata](../issuance/issuance-configuration.md#signed-metadata)), or `KEY_CHAIN_USAGE_MISMATCH` on the key chain defaults (`KeyChainDefaults`) when an entry names a key chain of another usage type ([Default access key chain](../trust/keys-and-certificates.md#default-access-key-chain)), on the issuance configuration when a `token.signingKeyId` it sets names no `authorizationServer` key chain ([Authorization server key chain](../trust/keys-and-certificates.md#authorization-server-key-chain)) or its `signedMetadata.keyChainId` names no `access` key chain ([Signed metadata](../issuance/issuance-configuration.md#signed-metadata)) or the `keyChainId` of an authentic source it sets names none ([Add an authentic source](../issuance/authentic-sources.md#2-add-an-authentic-source)), or on a trust list when an internal entity names a key chain of another usage type in `issuerKeyChainId` or `revocationKeyChainId` that the stored list does not already name there and the import does not skip the list, or when the key chain that signs a list the import writes, in `keyChainId` or kept from the stored list, has no usage type `trustList` ([Trust lists](../trust/trust-lists.md#publish-a-managed-trust-list)). `KEY_CHAIN_USAGE_MISMATCH` takes the usage type from a `KeyChain` document of the bundle that the import writes, else from the stored key chain; a `KeyChain` document the plan skips does not count. One blocked item blocks the whole plan |

An `update` item lists its field changes in `changes`: the `path` in the document, the stored value as `before` and the value after the import as `after`. Without `before`, the import adds the field; without `after`, it removes the stored value. Entries with `redacted: true` hide the values: a secret reads `[redacted]`, and a value that changes between an object, a list and a plain value reads `[changed]` on both sides.

A `KmsConfig`, `KeyChainDefaults` or `Secret` document replaces the stored resource: fields it leaves out are removed, and the plan lists their removal (a stored secret keeps its value while `source.value` is left out, see [secrets in files and bundles](../operate/secrets.md#secrets-in-files-and-bundles)). A `KeyChain` document replaces the stored key material, and also the type, description and rotation policy:

- The plan lists `type` as the import creates it, also for a document without `type` ([KeyChain v2](#resource-types-and-versions)).
- A `description` it leaves out is removed.
- Without `rotationPolicy`, rotation is disabled.
- A rotation value it leaves out or sets to `null` is not set. Exception: a `private-jwk` key source without `activeJwk` is imported like `POST /api/key-chain/import`, so with rotation enabled a missing `intervalDays` becomes 90 and a missing `certValidityDays` 365, and with rotation disabled no intervals are stored.

The plan lists these values as they will be stored. For the other kinds, a top-level field the document leaves out keeps its stored value, with two exceptions: a `TrustList` document keeps only its `keyChainId` and takes the defaults for the rest, and an `IssuancePolicy` document without `description` clears it. A `WebhookEndpoint` document goes back to the default events with `"events": null`.

A `KeyChain` document that is identical to the one last applied from the same source (the same config folder, or bundles whose manifest names the same tenant) plans `unchanged` while the key chain is `file-managed`, without comparing it with the stored key chain: importers add key IDs, EUDIPLO creates the signing key of a CA key, and rotation or a certificate from a registrar replace keys and certificates later. These changes stay, so certificates EUDIPLO created during the import are only renewed by rotation. A document applied under an earlier format version, for example a KeyChain v1 file that 9.x applied, is still identical when its migration to the current format changes only `$schema`; a migration that rewrites `spec` or `metadata` makes it a changed document. Reattaching always applies the folder version. To apply an unchanged document again, for example to regenerate a key, raise `metadata.generation`; in a bundle, also update the document's `sha256` in `manifest.json`.

The same rule covers a `Client` document with `"secret": "!generate"`, since applying it generates a new secret: once this source applied it, the client keeps its secret while the document stays the same. A changed document, a raised `metadata.generation`, another source or reattaching generates a new secret, returned once in `generatedSecrets`. Other `Client` documents are compared field by field. With Keycloak (`OIDC` set and `OIDC_PROVIDER` unset or `keycloak`), every `Client` document is applied on every import, because the plan cannot see changes made in Keycloak; a `!generate` client applied as it is keeps its secret.

The tenant's encryption key chain is managed by EUDIPLO and is not configuration: exports leave it out, and plans neither change nor delete it. A `KeyChain` document with its ID, such as the one exports of earlier versions contain, is skipped (warning `KEY_CHAIN_ID_RESERVED`).

The import pipeline is: decode, verify checksums, migrate to the current
versions, validate, check references and external keys, plan, apply in
dependency order (for example key chains before issuance configs), record
`file-managed` ownership. Applying needs the `planFingerprint` of the reviewed
plan; a changed bundle, mode or target state fails with `CONFIG_PLAN_STALE`.
Status lists keep their capacity and bit size: import a new list ID for a
different layout. A new list holds at most 1,000,000 statuses: a
`StatusList` document that would create one with a larger `capacity` is a plan
error (`STATUS_LIST_CAPACITY_OUT_OF_RANGE`), and a `Tenant` document whose
`statusListConfig.capacity` is larger fails validation
(`CURRENT_SCHEMA_VALIDATION_FAILED`). A document for a list that already
exists keeps its size, also above the limit. A new list without `capacity`
takes the tenant default; if a stored default is above 1,000,000, applying the
list fails with `CONFIG_APPLY_FAILED`.

### Clients with another identity provider

With `OIDC_PROVIDER=generic`, the identity provider manages the clients, so bundles and config folders carry none:

- An export leaves clients out and adds the warning `CLIENT_MANAGED_BY_IDENTITY_PROVIDER` for each client record left from an earlier mode. `GET /api/config-bundles/resources/Client/:id/document` answers `501`.
- A `Client` document blocks the plan with `CLIENT_MANAGED_BY_IDENTITY_PROVIDER`. In a config folder, a file under `clients/` fails the import of its tenant until you delete it; create the client in the identity provider instead.
- `replace` keeps a client record that its source no longer has: the plan lists it as `skip` with the warning `CLIENT_MANAGED_BY_IDENTITY_PROVIDER`. Such a record only adds limits to the tokens of its client ([External OIDC provider](../operate/tenants-and-access.md#external-oidc-provider-and-human-users)).

## Management API

All endpoints act on the tenant of the access token and accept `tenant:admin` or
`tenants:manage` ([roles](roles.md)), except where noted below.

| Endpoint                                                          | Purpose                                   |
| ----------------------------------------------------------------- | ----------------------------------------- |
| `GET /api/config-bundles/export?format=zip\|json`                  | Export the tenant (default `json`)        |
| `POST /api/config-bundles/plan?mode=…`                            | Plan a JSON bundle                        |
| `POST /api/config-bundles/plan/archive?mode=…`                    | Plan a ZIP bundle (multipart field `bundle`) |
| `POST /api/config-bundles/import?mode=…&planFingerprint=…`        | Apply a JSON bundle; `replace` also needs `confirmReplace=true` |
| `POST /api/config-bundles/import/archive?mode=…&planFingerprint=…` | Apply a ZIP bundle; `replace` also needs `confirmReplace=true` |
| `POST /api/config-bundles/documents/upgrade`                      | Upgrade one document to the current version |
| `GET /api/config-bundles/operations`, `GET …/operations/:id`      | Latest 50 operation reports, or one report |
| `POST /api/config-bundles/operations/:id/acknowledge-interruption?confirmWorkerStopped=true` | Release the lock of an interrupted operation |
| `GET /api/config-bundles/resources`                               | Ownership and generation of every resource |
| `GET /api/config-bundles/resources/:kind`                         | Ownership and generation of one kind's resources |
| `GET /api/config-bundles/resources/:kind/:id/document`            | Export one resource as a document ([single resources](#single-resources)) |
| `POST /api/config-bundles/resources/:kind/:id/detach`             | Make a `file-managed` resource `detached`  |
| `POST /api/config-bundles/resources/:kind/:id/reattach/plan`      | Plan resetting a resource to its version in `CONFIG_FOLDER` |
| `POST /api/config-bundles/resources/:kind/:id/reattach?planFingerprint=…` | Apply that plan and make the resource `file-managed` again |

Exports of bundles and single resources, imports, detach and reattach actions are recorded in the tenant audit log.

`GET /api/config-bundles/resources/:kind` also accepts the roles that change
resources of that kind, and the roles that include them, so screens can lock
file-managed resources for them:

| Kind                                                                    | Also readable with                                      |
| ----------------------------------------------------------------------- | ------------------------------------------------------- |
| `Tenant` (session and status list settings)                            | `issuance:manage`, `presentation:manage`                |
| `KeyChain`, `KeyChainDefaults` (default key chains)                     | `keys:manage`                                           |
| `WebhookEndpoint`, `TrustList`, `FederationTrustAnchor`                 | `issuance:manage`, `presentation:manage`                |
| `IssuanceConfig`, `CredentialConfig`, `IssuancePolicy`, `AttributeProvider`, `StatusList` | `issuance:manage`                     |
| `PresentationConfig`                                                    | `presentation:manage`                                   |
| `Client`                                                                | `clients:manage`                                        |
| `KmsConfig`                                                             | `kms:manage`                                            |
| `Secret`                                                                | `secrets:manage`                                        |

### Single resources

`GET /api/config-bundles/resources/:kind/:id/document` returns one resource as
a document in the current format version: the content of its file in a
[tenant folder](#tenant-folder-layout) or a bundle. Save it as
`<directory>/<id>.json` (for the singletons `info.json`, `kms.json`,
`key-chain-defaults.json` and `issuance/issuance.json`) and, once its `${…}`
placeholders are set, the next import plans it as `unchanged`. An outbound
field that holds a value is an exception: the document names a secret of the
tenant that the file does not contain (see below). A `KeyChain`
document of a `db` key chain written without `KEY_CHAIN_PRIVATE_KEY_EXPORT`
is the exception: its `keySource` is `required`, so the plan asks for the key
(`PRIVATE_KEY_REQUIRED`) until you give it one, `private-jwk` with `d` as a
secret reference or `regenerate`. The singletons use their fixed IDs `tenant`, `kms`, `defaults`
and `issuance`; the tenant's encryption key chain is not configuration and
answers `404`. The **Download configuration** buttons of the Web Client save
this document as `<id>.json`, and the import of **Settings > Config
Portability** accepts it in place of a bundle. The Web Client's **JSON View**
of the kinds it edits also takes it and shows its `spec`
([Download one resource](../operate/configuration-as-code.md#download-one-resource)).

Secrets are secret references as in a bundle export
([exported secrets](#exported-secrets)): set the variables, which are the
tenant's own and need no grant, or replace them with the values. The Web Client names them after the download.
An outbound field names a secret, `{ "secretRef": "<id>" }`, as the bundle
export does; import the document together with the bundle export's `Secret`
document, or after creating the secret. The ID is the bundle export's unless
two fields of the tenant map to the same one, which the bundle export numbers.
Image references name
the file, which has to be in the folder's `images/` or already stored on the
target instance. A `KeyChain` document of a key held in the database has
`keySource: { "type": "required", "publicJwk": … }`, as in a bundle, so its
import asks for the key. When the operator sets
`KEY_CHAIN_PRIVATE_KEY_EXPORT=true`, it keeps the private keys instead as
`keySource: { "type": "private-jwk" }`, for an internal chain with the
signing key in `activeJwk`, so its import restores the same keys. A
`KeyChain` document needs `keys:export`, which `tenant:admin` includes; the
other kinds also accept the roles in the table above.
