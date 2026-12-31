---
title: Keys and Certificates
---

A key chain is a signing key together with its certificate chain. Each tenant needs one per purpose: an access key chain to sign presentation requests, an attestation key chain to sign credentials, and optionally status list and trust list key chains. The key chain that signs access tokens is created by EUDIPLO ([Authorization server key chain](#authorization-server-key-chain)). Create them in the Web Client under **Cryptographic Assets → Keys → Create Key**, or with the API below; where the private keys live is set by the [KMS provider](../operate/kms.md).

**Prerequisites:** the `keys:manage` role to create and change key chains. `issuance:read`, `presentation:read` and the roles that include them read key chains and select them in configurations.

## Usage types

| `usageType`   | Signs                                                                                          | Web Client option                 |
| ------------- | ---------------------------------------------------------------------------------------------- | --------------------------------- |
| `access`      | Presentation requests (it determines the `client_id`), signed issuer metadata, ISO 18013-7 `readerAuth`, client assertions for [authentic sources](../issuance/authentic-sources.md#2-add-an-authentic-source) | Access Certificate                |
| `authorizationServer` | The access tokens of EUDIPLO's [authorization servers](../issuance/authorization-servers.md) and the ID tokens of the [OpenID Provider](../presentation/openid-connect.md) ([details](#authorization-server-key-chain)) | Authorization Server              |
| `attestation` | Issued credentials (SD-JWT VC and mDOC)                                                        | Credential Signing (Attestation)  |
| `statusList`  | Status lists for [revocation](../issuance/revocation.md)                                       | Status List Signing               |
| `trustList`   | [Trust lists](trust-lists.md) you publish                                                      | Trust List Signing                |
| `federation`  | The [OpenID Federation entity configuration](federation.md#publish-your-entity-configuration) of the tenant | OpenID Federation Entity Key      |

`encrypt` is reserved for the tenant's encryption key, which EUDIPLO creates and manages itself. It is not listed with the other key chains, and the key chain endpoints do not change it: updating, rotating, deleting, exporting or creating a CSR for its ID answers `404`, and an import with its ID answers `409`. Configuration bundles leave it out and skip a document with its ID ([Config Bundle Format](../reference/config-bundle-format.md#import-modes-and-plan-actions)).

## Key chain types

| Type              | Created with                                                         | Certificate                                                                                                   | On rotation                                    |
| ----------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Standalone        | `POST /api/key-chain` with `"type": "standalone"`                    | Self-signed; common name is the tenant name ([Certificate subject](#certificate-subject)), DNS name the host of `PUBLIC_URL`                                     | New key with a new self-signed certificate     |
| Internal chain    | `POST /api/key-chain` with `"type": "internalChain"`                 | EUDIPLO creates a root CA (valid 10 years) and a leaf certificate signed by it                                | New leaf key signed by the same root           |
| Imported key      | `POST /api/key-chain/import` with `"type": "standalone"`             | Your chain from `crt` (leaf first), or a self-signed certificate valid 365 days if `crt` is omitted                           | New key with a self-signed certificate (see warning below) |
| External CA chain | `POST /api/key-chain/import` with `"type": "internalChain"`          | `key` is your CA key and the last `crt` entry its CA certificate, or a self-signed CA certificate EUDIPLO creates if `crt` is omitted; EUDIPLO generates leaf keys signed by it | New leaf key signed by your CA                 |

In the Web Client, attestation and status list keys offer **Key Chain with Root CA** (internal chain), **Standalone Key** and **External CA Chain** (external CA chain; the last certificate must be the CA certificate); access keys offer **Self-Signed Certificate** and **External Certificate**; a self-signed access key chain can then get its certificate from the [EUDI Hub](eudi-hub.md#request-an-access-certificate). Standalone Key and the other usage types except OpenID Federation Entity Key and Authorization Server, which are always created, offer an external certificate with **Use a certificate from an external CA**. For an external certificate, choose **Import a key and the certificate chain issued for it**, or **Create the key in EUDIPLO and request its certificate with a CSR** ([details](#request-a-certificate-with-a-csr)). Key Chain with Root CA and External CA Chain rotate the signing key by default; with **Enable automatic key rotation** off, the signing certificate expires after **Certificate Validity** and is renewed only once you turn rotation on by editing the key chain. The other options create key chains without rotation. When EUDIPLO creates the key, **Signing Algorithm** offers the algorithms of the selected KMS provider, starting with its default; imported keys keep the algorithm of their curve. The wizard accepts a pasted key as JWK or PEM, a pasted certificate chain as PEM or Base64 DER, and PEM, CRT, CER or DER files; EUDIPLO checks that key and certificate match.

Use an internal or external CA chain for attestation and status list keys: trust lists publish the CA certificate, so entries stay valid when the leaf key rotates.

## Create a key chain

```bash
curl -X POST "$EUDIPLO_URL/api/key-chain" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  --data '{
    "usageType": "attestation",
    "type": "internalChain",
    "description": "Membership signing key",
    "rotationPolicy": { "enabled": true, "intervalDays": 90, "certValidityDays": 365 }
  }'
```

The response is `{ "id": "<key chain id>" }`. `kmsProvider` selects a provider ID from `kms.json`; without it the default provider is used. `alg` selects the signing algorithm and with it the curve: `ES256` (P-256, the default), `ES384` (P-384) or `ES512` (P-521), as far as the provider offers it ([signing algorithms](../operate/kms.md#signing-algorithms)). The root CA and every rotated key use the same algorithm; `GET /api/key-chain/{id}` returns it as `alg`. Wallets only have to support `ES256`. `certValidityDays` defaults to 365 and has to cover the credentials the key chain signs ([Certificate validity covers the credentials](#certificate-validity-covers-the-credentials)). `intervalDays` is required when `rotationPolicy.enabled` is `true`; without rotation the key is only rotated on request.

`GET /api/key-chain/{id}` and `GET /api/key-chain` return the active key's public key as a JWK in `activePublicKey` (after a rotation, the old one in `previousPublicKey`), without private key material. In the Web Client, federation and authorization server key chains show it on their **Public Key** card with **Copy Public Key (JWK)**; for other key chains, **View as JSON** shows it.

## Import a key and certificate

Import material issued by your own PKI or an ecosystem operator with `POST /api/key-chain/import`. Provide exactly one of `key` (EC private key as JWK) or `keyPem` (PKCS#8 PEM). The key may be on P-256, P-384 or P-521; its curve sets the key chain's algorithm (`ES256`, `ES384` or `ES512`), which must be one the provider offers:

```json
{
    "usageType": "access",
    "description": "Access certificate from the ecosystem operator",
    "keyPem": "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----",
    "crt": [
        "-----BEGIN CERTIFICATE-----\n<leaf>\n-----END CERTIFICATE-----",
        "-----BEGIN CERTIFICATE-----\n<intermediate>\n-----END CERTIFICATE-----"
    ]
}
```

In a KMS provider that tenants share, the key is not stored under the `kid` of the imported JWK ([Keys of a provider that tenants share](../operate/kms.md#keys-of-a-provider-that-tenants-share)). A private key whose `d` is missing or does not belong to its public key (`x` and `y` of a `key`, or the public key a `keyPem` carries) is refused with `400`. For an imported key, the first certificate must contain the public key of the imported private key. For an **external CA chain**, add `"type": "internalChain"` and pass the CA key and a chain whose last certificate is the CA certificate (`CA=true`, matching the key); the certificates before it are not used. EUDIPLO then creates the signing leaf itself, and rotates it with `"rotationPolicy": { "enabled": true, "intervalDays": 30, "certValidityDays": 365 }`. With rotation enabled, a missing `intervalDays` becomes 90 and a missing `certValidityDays` 365; without rotation, no intervals are stored. For an external CA chain, `certValidityDays` (default 365) also sets the validity of the first signing certificate, with or without rotation.

Without `type`, as in files written before 10.0, the import decides from `rotationPolicy`: with rotation enabled it is an external CA chain, unless `crt` is one self-signed certificate that is not a CA (the export of a standalone key chain); otherwise it is an imported key.

To provision key chains as files, put them into `config/<tenant>/key-chains/` as `KeyChain` documents with `$schema` and `spec`, the key as `keySource: { "type": "private-jwk" }`; see [Configuration as Code](../operate/configuration-as-code.md). In such a file, `d` can be a reference to one of the tenant's keys instead of the key itself, such as `${EUDIPLO_ACME__KEY_ROOT}` or `${vault:kv/eudiplo/acme/keys/root#d}`, which the backend reads when it imports the file ([a tenant's keys](../operate/secret-references.md#a-tenants-keys)). A startup import does not apply an unchanged file again and so renews no certificate ([details](../reference/config-bundle-format.md#import-modes-and-plan-actions)).

## Export a key chain

The API does not give out the private key of a key chain held in the database (`db` provider) unless the operator sets `KEY_CHAIN_PRIVATE_KEY_EXPORT=true` ([environment variables](../reference/environment-variables.md)). Set it only for tests, or for as long as you move an internal chain to another instance, and only on the instance you export from. Keys of an external KMS never leave it, whatever the setting.

**Download configuration** on a key's page in the Web Client saves the key chain as a document (`GET /api/config-bundles/resources/KeyChain/{id}/document`). By default its `keySource` is `required` with the public key, as in a bundle, so an import of the file asks for the key, and the Web Client says that the file has no private key and why. With the setting the document holds the private key as `private-jwk`, for a CA chain also the signing key, so its import keeps both keys ([single resources](../reference/config-bundle-format.md#single-resources)).

`GET /api/key-chain/{id}/export` returns the body of `POST /api/key-chain/import` above, with its `type` and the key as `key`, and needs `keys:export`, which `tenant:admin` includes. For the `db` provider the export contains the private key, so without the setting it answers `403` and names the setting; for an external KMS it returns only the public key, because the private key never leaves the KMS, so that file cannot be imported again. Every export, this one and the `KeyChain` configuration document, is recorded in the [audit log](../operate/logging.md#audit-log) as `key_chain_exported`, with whether it contained private keys, before it is answered. Such an export does not import from a folder as it is; `eudiplo config upgrade` on the folder turns it into a document. For an internal or external CA chain it contains the CA key and certificate but not the signing key, so its import keeps the CA and creates a new signing key, as a rotation does. A value that contained `${`, such as in the description, reads `$${` in the export, as in a configuration file ([placeholders and the API](../reference/config-bundle-format.md#placeholders-and-the-api)), and `POST /api/key-chain/import` stores that as sent. For 9.x exports, see the [10.0 upgrade guide](../upgrade/9.x-to-10.0.md#configuration-files).

## Request a certificate with a CSR

To keep the private key in EUDIPLO, in its KMS, and still get the certificate from your own CA or an ecosystem operator, create a standalone key chain and send your CA a certificate signing request (CSR) for it:

1. Create a standalone key chain without rotation, as above with `"type": "standalone"`. Until step 3 it has a self-signed certificate.
2. Create the CSR. `subject` is the distinguished name your CA should certify; without it, the subject is `CN=<key chain id>`. EUDIPLO encodes the attributes in the order you write them, so write them in certificate order, country first.

    ```bash
    curl -G "$EUDIPLO_URL/api/key-chain/$KEY_ID/csr" \
      -H "Authorization: Bearer $TOKEN" \
      --data-urlencode "subject=C=DE, O=Example Org, CN=Example Verifier"
    ```

    The response is `{ "csr": "-----BEGIN CERTIFICATE REQUEST-----\n..." }`, a PKCS#10 request signed by the active key. A subject that is not a distinguished name or is longer than 1024 characters is refused with `400`.

3. Store the certificate your CA issued, leaf first, followed by any issuing certificates:

    ```bash
    curl -X PUT "$EUDIPLO_URL/api/key-chain/$KEY_ID" \
      -H "Authorization: Bearer $TOKEN" \
      -H "Content-Type: application/json" \
      --data '{ "activeCertificate": "-----BEGIN CERTIFICATE-----\n<leaf>\n-----END CERTIFICATE-----\n-----BEGIN CERTIFICATE-----\n<intermediate>\n-----END CERTIFICATE-----" }'
    ```

    EUDIPLO refuses with `400` a value without a PEM certificate, a first certificate that does not hold the public key of the active key, such as one issued for a CSR from before a rotation, and a chain in which a certificate did not issue the one before it. Wallets validate the chain in that order.

In the Web Client, the page of a standalone or imported key chain, except an OpenID Federation entity key, has the card **Certificate from an External CA** for steps 2 and 3: **Request Certificate from External CA**, **Create CSR**, then **Copy CSR** or **Download CSR**, and **Store Certificate** for the issued chain, pasted as PEM or Base64 DER or loaded with **Load Certificate Files**. For a key chain managed by a configuration file, add the issued chain to `crt` in that file instead. To renew the certificate, create a new CSR for the same key and store the new certificate; do not rotate the key chain.

## Rotate keys

- **Automatic:** once a day, every key chain with `rotationPolicy.enabled` is rotated when `intervalDays` have passed since creation or the last rotation, or earlier when its signing certificate can no longer cover the credentials it signs (see below).
- **Manual:** `POST /api/key-chain/{id}/rotate` rotates immediately (`204`).
- **Change the policy:** `PUT /api/key-chain/{id}` with `rotationPolicy` or `description`. Enabling rotation needs `intervalDays`, unless the key chain already has one.

Rotation creates a new key and certificate as listed in the table above. The JWKS of an authorization server keeps the previous key of its authorization server key chain for one access token lifetime after the rotation, so tokens signed just before stay valid. Credentials issued before keep their certificate chain in `x5c`; with an internal or external CA chain, old and new credentials chain to the same CA, so trust lists need no update.

### Certificate validity covers the credentials

Credentials are signed without a trusted timestamp, so verifiers check them against the signing certificate chain as it is when they check, not as it was at `iat`. A signing certificate therefore has to outlive every credential its key signs; otherwise a verifier could accept the credential only by trusting `iat`, and a leaked old key could sign backdated credentials. EUDIPLO keeps to this rule:

- **Issuance:** a credential whose `lifeTime`, or the offer's [`credentialLifetimeSeconds`](../issuance/credential-offers.md#credential-lifetime), would end after the signing certificate or its CA certificate expires is refused with `credential_request_denied`; its expiry is not shortened. The check applies to the expiry that `revokeWithWalletUnit` or the attribute provider's `valid_until` may already have shortened. The backend log names the key chain and both dates. An mDOC without `lifeTime` and offer lifetime (default one year) and an SD-JWT VC whose expiry only follows from `revokeWithWalletUnit` or the attribute provider's [`valid_until`](../issuance/attribute-provider.md#validity-from-the-attribute-provider) end no later than the certificate chain, and are refused as well once the chain has expired. Completing a deferred transaction for such a credential answers `409` and leaves the transaction pending, so it can be completed again after the key chain is rotated. Status list tokens expire no later than their certificate chain, and no token is signed once it has expired ([Status list tokens](../issuance/revocation.md#public-endpoints)).
- **Rotation:** a key may sign for `intervalDays`, but only as long as its certificate has at least the longest `lifeTime` of the credential configurations that use the key chain left, plus a margin of one day and one hour (one run of the daily check, and the hour by which expiry times are rounded at most). The daily check, which also runs once when the backend starts, rotates a key chain with rotation enabled before its interval once that is no longer the case. Configurations that name no key chain count for the tenant's default attestation key chain. The usage period of a key is therefore about `min(intervalDays, certValidityDays - longest lifeTime)`. If `certValidityDays`, or what the CA certificate has left, is shorter than the longest `lifeTime` plus that margin, no rotation helps: the key chain is rotated on its interval only, the log reports it at every check, and those credentials are refused. Choose `certValidityDays` of at least `intervalDays` plus the longest `lifeTime` plus two days, for example `"intervalDays": 90, "certValidityDays": 457` for credentials valid a year; with the exact sum, the margin makes the key chain rotate about a day before each interval.
- **New signing certificates** end no later than the CA certificate that issues them.
- **After a rotation** the replaced key no longer signs, but stays published until its certificate chain (including the CA certificate) expires, however often the key chain rotates in between: its public key in the [OpenID Federation entity configuration](federation.md#publish-your-entity-configuration) (`metadata.openid_credential_issuer.jwks` for attestation and status list key chains, `metadata.openid_credential_verifier.jwks` for access key chains, the top-level `jwks` for the federation key chain), where verifiers look keys up by `kid`, and, in the trust lists built from the key chain, the last certificate of its chain where that differs from the one listed for the active key: the replaced self-signed certificate of a standalone key chain, or the last certificate of the CA-issued chain of an imported key that a rotation replaced. An internal or external CA chain keeps its root across rotations, so trust lists list it once. Only the public key and the certificate chain are kept for this. The daily rotation check removes them once the chain has expired; it also runs for key chains without automatic rotation. `previousPublicKey`, `previousCertificate` and `previousKeyExpiry` of `GET /api/key-chain/{id}` still show the key the last rotation replaced; `previousKeyExpiry` is the end of its certificate chain. The 30 days of earlier releases apply only when that chain cannot be read.
- **Regenerating** a key chain with the same ID through a configuration import keeps the replaced key published in the same way; for a CA chain, trust lists then list the old root next to the new one. Exports do not contain the replaced keys ([Secret and key policy](../reference/config-bundle-format.md#secret-and-key-policy)). An import that replaces the key of an existing key chain does not keep the old key published.
- **Withdrawing a key** that may have leaked (API only): `POST /api/key-chain/{id}/rotate?withdrawReplacedKey=true` rotates without keeping the replaced key published, and `DELETE /api/key-chain/{id}/retired-keys/{kid}` withdraws a key replaced earlier (`GET /api/key-chain/{id}` lists them as `retiredKeys`). What the key signed then no longer verifies where verifiers look the key up or trust its self-signed certificate, so update the trust lists that list it.

A trust list holds the certificates its key chains had when it was created or last updated; a renewal re-signs it unchanged. After rotating a standalone key chain, update the trust list so that it lists the new certificate; the update keeps the retired ones that have not expired.

Key chains without rotation are never rotated automatically: once their certificate has less than a credential's `lifeTime` left, that credential is refused until you rotate the key chain or renew its certificate.

:::warning[Rotating imported keys]
Rotating a standalone or imported key chain replaces its certificate with a self-signed one. Do not rotate key chains whose certificate comes from a registrar or an external PKI; import the renewed key and certificate, [request a renewed certificate with a CSR](#request-a-certificate-with-a-csr), or use an external CA chain.
:::

## Certificate headers in credentials

Credentials always carry the signing certificate chain (`x5c`, `x5chain`), and so do status lists (`x5chain` of the CWT): the signing certificate and any intermediates, without the key chain's root CA certificate, the trust anchor verifiers already hold. An mDOC or status list CWT keeps the key chain's CA certificate when that is an intermediate CA. An attestation key chain can add `x5u` and the certificate thumbprint as well, as ETSI TS 119 472-1 requires for QEAA and PuB-EAA, and put the mDOC `x5chain` into the protected header: see [Certificate headers in credentials](credential-certificate-headers.md).

## Authorization server key chain

The hosted [authorization servers](../issuance/authorization-servers.md) (built-in, chained and OID4VP) sign their access tokens only with a key chain of usage type `authorizationServer`, never with the access certificate or a credential signing key. Only EUDIPLO verifies these tokens, with the keys in the authorization server's JWKS (`/.well-known/jwks.json/issuers/{tenant}` for the built-in server), so the key chain needs no certificate from a CA. The tenant's [OpenID Provider](../presentation/openid-connect.md) signs its ID tokens with the tenant's authorization server key chain too; relying parties verify them with `/verifiers/{tenant}/oidc/jwks`, so a rotation reaches them through that JWKS.

An authorization server uses, in this order:

1. The key chain in `token.signingKeyId` of its entry. In the Web Client, choose it as **Authorization Server Key** of the authorization server in the issuance configuration; the list offers only authorization server key chains.
2. The `authorizationServer` entry of the tenant's key chain defaults. It is set only in a [config folder or bundle](../operate/configuration-as-code.md), as `authorizationServer` in `key-chain-defaults.json`, for example `{ "authorizationServer": "my-token-key" }`; the star in the Web Client and `PUT /api/key-chain/access/default` set only the `access` entry.
3. The tenant's authorization server key chain created first (by creation time, then ID).
4. Without any, EUDIPLO creates a standalone key chain with ID `authorization-server` on the first token request, with the tenant's default KMS provider. Its key in the KMS gets a random name, so tenants that share a KMS never share or delete each other's key. A JWKS requested before that is empty.

A named key chain that does not exist or has another usage type is never replaced by another one:

- Saving an issuance configuration whose `token.signingKeyId` names one answers `400`.
- A configuration bundle or config folder reports `MISSING_RESOURCE_REFERENCE` for a missing key chain and `KEY_CHAIN_USAGE_MISMATCH` for another usage type, for `token.signingKeyId` and for the `authorizationServer` entry of the key chain defaults. A `token.signingKeyId` of another usage type that the stored issuance configuration already has gets only a warning, so an unchanged folder still imports; a missing key chain is still reported. A key chain file of the same bundle or folder sets the usage type only if the import writes it ([plan actions](../reference/config-bundle-format.md#import-modes-and-plan-actions)).
- A configuration stored before 10.0, which can only name another usage type, fails the token requests of that authorization server with `500` while the backend log names the key chain. Remove the value or choose an authorization server key chain.

If a key chain with ID `authorization-server` and another usage type exists, EUDIPLO cannot create its key chain; token requests then fail and the log says so until you create an authorization server key chain. The same holds when the tenant's default KMS provider is a `csc` provider that another tenant has key chains on ([one key, one tenant](../operate/kms.md#keys-of-a-provider-that-tenants-share)).

The JWKS publishes the active key and, for one access token lifetime of that authorization server after a [rotation](#rotate-keys), the previous key. To replace the key, rotate the key chain with `POST /api/key-chain/{id}/rotate`, or create another authorization server key chain and choose it; tokens signed with the old key fail once it has left the JWKS.

## Delete a key chain

`DELETE /api/key-chain/{id}` answers `204` and, where the KMS provider supports it, also deletes the key in the KMS. It answers `409` while a configuration of the tenant names the key chain, because that configuration could no longer sign or publish the key chain's certificate. These fields count:

- an entry of the tenant's key chain defaults, `access` ([Default access key chain](#default-access-key-chain)) or `authorizationServer` ([Authorization server key chain](#authorization-server-key-chain)),
- `token.signingKeyId` of each authorization server, `signedMetadata.keyChainId` and `authenticSources[].keyChainId` of the issuance configuration,
- `keyChainId` of a credential configuration,
- `accessKeyChainId` of a presentation configuration,
- `keyChainId` of a status list,
- `keyChainId` of a [trust list](trust-lists.md), which the key chain signs, and `issuerKeyChainId` or `revocationKeyChainId` of its internal entities. Deleting the signing key chain would also delete the trust list.

A configuration that leaves the field out uses the tenant's default key chain of the usage type and does not count, so a default key chain picked by rule can be deleted; such configurations then use another key chain of that usage type, or fail until one exists. Authorization servers use another authorization server key chain, or a new `authorization-server` key chain if none is left ([Authorization server key chain](#authorization-server-key-chain)). Trust lists are the exception: a trust list created without `keyChainId` stores the trust list key chain picked at creation, so that key chain counts until the trust list is deleted, also when a bundle rewrites the trust list without `keyChainId`.

The response names the configurations in `message` and lists them in `references`. An entry of the key chain defaults is a reference of kind `KeyChainDefaults`, without ID. Configurations the caller's roles cannot read are only counted, without ID and description: the issuance configuration, credential configs and status lists need `issuance:read`, presentation configs `presentation:read`, and trust lists either of them, or a role that includes it.

```json
{
    "statusCode": 409,
    "timestamp": "2026-10-17T12:00:00.000Z",
    "path": "/api/key-chain/pid-signing",
    "errorCode": "KEY_CHAIN_IN_USE",
    "message": "Key chain \"pid-signing\" is still used by the issuance configuration and 1 credential config (\"pid\"). Remove these references before deleting the key chain.",
    "references": [
        { "kind": "IssuanceConfig" },
        { "kind": "CredentialConfig", "id": "pid", "description": "Personal ID" }
    ]
}
```

Point the configurations to another key chain, or remove the field, then delete the key chain. In the Web Client, deleting a key chain from the key list or its page shows this message; the tenant's default access key chain is refused before any request, with a note to stop using it as default first. An unknown ID answers `404`. Sessions that are already running are not checked; an OpenID4VP request whose key chain is deleted before the wallet fetches it cannot be used ([Default access key chain](#default-access-key-chain)).

A [configuration bundle](../operate/configuration-as-code.md#plan-and-import) or a [config folder](../operate/configuration-as-code.md#provision-tenants-from-a-folder) imported in `replace` mode deletes a key chain that it created and no longer contains. Its plan is blocked with `KEY_CHAIN_IN_USE` on that key chain while a configuration that survives the import names it by the rules above: a stored configuration the import neither deletes nor rewrites, or a document of the bundle with its new content. A top-level field that a document leaves out, such as `keyChainId`, [keeps its stored value](../reference/config-bundle-format.md#import-modes-and-plan-actions) and still counts: name another key chain, or set the field to `null` where the format allows it, such as `accessKeyChainId`. A document of the bundle that names the key chain is also blocked with `MISSING_RESOURCE_REFERENCE`. Keep the key chain in the bundle, or remove the references, then plan again.

## Certificates

Certificates always belong to a key chain. Which one a wallet or verifier has to trust depends on its use:

| Certificate                 | Who checks it                                                                 | Typical source                                                                                  |
| --------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Access certificate          | Wallets, when they receive a presentation request or signed issuer metadata    | Self-signed for development; registrar or ecosystem operator for production ([wallet requirements](wallet-registrars.md)). HAIP wallets reject signed issuer metadata with a self-signed certificate ([Signed metadata](../issuance/issuance-configuration.md#signed-metadata)) |
| Attestation certificate     | Wallets and verifiers, through the `x5c` chain in each credential and a trust list | Internal or external CA chain; your issuer PKI                                              |
| Status list certificate     | Verifiers, as the revocation certificate of your trust list entry             | Internal or external CA chain; standalone                                                       |
| Trust list certificate      | Consumers of your trust list, who pin it as `verifierX509Der`                  | Standalone or internal chain                                                                    |

A presentation configuration uses the access key chain in `accessKeyChainId`, or the default access key chain when it is not set. Registration certificates are JWTs issued by a registrar, not key chains; see [Registration Certificates](registration-certificates.md).

### Certificate profile

Certificates that EUDIPLO creates follow the X.509 profiles of ISO/IEC 18013-5 Annex B for mdoc issuers, apart from the deviations listed below:

- A root CA that EUDIPLO creates, for an internal chain or an external CA chain imported without `crt`, follows the IACA profile for every usage type: a random serial number, key usage `keyCertSign` and `cRLSign` only, `CA=true` with path length 0, and an IssuerAlternativeName with `PUBLIC_URL`.
- The signing certificates of `attestation` key chains follow the document signer profile: the critical extended key usage `1.0.18013.5.1.2` (mDL document signer) and an IssuerAlternativeName. Under a CA, the IssuerAlternativeName is copied from the CA certificate, or is `PUBLIC_URL` when the CA certificate has none or one that is not a valid GeneralNames value, and the subject takes country (`C`) and state (`ST`) from the CA certificate, if it names them ([Certificate subject](#certificate-subject)). A self-signed attestation certificate gets the same extensions, but verifiers expect a document signer issued by a CA (IACA).
- A document signer issued by a CA whose CRL EUDIPLO publishes names that CRL in a non-critical CRLDistributionPoints extension: `<PUBLIC_URL>/issuers/<tenant>/key-chains/<key chain ID>/crl` (see [CRL of an internal CA](#crl-of-an-internal-ca)).
- Signing certificates of the other usage types carry no extended key usage and no CRL distribution point.
- Signing certificates mark their basic constraints (`CA=false`) non-critical: ISO/IEC 18013-5 Tables B.3 and B.9 allow extensions they do not list only as non-critical.

An attestation key chain signs SD-JWT VCs with the same certificate. SD-JWT VC defines no extended key usage, but a verifier that applies RFC 5280 strictly (a certificate with this extension may be used only for the purposes it lists) rejects these SD-JWT VCs; make sure your SD-JWT VC verifiers accept the extended key usage, or import an attestation certificate of your own PKI. A status list signed with an attestation key chain ([which ones](../issuance/revocation.md#manage-status-lists)) carries the extended key usage too; use a `statusList` key chain if your verifiers check the extended key usage of status list certificates.

Deviations from Annex B:

- No CRLDistributionPoints extension in the root CA certificate, in self-signed attestation certificates and in document signers under a CA whose CRL EUDIPLO does not publish.
- Annex B allows document signer certificates at most 457 days of validity. EUDIPLO does not enforce it; keep `certValidityDays` of attestation key chains at 457 or less.

Existing key chains get the profile with their next signing certificate: when they rotate, or when an import makes EUDIPLO create the signing certificate (a key without `crt`, or an external CA chain). Existing root CA certificates are kept.

### Certificate subject

The subject of a certificate EUDIPLO creates holds a country, optionally an organization, and the tenant's name as common name (`<tenant name> Root CA` for a root CA). Set the first two for the instance:

```bash
CERTIFICATE_SUBJECT_COUNTRY=AT
CERTIFICATE_SUBJECT_ORGANIZATION=Example Agency
```

The country defaults to `DE`, and without `CERTIFICATE_SUBJECT_ORGANIZATION` the subject names no organization. Under a CA, the signing certificate of an `attestation` key chain takes country and state from the CA certificate, because ISO/IEC 18013-5 requires them to match; if the CA names no country, it gets the configured one. The `issuing_country` of an mDL must match this country too.

The settings apply to certificates created afterwards; existing ones keep their subject. A rotated signing certificate gets the new values, but a rotation never replaces the root CA, so under an existing internal CA a document signer keeps the CA's country. For a CA with the new country, create a new key chain and publish its CA in your trust list before you switch to it.

Both settings apply to all tenants. For a tenant that needs its own country or organization, or other attributes, have a certificate issued for a [CSR](#request-a-certificate-with-a-csr) or [import a key with its certificate](#import-a-key-and-certificate). An imported CA only sets the country and state of the `attestation` signing certificates that EUDIPLO creates under it.

### CRL of an internal CA

EUDIPLO publishes the CRL of the CA of an `attestation` key chain when it holds the CA key and is the CA's issuing authority: the CA certificate names `PUBLIC_URL` as a URI of its IssuerAlternativeName. Every CA EUDIPLO creates does. For an imported CA, EUDIPLO publishes no CRL unless you gave its certificate that IssuerAlternativeName: a CA that also issues elsewhere has a CRL of its own, which an empty one from EUDIPLO must not stand in for.

`GET /issuers/<tenant>/key-chains/<key chain ID>/crl` serves it without authentication, as `application/pkix-crl` (DER), in the CRL profile of ISO/IEC 18013-5 Annex B: version 2, signed by the CA key with ECDSA, with `nextUpdate`, a non-critical authority key identifier and CRL number, and no other extension. EUDIPLO revokes no certificate, so the CRL lists none. `thisUpdate` is the start of the current UTC day, `nextUpdate` seven days later, and the CRL number is `thisUpdate` in seconds, so every instance publishes the same number for a day. Each instance signs the day's CRL once and serves it from memory; responses may be cached for an hour. Other key chains answer `404`, and so does a key chain after `PUBLIC_URL` changed, as its CA then no longer names it: certificates issued before name a CRL that no longer resolves until the key chain [rotates](#rotate-keys) under a CA that names the new `PUBLIC_URL`. The distribution point uses the scheme of `PUBLIC_URL`, usually `https`; verifiers that fetch CRLs over plain `http` only cannot use it.

The document signers name this URL from their next signing certificate on, so verifiers of mDOCs must be able to reach `PUBLIC_URL`. Attestation key chains sign SD-JWT VCs, and status lists where no status list key chain does, with the same certificate, so their verifiers get the distribution point too. Before a key chain signs, EUDIPLO does not fetch this CRL: it lists nothing, so the [revocation check](#revocation-check) of a certificate that names only its own key chain's CRL passes without a request. As verifier, EUDIPLO fetches it like any other CRL, at the `PUBLIC_URL` the certificate names; if it cannot reach `PUBLIC_URL` (for example from inside its container), `statusCheckMode: strict` rejects presentations of these credentials with `trust_list_unavailable`. Its own `PUBLIC_URL` and `INTERNAL_URL` are exempt from the outbound URL policy for that, and outside `NODE_ENV=production` their TLS certificate is not checked, as for trust lists and status lists on these origins (the CRL's signature is checked either way).

### Default access key chain

Presentation requests (OID4VP and ISO 18013-7) of a configuration without `accessKeyChainId` and signed issuer metadata use the tenant's default access key chain. A presentation configuration's `accessKeyChainId` always takes precedence, and for the issuer metadata `signedMetadata.keyChainId` of the [issuance configuration](../issuance/issuance-configuration.md#signed-metadata) does.

To choose the default, set `access` of the tenant's key chain defaults:

- In the Web Client, select the star (**Use as default access key chain**) on an access key chain in the key list or on its page. The list marks the default with **Default**, or with **Default by rule** while none is set. Select the star again to remove the setting.
- Through the API, `PUT /api/key-chain/access/default` with `{"defaultAccessKeyChainId": "<id>"}`, or `null` to remove it; `GET` returns the setting and the key chain in use (`keyChainId`). `PUT` needs `keys:manage`; `GET` also accepts `issuance:read` and `presentation:read`.
- In a [config folder or bundle](../operate/configuration-as-code.md), as `access` in `key-chain-defaults.json` next to `info.json` (resource `KeyChainDefaults/defaults`, [format](../reference/config-bundle-format.md#resource-types-and-versions)), for example `{ "access": "registrar-access" }`. The file may name a key chain of the same folder. A file without `access` removes the setting, and a `replace` import without the file deletes defaults it applied before. If it names no access key chain of the tenant, the plan is blocked with `MISSING_RESOURCE_REFERENCE` or `KEY_CHAIN_USAGE_MISMATCH`: a bundle import is refused, and at startup the import of that tenant's folder fails while the log names the key chain; the stored setting stays. While the file is file-managed, the API and the Web Client cannot change the setting: [detach](../operate/configuration-as-code.md#configuration-model) `KeyChainDefaults/defaults` first. Startup imports then skip the file until you reset it to the file version. The tenant settings in `info.json` stay file-managed.

The key chain must belong to the tenant and have usage type `access`, else the request answers `400`. While it is the default, deleting it is refused with `KEY_CHAIN_IN_USE` ([Delete a key chain](#delete-a-key-chain)). If it is gone anyway, requests that need the default fail instead of falling back to another certificate; the backend log names the key chain, `GET /api/key-chain/access/default` returns the setting without `keyChainId`, and the Web Client's key list shows a warning with **Remove default**.

Without the setting, EUDIPLO picks one of the tenant's access key chains in this order:

1. A certificate that is valid now before an expired or not yet valid one, which could not sign.
2. The kind of the active certificate: one issued by another CA, such as a registrar certificate or that of an imported key, before an internal chain (an External CA chain included), before a self-signed certificate.
3. The key chain created first.

A new access key chain therefore only becomes the default when its certificate is of a better kind, or when the certificate of the current default is no longer valid. To use a particular key chain, set the default access key chain, or `accessKeyChainId` for one presentation configuration.

An OpenID4VP request keeps the access key chain chosen when it was created: the request object a wallet fetches later is signed with the key chain its `client_id` was derived from, even when the default or the configuration's `accessKeyChainId` has changed in between. If that key chain is deleted or rotated before the wallet fetches the request, the wallet cannot use the request; create a new one.

### Revocation check

Before a key chain signs, EUDIPLO checks that its leaf certificate is within its validity period and, if the certificate names a CRL distribution point, that the CRL does not list it. A key chain whose certificate is expired or revoked does not sign, and the requests that need it fail.

CRLs are usually served over plain HTTP, so a CRL only counts if it names the leaf's issuer and is signed by the issuing CA certificate. EUDIPLO looks for that certificate in the key chain: the certificates after the leaf in `crt` of an import or in `activeCertificate` of `PUT /api/key-chain/{id}`, or the root CA certificate of an internal or external CA chain. A delta CRL, a CRL whose issuing distribution point does not cover the certificate and a CRL with a critical CRL or CRL entry extension EUDIPLO cannot process do not count either (RFC 5280, sections 5.2 and 5.3; see [CRLs with an issuing distribution point](#crls-with-an-issuing-distribution-point)), and of the CRL URLs of a certificate's distribution points only the first three are tried. If the issuing CA certificate is not there, or no CRL can be fetched or passes these checks, EUDIPLO logs a warning and keeps signing. Self-signed certificates are not checked against a CRL, because no CA can revoke them. Of the certificates EUDIPLO creates, only document signers under a CA whose CRL EUDIPLO publishes name a CRL distribution point, its [own CRL](#crl-of-an-internal-ca).

A CRL distribution point whose `reasons` field leaves out a revocation reason, such as one for key compromise only, has a CRL that lists a certificate only if it was revoked for one of those reasons (RFC 5280, section 6.3.3). EUDIPLO tries the URLs of such points after those of the points that cover every reason. A certificate such a CRL lists counts as revoked. A certificate it does not list may still be revoked for another reason, so if no CRL for every reason could be checked, the certificate is treated like one whose CRL cannot be fetched: EUDIPLO logs `No CRL for every revocation reason could be checked for <subject>` and keeps signing. EUDIPLO does not combine such CRLs to cover every reason.

A fetched CRL is kept until its `nextUpdate`, at most 24 hours (1 hour without `nextUpdate`). The cache is shared by all tenants and bounded: at most 256 CRLs and 64 MiB of encoded CRLs, the least recently used going first, and a CRL is downloaded at most 20 MiB large. A tenant whose certificates name many or large CRLs therefore makes EUDIPLO fetch CRLs again more often, but cannot fill the backend's memory. A certificate that a CRL signed by its CA lists counts as revoked, however old the CRL. A certificate it does not list counts as not revoked only if the CRL is current: its `nextUpdate` has not passed, and it was not issued before a CRL the backend process already accepted from the same URL since it started. So a CRL fetched again over plain HTTP cannot be replaced by an older one from before a revocation while the process remembers the newer one. A CRL that is not current is never cached.

#### CRLs with an issuing distribution point

A CA can split its revocation information over several CRLs and mark each with an issuing distribution point that says which certificates it covers (RFC 5280, section 5.2.5). EUDIPLO uses such a CRL for a certificate only if its issuing distribution point covers that certificate (RFC 5280, section 6.3.3):

- it names a distribution point, with a URI that is the URL EUDIPLO fetched it from, compared after normalization (scheme and host ignoring case, default port and dot segments removed, RFC 5280, section 7.4);
- it does not cover only CA certificates while the certificate is an end-entity certificate, or only end-entity certificates while the certificate is a CA certificate;
- it does not cover only attribute certificates or only some revocation reasons, and it is not an indirect CRL.

A distribution point named relative to the CRL issuer is not supported. RFC 5280 also allows a CRL whose issuing distribution point names no distribution point, or another distribution point of the certificate; EUDIPLO refuses these, because it caches CRLs and checks them for replay per URL, and such a CRL served at a URL over plain HTTP could otherwise displace the CRL published there. A CRL that fails one of these checks is treated like one that does not verify, and the log names the reason. A CRL that fails them for every certificate, such as an indirect CRL, is not cached, and neither is one fetched for a certificate it does not cover; a cached CRL stays cached for the certificates it covers. A CA such as the EUDI Hub that publishes one CRL per CA for its end-entity certificates, at the URL its certificates name, meets them.
