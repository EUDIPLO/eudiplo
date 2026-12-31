---
title: Configure the issuer
sidebar_label: Issuance configuration
---

Set the issuer-wide settings of a tenant: how the issuer is shown in wallets, which authorization servers it offers, and how its token and credential endpoints behave. Each tenant that issues has exactly one issuance configuration; credential types are configured separately in [credential configurations](credential-configuration.md).

**Prerequisites:** a client with the `issuance:manage` role. In the web client, open **Credential Issuance → Issuer Settings**.

## 1. Write the configuration

```json
{
    "display": [
        {
            "name": "Membership Demo",
            "locale": "en",
            "logo": { "uri": "https://issuer.example.com/logo.png", "alt_text": "Logo" }
        }
    ],
    "authorizationServers": [{ "type": "built-in", "id": "issuer-built-in" }],
    "batchSize": 10,
    "dPopRequired": true,
    "offerLifetimeSeconds": 900
}
```

## 2. Store it

```bash
curl -X POST "$EUDIPLO_URL/api/issuer/config" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d @issuance.json
```

`POST /api/issuer/config` creates the configuration or updates it field by field: each top-level field you send replaces the stored value as a whole (an `authorizationServers` array replaces all servers, unless it drops or renames an entry that a [credential configuration names](credential-configuration.md#limit-the-authorization-servers)), fields you leave out keep their stored value, and `null` clears the settings that accept it (`federation`, `registrationCertificate`, `txCodeMaxAttempts`, `offerLifetimeSeconds`, `signedMetadata`, `authenticSources`). `GET /api/issuer/config` returns it; if none exists, a caller with `issuance:manage` creates a default one (a single built-in authorization server), and a caller that only reads gets the default without storing it. To manage it as a file, see [Configuration as code](../operate/configuration-as-code.md).

In the Web Client, a page that reads the configuration for a user with `issuance:manage`, such as **Issuer Settings** and **New Issuance**, creates the default. Signing in creates nothing: the dashboard asks the tenant's issuer metadata (see the check below) whether a configuration exists and reads it only then. Until it exists, the dashboard says "Issuance is blocked: No issuer settings" once the tenant has a valid access certificate, and adds "ask a user with issuance:manage to configure them" for a user who may create offers but lacks that role: `POST /api/issuer/offer` answers `404` for such a tenant. A user with `issuance:manage` gets a link to the form there: **Configure** at the **Issuer Settings** step of the setup guide while neither issuance nor verification is set up, **Configure issuer settings** next to the message afterwards. If a proxy answers the metadata request instead of the backend, the dashboard reports "Could not load issuer settings" ([troubleshooting](../troubleshooting.md)). The pages and forms of trust lists and federation trust anchors, which look for references to them in the configuration, ask the same way and create nothing: they do not read the configuration of a tenant without one, and after a proxy's answer they tell a user with `issuance:manage` that they did not read it and where **Issuer Settings** shows the answer. A user with `issuance:read` but without that role still reads it then, which creates nothing.

**Check:** `GET /.well-known/openid-credential-issuer/issuers/{tenant}` shows your `display`, the `authorization_servers` and the endpoints. Until the configuration exists, the well-known metadata and JWKS endpoints of the tenant answer `404`, as for a tenant that only verifies.

## Settings

| Field | Default | Effect |
| --- | --- | --- |
| `display` | none | Issuer name and logo per locale, published as `display` in the credential issuer metadata. Logos use `uri`; to host them in EUDIPLO, see [Object storage](../operate/object-storage.md). |
| `authorizationServers` | built-in server | Required, at least one entry. See [Authorization servers](authorization-servers.md). |
| `batchSize` | `1` | Batch issuance: how many credentials (one per key proof) a wallet may request at once. Values above 1 are published as `batch_credential_issuance.batch_size`. A key attestation proof may carry up to `batchSize` keys. A request with more `jwt` proofs, or with the same proof twice, is refused before any proof is checked. |
| `dPopRequired` | `true` | Require DPoP-bound access tokens at the built-in token endpoint and the credential, deferred credential and notification endpoints. See [DPoP](authorization-servers.md#dpop). |
| `credentialRequestEncryption` | `false` | Sets `encryption_required` of `credential_request_encryption`; plain credential requests are then rejected. |
| `credentialResponseEncryption` | `false` | Sets `encryption_required` of `credential_response_encryption`; requests without response encryption are then rejected. |
| `notificationEndpointEnabled` | `true` | Publish and serve the [notification endpoint](notifications.md). |
| `txCodeMaxAttempts` | `5` | Failed transaction code attempts before a pre-authorized code is invalidated. `null` restores the default. See [Transaction code](credential-offers.md#transaction-code). |
| `offerLifetimeSeconds` | unset | Default lifetime of credential offers (9.0). Unset or `null`: offers do not expire. Offers can override it. See [Lifetime and expiry](credential-offers.md#lifetime-and-expiry). |
| `walletAttestationRequired`, `walletProviderTrustLists` | `false`, none | Defaults for wallet attestation at EUDIPLO's authorization servers; the trust lists also validate key attestations at the credential endpoint. See [Wallet and key attestation](../trust/attestation.md). |
| `walletAttestationStatusCheckMode` | unset (`best_effort`) | How the status list or identifier list of a key attestation is checked at the credential endpoint, and default for wallet attestations at the authorization servers: `strict`, `best_effort` or `disabled`. `null` restores the default. See [Wallet and key attestation](../trust/attestation.md#2-require-wallet-attestation) and [key attestation](../trust/attestation.md#3-require-key-attestation). |
| `federation` | none | See [OpenID Federation](../trust/federation.md). |
| `registrationCertificate` | none | Publish a registration certificate in `issuer_info`. See [Registration certificates](../trust/registration-certificates.md). |
| `signedMetadata` | unset (signed with the default access key chain) | Signed issuer metadata for wallets that ask for a JWT (11.0). `enabled: false` turns signing off, `keyChainId` names another access key chain, `lifetimeSeconds` sets `exp` (`60` to `31536000`, default `86400`). See [Signed metadata](#signed-metadata). |
| `authenticSources` | none | ETSI TS 119 478 authentic sources that [claim source rules](authentic-sources.md) and the authentic source authorization step name: authorization server, Verify and Retrieve endpoints, client ID and the key chain that signs the client assertions, holder binding and attribute identifiers (format v9). See [Add an authentic source](authentic-sources.md#2-add-an-authentic-source). |

### Signed metadata

Wallets that need to authenticate the issuer beyond TLS can ask for the metadata as a signed JWT ([OpenID4VCI 1.0, Section 12.2.3](https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html#name-signed-metadata); [HAIP 1.0, Section 4.1](https://openid.net/specs/openid4vc-high-assurance-interoperability-profile-1_0.html)). EUDIPLO signs it by default with the tenant's [default access key chain](../trust/keys-and-certificates.md#default-access-key-chain). `GET /.well-known/openid-credential-issuer/issuers/{tenant}` answers by the `Accept` header:

| `Accept` | Answer |
| --- | --- |
| prefers `application/jwt`, for example `application/jwt` or `application/jwt, application/json` | `Content-Type: application/jwt`: a JWS with `typ` `openidvci-issuer-metadata+jwt`, `alg` of the key chain and its certificate chain in `x5c`, without the trust anchor. The payload has every metadata parameter as a top-level claim, plus `sub` and `iss` (the credential issuer identifier), `iat`, and `exp` (`iat` + `lifetimeSeconds`). |
| missing, `*/*`, `application/json`, or prefers JSON (`application/jwt;q=0.5, application/json`) | `Content-Type: application/json`: the unsigned metadata. |

Every metadata answer carries `Vary: Accept`, so caches in front of EUDIPLO keep both forms apart. EUDIPLO signs the metadata on every request.

`signedMetadata` changes the defaults:

```json
{
    "signedMetadata": { "keyChainId": "issuer-access", "lifetimeSeconds": 3600 }
}
```

- `keyChainId` signs with this key chain instead of the default access key chain, for example a certificate a registrar issued for the issuer. It must belong to the tenant, have usage type `access` and a certificate issued by a CA: HAIP forbids a self-signed signing certificate. An internal chain (`"type": "internalChain"`) or a certificate from your PKI or a registrar qualifies; a standalone key chain with its self-signed certificate does not. Saving another key chain is refused with `400`, and a configuration import reports `KEY_CHAIN_USAGE_MISMATCH` for another usage type, `KEY_CHAIN_CERTIFICATE_REFUSED` for a self-signed certificate, or `MISSING_RESOURCE_REFERENCE`, at `/spec/signedMetadata/keyChainId`; for a key chain that comes in the same bundle, the plan checks only the usage type and applying checks the certificate. While the issuance configuration names the key chain, deleting it is refused with `KEY_CHAIN_IN_USE`. When it can no longer sign, for example because a rotation or an import left it with another usage type or a certificate that is expired or self-signed, the backend log names the key chain and the reason; the answer to the wallet gives neither.
- `lifetimeSeconds` sets `exp`, from `60` to `31536000` seconds; the default is one day.
- `enabled: false` serves the unsigned JSON with `Content-Type: application/json` to every request, as Section 12.2.2 allows.

The default access key chain is not checked for a CA-issued certificate. A self-signed default still signs, but HAIP wallets reject it; name a CA-issued key chain in `keyChainId` for them. When signing fails, for example because the tenant has no access key chain, a request that also accepts JSON (`application/jwt, application/json` or `*/*`) gets the unsigned JSON with `Content-Type: application/json`, and the log says why; a request for `application/jwt` only answers `500`.

**Check:** `curl -H "Accept: application/jwt" "$EUDIPLO_URL/.well-known/openid-credential-issuer/issuers/{tenant}"` returns a JWT; decode its header and verify the signature with the first `x5c` certificate.

### Encryption flags

EUDIPLO always advertises `credential_request_encryption` (its encryption key with `kid` and `alg` `ECDH-ES`, `enc` `A128GCM` or `A256GCM`) and `credential_response_encryption` (`alg` `ECDH-ES`, `enc` `A128GCM` or `A256GCM`). The two flags set `encryption_required` in these objects, and the credential and deferred credential endpoints enforce it. Set them only if every wallet you serve supports encryption.

A wallet that wants an encrypted response must also encrypt its request: a plain request with `credential_response_encryption` is rejected with `invalid_encryption_parameters`. So `credentialResponseEncryption: true` in effect requires encryption in both directions. An encrypted request names the advertised key with `kid` in the JWE header and uses that key's `alg` (`ECDH-ES`) and an `enc` of `A128GCM` or `A256GCM`, without `zip` or `crit`; other headers are rejected with `invalid_encryption_parameters`. An encrypted response names the wallet's key in the JWE header `kid` when that key has one.

The same rules apply when the wallet polls the deferred credential endpoint: it may send `{"transaction_id": "…"}` encrypted (`application/jwt`) and gets the credential back encrypted when the encrypted request carries `credential_response_encryption`. With `credentialRequestEncryption`, every poll must be encrypted; with `credentialResponseEncryption`, every poll must also carry `credential_response_encryption`. The `202` answer of a pending transaction is encrypted like the credential, at the credential endpoint as at the deferred credential endpoint; errors such as `invalid_transaction_id` stay plain JSON. See [Deferred issuance](deferred-issuance.md).
