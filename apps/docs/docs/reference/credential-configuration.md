---
title: Credential configuration reference
sidebar_label: Credential configuration
description: Every field of a credential configuration, generated from the schema the backend validates with.
---

import SchemaReference from "@site/src/components/SchemaReference";

Fields of a credential configuration, as accepted by `POST /api/issuer/credentials`, `PATCH /api/issuer/credentials/{id}` (any subset of the fields; `null` clears an optional one) and configuration import. The tables are generated from the Zod schema the backend validates with; unknown fields are rejected with `400`. The fields that a `GET` response adds (`tenantId`, `version` and the resolved references) are ignored, so a configuration read with `GET` can be sent back. `version` is read-only: it counts the changes of the fields that affect issued credentials ([Versions](../issuance/credential-configuration.md#versions)). For how to use the fields, see [Configure a credential](../issuance/credential-configuration.md).

## Configuration

<SchemaReference name="credential-configuration" mode="table" />

Notes on fields whose generated description is incomplete:

| Field | Note |
| --- | --- |
| `config.display[].locale` | A BCP 47 language tag. The Web Client offers the 24 official EU languages as language-only tags such as `en` and `de`, which wallets match for every regional setting of that language; a stored tag such as `de-DE` is kept when you edit the configuration. Compared case-insensitively: `en-US` and `en-us` count as the same locale. A new entry in the Web Client starts in a language no entry has yet, and a language an entry already has, even as `en-US`, is not offered for another entry; stored regional pairs such as `en-US` and `en-GB` stay valid. |
| `config.scope` | OAuth scope that requests this configuration, published as `scope` in the issuer metadata. Several configurations may share a value; a wallet that requests it is authorized for all of them. See [Requests by scope](../concepts/issuance.md#requests-by-scope). |
| `config.proofTypesSupported` | Defaults to both `jwt` and `attestation`. Applies only to configurations whose requests carry key proofs. |
| `keyBinding` | Defaults to `false`. `true` puts the proven holder key into the SD-JWT VC (`cnf`). Without it and without `config.keyAttestationsRequired`, the metadata publishes no binding methods or proof types and requests carry no proofs. No effect on mDOCs, which are always bound to their device key. See [Choose key binding and proofs](../issuance/credential-configuration.md#4-choose-key-binding-and-proofs). |
| `config.credentialReusePolicy.options[]` | `batch_size` (minimum 2) is required for `once_only`, `rotating-batch` and `per-relying-party`. `reissue_trigger_unused` is required for `once_only` and must be lower than `batch_size`. `reissue_trigger_lifetime_left` (seconds) is required for `limited_time`, `rotating-batch` and `per-relying-party`. `options` is required when `id` is `arf_annex_ii`. See [Reuse policy](../issuance/credential-configuration.md#publish-a-reuse-policy). |
| `webhookEndpointId` | Receives the wallet unit revocation, credential status and deferred transaction events ([where webhooks are referenced](webhooks.md#where-webhooks-are-referenced)). Notifications use the `webhookEndpointId` of the [credential offer](../issuance/notifications.md). |
| `policyId` | Optional [issuance policy](../issuance/issuance-policies.md) the configuration must meet; a configuration that contradicts it is refused with `400` naming the rule. Credentials issued under it carry the policy OID as `credential_policy_oid`. A field with the path `["credential_policy_oid"]` or in the mDOC namespace `dev.eudiplo.policy.1` is refused under a policy. Exports include it only when it is set. |
| `iaeActions` | Actions of the [Interactive Authorization Endpoint](../issuance/interactive-authorization.md). |
| `activeCredentials` | Rejected unless `statusManagement` is `true`. See [Single active credential](../issuance/credential-configuration.md#keep-one-active-credential-per-subject). |
| `revokeWithWalletUnit` | Rejected unless `statusManagement` is `true`. The API also rejects it unless `config.keyAttestationsRequired` is set or the enabled built-in authorization server requires a wallet attestation; imports warn instead. Exports include it only when it is `true`. See [Revoke credentials with their wallet unit](../trust/attestation.md#revoke-credentials-with-their-wallet-unit). |
| `claimSources` | Per-claim source rules: permitted sources in order, `maxAgeSeconds`, `onMissing` and `verify`. Refused together with `attributeProviderId`. Exports include it only when set (CredentialConfig v11). See [Claim sources and authentic sources](../issuance/authentic-sources.md). |
| `subjectBinding` | Compares claims of a credential presented before issuance with the claims of the attribute provider, the offer or a deferred completion. With a rule, attribute provider answers with claims and deferred completions must carry `session`. Exports include it only when set. See [Check that the claims belong to the presented person](../issuance/attribute-provider.md#check-that-the-claims-belong-to-the-presented-person). |
| `sdJwtTrustFormat` | `x5c` (default) or `federation`. See [OpenID Federation](../trust/federation.md). |
| `keyChainId` | The attestation key chain that signs the credentials; it also decides whether they carry `x5u` and the certificate thumbprint, and where mDOCs carry `x5chain` ([Certificate headers in credentials](../trust/credential-certificate-headers.md)). |
| `disabled` | Not versioned. Exports include it only when it is `true` (CredentialConfig v10). See [Disable a configuration](../issuance/credential-configuration.md#disable-a-configuration). |
| `vct` | A string is issued as is. An object is served as SD-JWT VC Type Metadata at `/issuers/{tenant}/credentials-metadata/vct/{id}`, with `vct` set to that URL. Besides `name`, `description`, `extends` and `schema_uri` it accepts `display` and `claims` (SD-JWT VC Type Metadata) and `category` and `transaction_data_types` (EUDI Wallet TS12, [Issue an SCA attestation](../presentation/transaction-data.md#issue-an-sca-attestation)) (CredentialConfig v12). Nested objects keep members EUDIPLO does not know; the top level refuses them. `display[]` and `claims[].display[]` entries use `locale`; for the language members of the TS12 parts see the linked section. Wallets check `claims[].sd` and `claims[].mandatory` against the issued credential, so saving refuses `sd: always` for a claim whose field is not `disclosable` (a claim without a field is never disclosable), `sd: never` for a disclosable field and `mandatory: true` unless a `mandatory` field has the path. |
| `schemaMeta` | TS11 schema metadata of the credential type (version, rulebook, level of security, binding, schema URIs, trusted authorities). Stored and exported with the configuration; EUDIPLO currently publishes it nowhere. |

## Claim field (`fields[]`)

Each entry of `fields` describes one claim. `children` holds nested entries with the same shape.

<SchemaReference name="credential-field" mode="table" />

Defaults that are not part of the schema: `mandatory` and `disclosable` are `false` when omitted. `namespace` (mDOC only) of a top-level field defaults to the first path segment of a nested path, otherwise to the document type's namespace (`org.iso.18013.5.1` for `org.iso.18013.5.1.mDL`, the document type itself for any other). A nested path without `namespace` also gets the document type's namespace when its first segment is a field of its own (`["address"]` next to `["address", "street"]`) or an array (`["nationalities", null]`). When the `children` of a field name different namespaces, each namespace gets the values of its own fields only; members of the object that no field describes are not issued. A field in `children` without `namespace` uses its parent's, including that default; when neither the child nor any parent sets one and the top-level path is nested, the first segment of the child's full path is used. The issuer metadata starts every mDOC claim path with the field's namespace (OID4VCI 1.0 Appendix C.2), once, also when `path` already starts with it: `path: ["given_name"]` in an mDL is published as `["org.iso.18013.5.1", "given_name"]`, and its value and default are issued in that namespace. A field whose `path` is only its namespace is not published. In `path`, `null` stands for every element of an array. `format` (`date`, `date-time`, `byte`) is accepted on `string` fields only; see [Dates](../issuance/claims.md#dates) and [Images](../issuance/claims.md#images) for how each credential format issues it.

## Example

```json
{
    "id": "membership",
    "description": "Membership card",
    "config": {
        "format": "dc+sd-jwt",
        "display": [
            {
                "name": "Membership",
                "locale": "en",
                "background_color": "#12107c",
                "text_color": "#FFFFFF",
                "logo": { "uri": "https://issuer.example.com/logo.png" }
            }
        ]
    },
    "vct": "urn:example:membership:1",
    "keyBinding": true,
    "statusManagement": true,
    "lifeTime": 2592000,
    "fields": [
        {
            "path": ["name"],
            "type": "string",
            "mandatory": true,
            "disclosable": true,
            "display": [{ "locale": "en", "name": "Name" }]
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
```
