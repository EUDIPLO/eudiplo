---
title: Configure a credential
sidebar_label: Credential configuration
---

A credential configuration defines one credential type your tenant issues: its format, type identifier, claims, wallet display and signing behavior. This page walks through the decisions; every field is listed in the [credential configuration reference](../reference/credential-configuration.md).

**Prerequisites:** a tenant and a client with the `issuance:manage` role, and an issuer [signing key and certificate](../trust/keys-and-certificates.md). The [first-credential cookbook](../cookbooks/first-credential.md) shows the same steps in the web client (**Credential Issuance → Credential Configs**).

## 1. Choose format and type

| Format | `config.format` | Type identifier | Notes |
| --- | --- | --- | --- |
| SD-JWT VC | `dc+sd-jwt` | `vct` (required) | A string is used as is. An object (`name`, `description`, `extends`, `schema_uri`, the SD-JWT VC `display` and `claims`, and for SCA attestations the TS12 `category` and `transaction_data_types`) is hosted by EUDIPLO at `/issuers/{tenant}/credentials-metadata/vct/{id}`, and that URL becomes the `vct`. The credential then also carries `vct#integrity`, the SHA-256 digest of the document served there, so a wallet can tell when the type metadata changed after issuance. Changing the `vct` object later therefore makes credentials issued before the change fail that check in wallets that fetch the type metadata. A string `vct` is issued without `vct#integrity`. |
| mDOC (ISO 18013-5) | `mso_mdoc` | `config.docType` | Claims are grouped by the `namespace` of each field. |

SD-JWT VCs are issued with `iss` = `{PUBLIC_URL}/issuers/{tenant}` and the certificate chain in the `x5c` header. Set `sdJwtTrustFormat: "federation"` to use the [OpenID Federation](../trust/federation.md) entity ID instead.

## 2. Define the claims

Each entry of `fields[]` describes one claim: its `path`, `type`, whether it is `mandatory` and, for SD-JWT VC, whether it is `disclosable`. Both default to `false`, so set `disclosable: true` for every claim the holder should be able to disclose selectively. `iss`, `nbf`, `exp`, `cnf`, `vct`, `vct#integrity` and `status`, and claims below them, cannot be disclosable: issuing then fails. For a date in an mDOC credential, add `"format": "date"` (or `"date-time"`) to its `string` field, so it is issued as `full-date` or `tdate` as ISO/IEC 18013-5 and the PID Rulebook require ([Dates](claims.md#dates)). Image elements such as `portrait` need `"format": "byte"`, so they are issued as byte strings ([Images](claims.md#images)).

```json
{
    "fields": [
        {
            "path": ["name"],
            "type": "string",
            "mandatory": true,
            "disclosable": true,
            "display": [
                { "locale": "en", "name": "Name" },
                { "locale": "de", "name": "Name" }
            ]
        },
        {
            "path": ["address"],
            "type": "object",
            "disclosable": true,
            "children": [
                { "path": ["locality"], "type": "string", "disclosable": true }
            ]
        },
        {
            "path": ["nationalities"],
            "type": "array",
            "disclosable": true,
            "children": [
                { "path": [null], "type": "string", "disclosable": true }
            ]
        }
    ]
}
```

- Nest claims with `children`; child paths are relative to the parent. `null` in a path stands for every array element (the web client writes it as `nationalities.*`), an integer for one element. The issuer metadata publishes these paths with `null` and integers as well, for mDOC always starting with the field's namespace.
- A disclosable element path gives every element of the issued array its own disclosure (SD-JWT, RFC 9901 Section 4.2.2), so the holder can disclose some elements and withhold others. In the example the array and its elements are both disclosable, as the EUDI PID rules require (ARF Annex 2, PID_21); with only `["nationalities"]` disclosable, the holder discloses the array as a whole. The elements are taken from the claims being issued: an empty array has no element disclosures, and an index beyond the end of the array is ignored. Properties of array elements work the same way, for example `["addresses", null, "street"]`.
- `display` entries use `{ "locale", "name" }` and are published in the issuer metadata.
- For mDOC, set `namespace` on each top-level field, for example `eu.europa.ec.eudi.pid.1`; `children` inherit it unless they set their own. Without it, the first segment of a nested path or the document type's namespace (`org.iso.18013.5.1` for the mDL) is used; see the [reference](../reference/credential-configuration.md). Claims are sent by the field's `path`: `{ "given_name": "Erika" }` for `["given_name"]`, whatever its `namespace`, and nested under the namespace only when the `path` starts with it. EUDIPLO issues each in the namespace of its field.
- `defaultValue` provides a static value. Where claim values come from and how they are validated is described in [Claims](claims.md).

To compare claims from an attribute provider with a PID presented before issuance, add a `subjectBinding` rule ([Check that the claims belong to the presented person](attribute-provider.md#check-that-the-claims-belong-to-the-presented-person)).

## 3. Set the wallet display

`config.display[]` controls how wallets render the credential, one entry per locale:

```json
{
    "config": {
        "format": "dc+sd-jwt",
        "display": [
            {
                "name": "Membership",
                "locale": "en",
                "description": "Example membership card",
                "background_color": "#12107c",
                "text_color": "#FFFFFF",
                "logo": { "uri": "https://issuer.example.com/logo.png" },
                "background_image": { "uri": "https://issuer.example.com/card.png" }
            }
        ]
    }
}
```

Only `name` and `locale` are required, and each locale may appear once. Colors are CSS Color Level 3 numerical values, as OID4VCI requires: `#rgb`, `#rrggbb`, `transparent`, or lowercase `rgb()`, `rgba()`, `hsl()` or `hsla()` with comma-separated values, for example `rgb(18, 16, 124)`. Without `background_color` or `text_color`, wallets use their own colors.

Images use `uri`. To host them in EUDIPLO, see [Object storage](../operate/object-storage.md).

## 4. Choose key binding and proofs

- `keyBinding: true` puts the wallet's key into the SD-JWT VC (`cnf`), so the holder must prove possession when presenting. mDOCs always carry the device key: `keyBinding` does not apply to them, and they always need a proof.
- Without `keyBinding` (`false` is the default) and without `config.keyAttestationsRequired`, the SD-JWT VC is bound to no key. Its issuer metadata then has neither `cryptographic_binding_methods_supported` nor `proof_types_supported`, and the wallet sends its credential request without `proofs` (OpenID4VCI 1.0 sections 8.2 and 12.2.4). Each request yields one credential, whatever `batchSize` says. Proofs that a wallet sends anyway are ignored: they are not verified, consume no nonce and add no credentials. `config.proofTypesSupported` has no effect then.
- `config.keyAttestationsRequired` without `keyBinding` still needs a proof with a key attestation in every request, so the wallet unit is known (for example for `revokeWithWalletUnit`). The metadata then keeps `cryptographic_binding_methods_supported` and `proof_types_supported`, and the SD-JWT VC still carries no `cnf`.
- Wallets prove their key at the credential endpoint with a JWT proof or a key attestation. `config.proofTypesSupported` limits the accepted proof types (`jwt`, `attestation`; default both). `config.keyAttestationsRequired` requires a trusted key attestation with an accepted `key_storage` and `user_authentication` level for every proof, and publishes it as `key_attestations_required` under both `jwt` and `attestation` in `proof_types_supported`. With the `attestation` proof type, one key attestation may carry up to `batchSize` keys and yields one credential per key. How key attestations are verified and trusted is described in [Wallet and key attestation](../trust/attestation.md).

### Require approval before issuance (optional)

`approval: {}` defers every credential of the configuration until a person with the `issuance:approve` role approves the data to be issued; `approval: { "fourEyes": true }` needs two different people, and the creator of the offer cannot give the second approval. The wallet receives a `transaction_id` and polls the deferred credential endpoint. See [Approve before issuance](deferred-issuance.md#approve-before-issuance).

## 5. Set the lifetime and signing key

- `lifeTime` (seconds) sets the expiry; an offer can shorten it for its credentials with `credentialLifetimeSeconds` ([Credential lifetime](credential-offers.md#credential-lifetime)), and an attribute provider with [`valid_until`](attribute-provider.md#validity-from-the-attribute-provider). A request whose credential would be valid longer than the signing certificate chain is refused; the expiry is not shortened ([Certificate validity covers the credentials](../trust/keys-and-certificates.md#certificate-validity-covers-the-credentials)). SD-JWT VCs without `lifeTime` have no `exp`, unless the offer sets a lifetime, the attribute provider answers with `valid_until`, or `revokeWithWalletUnit` bounds it. mDOCs without `lifeTime` default to one year, cut short where the signing certificate chain ends earlier. The issuance time is rounded down and the expiry up to `timeGranularity`, by default to the full hour, so a short `lifeTime` lasts up to an hour longer than configured. SD-JWT VCs carry `nbf` (not before) equal to `iat`, so their validity period runs from `nbf` to `exp`. With `revokeWithWalletUnit`, the expiry also ends before the status maintenance period of the wallet and key attestations ([Expiry within the status maintenance period](../trust/attestation.md#expiry-within-the-status-maintenance-period)).
- `timeGranularity` (optional, seconds, 1 to 3600; default 3600) sets what these times are rounded to. The full hour keeps credentials of one batch from being linked by their timestamps (RFC 9901 section 10.1). For a credential that lives only minutes, such as a ticket, set a smaller value: with `"lifeTime": 300`, a credential issued at 15:18:20 is valid from 15:00 to 16:00 by default, from 15:18 to 15:24 with `"timeGranularity": 60`, and for exactly five minutes with `1` (no rounding). Do not use `1` where the issuance configuration sets `batchSize` above 1 and wallets rely on the batch to stay unlinkable: RFC 9901 section 10.1 requires rounded or randomized times for that, and EUDIPLO does not refuse the combination. The smaller the value, the easier credentials of one batch, or of requests close together, are to link by their times, and the less a verifier's clock may run behind before it takes a new credential for not yet valid. It does not change the rounding of [`valid_until`](attribute-provider.md#validity-from-the-attribute-provider).
- `keyChainId` selects the signing key chain. Without it, the tenant's default attestation key chain signs the credential. The key chain also decides whether credentials carry `x5u` and the certificate thumbprint besides the certificate chain, and where mDOCs carry `x5chain` ([Certificate headers in credentials](../trust/credential-certificate-headers.md)).
- `policyId` (optional) binds the configuration to an [issuance policy](issuance-policies.md): its rules, such as a maximum `lifeTime` or required status management, are checked when the configuration is saved, and its credentials carry the policy OID.

## 6. Enable revocation

Set `statusManagement: true` to add a status list entry to every credential, so you can revoke or suspend it later. See [Revoke and suspend credentials](revocation.md).

### Keep one active credential per subject

`activeCredentials` keeps at most one active credential of this configuration per person: when the same subject receives a new credential, EUDIPLO revokes the previous ones.

```json
{
    "statusManagement": true,
    "activeCredentials": { "enabled": true, "tracking": "internal" }
}
```

- Requires `statusManagement: true`. Since 9.0, the API and the configuration import reject the policy without it.
- The subject is the `iss` and `sub` of an [external authorization server's](authorization-servers.md#external) access token. Tokens of the built-in, chained and OID4VP authorization servers carry no durable subject that EUDIPLO binds to the session, so the policy is skipped for them.
- All credentials issued with one access token form one set (for example a batch of 40 fetched in four requests). The first credential issued with a new access token, including a refreshed one, revokes the previous set.
- A different issuer or subject identifier counts as a different person. EUDIPLO stores only a pseudonymous, configuration-scoped fingerprint of the subject, derived from the encryption root key, so that key must stay stable while active credentials exist.
- Revocation is only seen by verifiers that check the status list.

How the fingerprints and the revocation sequence work is described in [Issuance under the hood](../concepts/issuance.md).

### Revoke credentials with their wallet unit

`revokeWithWalletUnit: true` revokes a credential when the wallet provider revokes a wallet unit attestation it was issued under: the key attestation of the proof, or the wallet attestation presented at the token endpoint of the built-in authorization server. It requires `statusManagement: true`, and either `config.keyAttestationsRequired` or a wallet attestation required by the built-in authorization server. See [Revoke credentials with their wallet unit](../trust/attestation.md#revoke-credentials-with-their-wallet-unit).

## 7. Publish EUDI policies (optional)

### Publish a reuse policy

`config.credentialReusePolicy` publishes how wallets should use a batch of credentials, as defined in ARF Annex II. EUDIPLO publishes it as `credential_metadata.credential_reuse_policy` of the credential configuration in the issuer metadata; it does not enforce it.

```json
{
    "config": {
        "credentialReusePolicy": {
            "id": "arf_annex_ii",
            "options": [
                {
                    "details": ["once_only"],
                    "batch_size": 10,
                    "reissue_trigger_unused": 2
                },
                {
                    "details": ["limited_time"],
                    "reissue_trigger_lifetime_left": 86400
                }
            ]
        }
    }
}
```

`details` accepts `once_only`, `limited_time` (or `limited-time`), `rotating-batch` and `per-relying-party`. The required companion fields per value are listed in the [reference](../reference/credential-configuration.md). Wallets fetch several credentials at once only if the issuer's [`batchSize`](issuance-configuration.md) is larger than 1 and the configuration needs key proofs (one credential per proven key); a configuration without key binding yields one credential per request ([section 4](#4-choose-key-binding-and-proofs)).

### Publish an embedded disclosure policy

`embeddedDisclosurePolicy` tells wallets to which relying parties the credential may be disclosed. EUDIPLO publishes it as `disclosure_policy` of the credential configuration in the issuer metadata. The `policy` field selects the variant:

| `policy` | `values` |
| --- | --- |
| `none` | none |
| `allowList` | Array of relying party identifiers |
| `rootOfTrust` | One trust anchor identifier |
| `attestationBased` | Array of requirements, each with `credentials` (and optional `claims`, `credential_sets`) the relying party must present. When every entry of `credentials` has a string `id`, each id in the `options` of `credential_sets` must be one of them |

```json
{
    "embeddedDisclosurePolicy": {
        "policy": "allowList",
        "values": ["https://verifier.example.com"]
    }
}
```

#### Revoke credentials when the policy changes

The EUDI Wallet ARF (Annex 2, EDP_11) requires an attestation provider to revoke the attestations whose embedded disclosure policy is added, changed or deleted. EUDIPLO does this only when you ask for it in the update, with the query parameter `revokeOnDisclosurePolicyChange=true`:

```bash
curl -X PATCH "$EUDIPLO_URL/api/issuer/credentials/membership?revokeOnDisclosurePolicyChange=true" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"embeddedDisclosurePolicy": {"policy": "allowList", "values": ["https://verifier-b.example.com"]}}'
```

- Without the parameter (or with `false`), an update changes the policy and revokes nothing. The parameter is not stored, and any other value is rejected with `400`.
- With it, the update revokes every credential the tenant issued under this credential configuration that has a [status list entry](revocation.md), in the same status lists that `POST /api/session/revoke` changes, so verifiers see the change as described in [Check the result](revocation.md#3-check-the-result). Credentials issued without status management have no entry and stay valid. Revocation is final.
- It revokes only when `embeddedDisclosurePolicy` is in the body and differs from the stored one. Policies are compared by value: key order and `$schema` do not count, the order of `values` does. Sending the stored policy again, or an update without the field, revokes nothing.
- The credentials are revoked before the new policy is stored. If revoking fails, the update answers with an error and the stored policy is unchanged; send the same request again to finish. After storing the policy, EUDIPLO revokes once more the credentials issued while the update ran. That second pass is best effort: if it fails, the update still succeeds and the failure is logged. A credential issued under the new policy in that short window is revoked too, and an issuance that read the old policy but gets its status entry only after the second pass is not covered.
- It needs no role beyond `issuance:manage`, which already allows `POST /api/session/revoke`. With the parameter, a client [limited to some credential configurations](../operate/tenants-and-access.md#api-clients-with-least-privilege) gets `403` for any other configuration, even if the policy does not change.
- Imports from the configuration folder and configuration bundles never revoke credentials, and neither does the Web Client's edit form. Use the API to revoke.

Issuer registration certificates are covered in [Registration certificates](../trust/registration-certificates.md#issuer-registration-certificate). TS11 schema metadata (`schemaMeta`) is stored with the configuration; EUDIPLO currently publishes it nowhere ([field reference](../reference/credential-configuration.md)).

## 8. Create the configuration

```bash
curl -X POST "$EUDIPLO_URL/api/issuer/credentials" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d @membership.json
```

A `POST` with the `id` of an existing configuration answers `409 Conflict` and leaves the stored configuration as it is. In the Web Client, **Copy** on a configuration's page starts a new configuration from it; the form suggests an ID that is not taken yet and refuses one that is.

Update a configuration with `PATCH /api/issuer/credentials/{id}`, list them with `GET /api/issuer/credentials`, and remove one with `DELETE /api/issuer/credentials/{id}`. To manage configurations as files, see [Configuration as code](../operate/configuration-as-code.md).

**Check:** the credential appears in `credential_configurations_supported` of `GET /.well-known/openid-credential-issuer/issuers/{tenant}`. Next, [create an offer](credential-offers.md).

## Versions

Every credential configuration has a `version`: `1` when it is created, increased by every change of a field that affects issued credentials, whether through `PATCH`, a configuration import or the Web Client. Every field counts except these:

| Field | Why it is not versioned |
| --- | --- |
| `description` | For operators only. |
| `disabled` | Stops new offers; what is issued does not change. |
| `schemaMeta` | TS11 catalogue metadata, published to a registrar, not issued. The registrar link also updates it. |
| `webhookEndpointId` | Where the wallet unit revocation, credential status and deferred transaction events go ([where webhooks are referenced](../reference/webhooks.md#where-webhooks-are-referenced)). |

A field that a later release adds is versioned. Setting a field to the value it has, clearing a field that is not set, and setting a default (`keyBinding: false`, `statusManagement: false`, `revokeWithWalletUnit: false`, `sdJwtTrustFormat: "x5c"`, `timeGranularity: 3600`) are no change.

`GET /api/issuer/credentials/{id}/versions` lists every version with its content (the versioned fields) and the time it was stored, oldest first, and `GET /api/issuer/credentials/{id}/versions/{version}` returns one; both need `issuance:read`. The versions stay readable after the configuration is deleted, and a configuration created again under the same ID continues the numbering, so that a version a session recorded keeps naming the same content. In the Web Client, the **Versions** tab of a configuration lists them with the fields each changed; a session's page links the version it recorded, and the page of a deleted configuration still lists its versions.

The version is instance state like the [version of an issuance policy](issuance-policies.md#versions): it is not part of the configuration file, exports leave it out, and a `version` in a request body is ignored. A configuration stored before 11.0 gets version `1` with its content at the time of its first change or the first read of its versions.

The [session](../concepts/sessions.md) records `credentialConfigVersions`, one entry per configuration: the version when the offer is created, replaced by the version the credential was issued under. A [deferred](deferred-issuance.md) credential is issued with the configuration as it is when the transaction is completed, so the entry can name a later version than the offer did. In the [event register](../reference/event-register.md), `offer.created` names the version of each offered configuration, and `credential.prepared` the version a credential was signed under (`configurationVersion`).

## Limit the authorization servers

A wallet chooses the [authorization server](authorization-servers.md) itself: without an offer it can use any server the issuer metadata lists, and OpenID4VCI has no metadata that names a server per credential. By default, every authorization server of the tenant can therefore authorize every credential configuration, also the built-in server, which asks the user for nothing. Set `authorizationServers` to the `id` of the entries of the [issuance configuration](issuance-configuration.md) that may authorize the configuration:

```json
{
  "id": "membership",
  "authorizationServers": ["keycloak"]
}
```

The credential is then issued only for an access token of one of these servers:

- The credential and [deferred credential](deferred-issuance.md) endpoints refuse a token of any other server with `credential_request_denied` (`This authorization server does not authorize: membership`). This also holds for tokens and refresh tokens that were issued before the configuration named its servers.
- A pushed authorization request or interactive authorization request at another server whose `authorization_details` name the configuration is refused with `invalid_authorization_details`, with or without an offer. A request by [`scope`](../concepts/issuance.md#requests-by-scope) leaves the configuration out, as for a disabled one.
- An [offer](credential-offers.md#choose-the-flow-and-authorization-server) without `authorization_server` uses the first enabled server that every offered configuration allows. An offer that names another server is refused with `400` (`Authorization server '<id>' is not allowed by the credential configuration …`), and so is one whose configurations allow no common enabled server (`No enabled authorization server that this offer can use is allowed by the credential configuration …`). A `pre_authorized_code` offer needs the built-in server in the list.

The list holds 1 to 100 IDs, each once; `null` clears it. An ID that the issuance configuration does not have is refused with `400` when the configuration is created or the ID is added. A disabled entry is accepted, but authorizes nothing until it is enabled.

An entry that a credential configuration names cannot be removed or renamed: the issuance configuration refuses that change with `400` and names the credential configurations (`Authorization servers that credential configurations name in authorizationServers cannot be removed or renamed: …`). Take the ID out of their lists first. In the Web Client, **Issuer Settings** shows in the server's panel which credential configurations name it, keeps its remove button unavailable and marks a changed ID as an error. Disabling an entry stays possible: it then authorizes nothing, and with no other enabled server in the list the credential is not issued until you enable the entry or change the list. A configuration import checks neither direction, because the same import may change both resources; a credential configuration it leaves with an ID that no entry has is not issued through that ID.

`chained` entries share one issuer and one set of endpoints, and only the first enabled one takes new requests ([Chained](authorization-servers.md#chained)), so a list with only a later `chained` entry allows no new login. A token keeps the entry of its login: the access token names it (`authorization_server_id`), also after a refresh and with sealed refresh tokens, so a login at one `chained` entry does not count for a configuration that allows only another one, whichever is first now. The token also names the `upstream.issuer` and `upstream.clientId` the entry had at the login (`authorization_server_upstream`, `authorization_server_upstream_client`), so it stops counting once the entry points to another identity provider or another client there. A chained token from a login made before the release that added `authorizationServers` names no entry and gets no configuration that names its servers; the wallet has to authorize again. `external` entries with the same `issuer` count as their first enabled one ([External](authorization-servers.md#external)): name that entry.

The list says where a credential is authorized, not who may get it: every user who passes the login or presentation of a listed server can still request the credential in a [wallet-initiated request](authorization-servers.md#wallet-initiated-requests), if that server allows them. A list that contains the built-in server still lets any wallet get the credential there without an offer. In the Web Client, the list is under **Authorization Servers** in the configuration form. Changing it creates a new [version](#versions).

## Disable a configuration

Set `disabled: true` (`PATCH /api/issuer/credentials/{id}`, or **Disable** on the configuration's page in the Web Client, which asks for confirmation and needs `issuance:manage`) to stop issuing a configuration without deleting it:

- It is left out of `credential_configurations_supported` of the published issuer metadata (`/.well-known/openid-credential-issuer`, signed or not) and, within a minute, of the [federation entity configuration](../trust/federation.md).
- A new offer that names it is refused with `400` naming the configuration, also when it names enabled ones too. The Web Client's offer form no longer lists it.
- An offer may only name configurations that the metadata lists (OID4VCI 1.0 Section 4.1.1), so an open offer that names it is no longer redeemed: fetching it by reference answers `404`, and its code is refused with `invalid_grant` at the token endpoint of the built-in and the [chained authorization server](authorization-servers.md). A refresh token of a session that includes it is refused with `invalid_grant` as well, also when the session includes other, enabled configurations: a refresh would issue new credentials of the disabled one.
- A pushed authorization request or interactive authorization request whose `authorization_details` name it is refused with `invalid_authorization_details`, as for an unknown configuration. A token request whose `authorization_details` name it is refused with `invalid_grant` too, and a credential request for it is refused with `unknown_credential_configuration` (`invalid_credential_request` if the access token does not cover it) unless the offer of the session named it, so a wallet cannot get it in a wallet-initiated authorization or by naming it in its own `authorization_details`.

What keeps working: a wallet that got its access token before the configuration was disabled still gets the credentials of its offer, [deferred transactions](deferred-issuance.md) can be completed, approved and fetched, [notifications](notifications.md) are accepted, and the credentials already issued can be [revoked, suspended or reinstated](revocation.md).

`disabled` does not change the version. Set `disabled: false` (or `null`), or **Enable** in the Web Client, to offer and publish the configuration again; offers that were refused while it was disabled can be redeemed again until they expire. In a configuration file, `disabled` is part of the document (CredentialConfig v10) and exports write it only when it is `true`; as for the other optional fields, importing a file without it keeps the stored state, so set `disabled: false` in the file to enable a configuration that way.
