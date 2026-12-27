---
title: Key Management (KMS)
---

# Key Management (KMS)

Choose where the private keys of signing key chains live and configure the
provider in `kms.json`. By default every key is created by the `db` provider and
stored encrypted in the database (see [Encryption keys](encryption-keys.md)).
Every field of `kms.json` is listed in the [KMS config reference](../reference/kms-config.md).

## Choose a provider

| `type`    | Private key lives in                          | Create | Import | Delete | Use it for                                           |
| --------- | --------------------------------------------- | ------ | ------ | ------ | ---------------------------------------------------- |
| `db`      | The EUDIPLO database, encrypted               | yes    | yes    | yes    | Development, small installations                     |
| `vault`   | HashiCorp Vault Transit engine                | yes    | yes    | yes    | Self-hosted production                               |
| `aws-kms` | AWS KMS (`ECC_NIST_P256`, `ECC_NIST_P384` or `ECC_NIST_P521`, `SIGN_VERIFY`) | yes | no | yes (7-day deletion window) | Production on AWS          |
| `pkcs11`  | A hardware security module via PKCS#11        | yes    | no     | yes    | HSMs (SoftHSM, YubiHSM, CloudHSM, …)                 |
| `http`    | Your own remote signing service               | yes    | if `canImport` | yes | Custom key management                         |
| `csc`     | A Cloud Signature Consortium (CSC v2) service | yes    | no     | no     | Qualified remote signing                             |

The provider of a key chain signs SD-JWT VCs, the `IssuerAuth` of mDOCs (one
signing call per mDOC), status lists and certificates. The provider of an
`access` key chain also signs the `ReaderAuth` of
[ISO 18013-7 requests](../presentation/configure-verification.md#reader-authentication-iso-18013-7),
one signing call per request. Encryption keys for credential and response encryption always use the `db`
provider. Keys that cannot be imported must be created in the provider, so plan
the provider before you create key chains.

## Signing algorithms

A signing key chain uses one ECDSA algorithm, which also fixes its curve:
`ES256` (P-256), `ES384` (P-384) or `ES512` (P-521). It is chosen when the key
chain is created (`alg`) or, for an imported key, taken from the key's curve.
Rotation keeps it, and every signature of the key chain (credentials, status
lists, trust lists, tokens, request objects, certificates) uses it.

`ES256` is the default and the only algorithm wallets have to support (HAIP).
Choose `ES384` or `ES512` only when the wallets and relying parties you serve
accept it. This matters most for `access` key chains: they sign OID4VP
request objects and signed issuer metadata, which every wallet must validate,
and EUDIPLO does not ask the wallet which algorithms it supports. Keep access
key chains on `ES256` unless you know every wallet accepts the other algorithm.

What a provider offers for new and imported key chains is set per provider in
`kms.json`:

- `algorithms` lists the algorithms new and imported key chains may use.
  Without it, `db`, `vault` and `aws-kms` offer all three; `pkcs11`, `http` and `csc` offer only
  their `defaultAlgorithm`, because their backends may not support every curve.
  List the curves your token, service or CSC credential supports.
- `defaultAlgorithm` is used when a key chain is created without `alg`. It must
  be in `algorithms`; without it, `ES256` is used if allowed, otherwise the
  first entry of `algorithms`.

```json title="kms.json"
{
    "providers": [
        { "id": "db", "type": "db", "algorithms": ["ES256", "ES384"] },
        {
            "id": "hsm",
            "type": "pkcs11",
            "library": "${PKCS11_LIBRARY}",
            "slot": "${PKCS11_SLOT}",
            "pin": "${PKCS11_PIN}",
            "algorithms": ["ES256", "ES384"],
            "defaultAlgorithm": "ES384"
        }
    ]
}
```

The list also limits every import: `POST /api/key-chain/import`, key-chain
files in the config folder and `KeyChain` documents in a configuration bundle
(private keys, internal chains with private keys, which go into the `db`
provider, and external key references), including an import that replaces an
existing key chain. `POST /api/key-chain/import` refuses a key outside it with
400. A bundle plan checks against the KMS configuration in place and reports
such a key as the blocking issue `UNSUPPORTED_KEY_ALGORITHM`, so the apply
answers 400 `CONFIG_APPLY_BLOCKED` and applies nothing. If the bundle also
contains a `KmsConfig`, the plan only warns with `KMS_PREFLIGHT_DEFERRED`; the
apply checks the key against the new configuration and, when the key is
outside its list, stops at that key chain with `CONFIG_APPLY_FAILED` while
earlier steps, such as the new `KmsConfig`, stay applied
([recovery](./configuration-as-code.md#plans-locks-and-recovery)). An existing key chain
keeps signing and rotating with its algorithm after you remove it from
`algorithms`.
`GET /api/key-chain/providers` returns each provider's offer as
`capabilities.supportedAlgs` and `capabilities.defaultAlg`.

## Configure `kms.json`

The global file is `<CONFIG_FOLDER>/kms.json` (`/app/config/config/kms.json` in
the image, `config/kms.json` in CLI projects). It is read at startup:

```json title="kms.json"
{
    "defaultProvider": "vault",
    "providers": [
        { "id": "db", "type": "db" },
        {
            "id": "vault",
            "type": "vault",
            "description": "Production Vault",
            "vaultUrl": "${VAULT_ADDR}",
            "vaultToken": "${VAULT_TOKEN}"
        }
    ]
}
```

Without the file, only the `db` provider exists. `defaultProvider` (default
`db`) must match a provider `id`; provider IDs must be unique. Write values
as `${VAR}` placeholders and set the variables in the backend's environment.
A whole `${VAR}` in a credential, such as `vaultToken` above, is the
[secret reference](secret-references.md#reference-syntax) `${env:VAR}`: it is
read when the provider is used, so an unset variable fails the key operation.
In any other setting, such as `vaultUrl`, an unset variable stops the
startup, and so does a variable the file may not use
([variables a file can use](../reference/config-bundle-format.md#variables-a-file-can-use)).
The schema is strict, so unknown fields are rejected.

`eudiplo init` and `eudiplo demo` write it as a `KmsConfig` document with this
content in `spec` ([file forms](../reference/kms-config.md)).

**Checkpoint:** `GET /api/key-chain/providers` lists the providers the
tenant may use and the default; `GET /api/key-chain/providers/health` reports `ok` for each, and
`eudiplo doctor` includes the same check. If the check of a provider of the
global `kms.json` fails, for example because the KMS does not answer, the
response says only that it failed, because roles that only read configuration can
call it; the reason is in the backend's log, in the warning
`Health check of KMS provider '<id>' failed`. For a tenant's own provider the
response names the reason of a failed check. A provider whose credentials
cannot be read shows a text of its own
([secret references](#secret-references-in-a-tenant-kmsjson)).

### Assign providers to tenants

The global `kms.json` is your KMS catalogue: by default every tenant may use
each of its providers. To give a provider, such as an HSM or the AWS identity
of the instance, to some tenants only, list their IDs in `tenants`:

```json title="kms.json"
{
    "providers": [
        { "id": "db", "type": "db" },
        {
            "id": "hsm",
            "type": "pkcs11",
            "library": "/usr/lib/softhsm/libsofthsm2.so",
            "slot": "${PKCS11_SLOT}",
            "pin": "${PKCS11_PIN}",
            "tenants": ["acme", "globex"]
        }
    ]
}
```

A tenant that `tenants` does not list does not see the provider: not in
`GET /api/key-chain/providers` and `…/providers/health` (so not in
`eudiplo doctor` either), not in `effectiveConfig` of
`GET /api/key-chain/providers/config`, and not for its key operations. Creating
or importing a key chain on it, also from a configuration bundle, fails as on
an unknown provider (`400`, same message), so a tenant does not learn which
providers other tenants have. No response to a tenant contains
`tenants`. Calls without a tenant, such as the startup, see every provider.
Without `tenants`, every tenant may use the provider, so a `kms.json` of 10.x
keeps working as before.

- `tenants` is a non-empty list of tenant IDs (lowercase letters, digits, `-`
  and `_`, as `POST /api/tenant` requires). A tenant created before 10.0 whose
  ID does not match cannot be listed, so it only gets providers without
  `tenants`.
- A `db` provider takes no `tenants`: its keys are stored with their key chain.
- The default provider, `defaultProvider` or else the provider with the ID
  `db`, must be usable by every tenant. A global file whose default provider
  has `tenants` stops the startup with a message that names the provider.
- Only the global file sets `tenants`. `PUT /api/key-chain/providers/config`
  and a configuration bundle with a `KmsConfig` document that sets it are
  refused with `400` (`KMS_SETTING_REFUSED` in a plan).
- A tenant's own provider may have the `id` of a provider the tenant is not
  assigned to, but not of one it is assigned to
  ([per-tenant providers](#per-tenant-providers)).

The file is read at startup, so a change to `tenants` applies after a
restart. When you remove a tenant from `tenants` while it has key chains on
the provider, nothing is deleted: the startup logs each such key chain as a
warning, and its key operations, such as signing or a certificate signing
request, fail with `400` and a message that names the provider and says the
tenant is not assigned to it. Add the tenant again to use them, or delete the
key chains. `eudiplo config validate tenants` checks `tenants` in the global
file (a non-empty list of tenant IDs, none on a `db` or the default
provider), refuses it in a tenant `kms.json`, and warns about an ID that has
no tenant folder in the validated folder.

## Provider notes

**Vault.** Only `vaultUrl` and `vaultToken` are supported; there is no AppRole
login. Keys are created in the Transit engine mounted at `transit`, which the
backend enables if it is missing; the mount path is not configurable. Give the
token permissions on `transit/*` and `create` and `update` on
`sys/mounts/transit`: the backend asks Vault to mount the engine before the
first key it creates after each start, and fails on a refusal even when the
engine is already mounted. Since 9.0, Vault holds signing keys only through `kms.json`; the old
`KM_TYPE`, `VAULT_NAMESPACE` and `VAULT_MOUNT_PATH` variables have no effect.
The encryption key for data at rest is a separate setting
([Encryption keys](encryption-keys.md#vault)).

**AWS KMS.** Omit `accessKeyId` and `secretAccessKey` to use the AWS SDK
default credential chain (IAM role, IRSA); only a provider of the global
`kms.json` can do this ([files and AWS credentials only in the catalogue](#files-and-aws-credentials-only-in-the-catalogue)). The backend calls `CreateKey` (with a
tag, so `kms:TagResource` is needed as well), `GetPublicKey`, `Sign`,
`ScheduleKeyDeletion` and, for the health check, `ListKeys`. `Sign` receives
the SHA-256, SHA-384 or SHA-512 digest of the data (`MessageType: DIGEST`),
because a `RAW` message is limited to 4096 bytes. A key policy or IAM
condition that allows only `RAW` for `kms:MessageType` denies signing.

**PKCS#11.** Only the global `kms.json` holds `pkcs11` providers; assign one
to the tenants that need it with `tenants`
([files and AWS credentials only in the catalogue](#files-and-aws-credentials-only-in-the-catalogue)).
The vendor's PKCS#11 library must be available in the backend
container. The backend's non-root user must be able to read it, and
for a software HSM such as SoftHSM also write its token folder
([Non-root user](docker-compose.md#non-root-user)); `slot` is the slot index or the token label. `readOnly: true` opens a
read-only session, which cannot create or delete keys. Keys are created with
`CKM_EC_KEY_PAIR_GEN` on the curve of the key chain's algorithm and sign with
`CKM_ECDSA` over the matching SHA-2 digest.

**CSC.** A CSC credential holds one key on one curve, so set `algorithms` to
the algorithm of that curve, for example `["ES384"]` for a P-384 credential.
Creating a key chain with another algorithm fails. Without `hashAlgorithmOid`
and `signAlgorithmOid`, the OIDs follow the algorithm (SHA-256/384/512 and
ecdsa-with-SHA256/384/512).

A CSC provider creates no key: every key chain on it gets the provider's
credential (`credentialId`, else the first one the service lists) and so the
same key. Give each tenant a CSC provider with a credential of its own, with
`tenants` set to that tenant
([one key, one tenant](#keys-of-a-provider-that-tenants-share)). The default
provider takes no `tenants`, so do not make a CSC provider the
`defaultProvider` of an instance with more than one tenant.

**HTTP.** EUDIPLO calls your service for key generation, signing, deletion and
health. Authenticate it with `auth` of type `bearer`, `oauth2-client-credentials`
or `mtls` (only in the global `kms.json`, [see below](#files-and-aws-credentials-only-in-the-catalogue)). A service without authentication (`none`) serves everyone who
reaches its address; [tenants are kept from the addresses of your
network](#servers-in-a-tenant-kmsjson) only while
`OUTBOUND_URL_ALLOW_PRIVATE_NETWORK` is off and
`OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS` does not cover the service. The endpoints your service must
implement are specified in the
[reference](../reference/kms-config.md#http-provider-api).

## When signing fails

A provider that does not answer or refuses a signing call (an HSM or CSC
service that is down, an expired token, a CSC `signHash` error) fails the
credential request. Nothing is issued, and the request can be sent again
once the provider is back. This applies to SD-JWT VCs and mDOCs alike.

- **The wallet** receives HTTP `500` with `"error": "server_error"` and the
  fixed `error_description` "The credential could not be signed. Request a
  new nonce and send the request again." It names neither the provider nor
  its error. The nonce of the failed request is used up: the wallet fetches
  a new one from the nonce endpoint, builds new proofs and sends the request
  again with the same access token.
- **A batch request** (several proofs) is issued whole or not at all. When
  the second of three signing calls fails, the first credential is discarded
  and the retry signs all three again.
- **A deferred transaction** stays `pending` when its credential cannot be
  signed. `complete` and the completing `approve` answer `503`, and an
  approval is withdrawn; call `complete` or `approve` again. The wallet keeps
  receiving `202` until then ([Deferred issuance](../issuance/deferred-issuance.md)).
- **The status entry** allocated for a credential that was not issued is
  released: it is not listed, revoked or exported as a credential. Its index
  is retired and never given to another credential, also when the provider
  signed and only its answer was lost; it still counts in `usedEntries` of
  its status list. If the release itself fails (a database error), the
  entry stays allocated and the log names the session and the number of
  entries.
- **With `activeCredentials`**, the subject's previous credentials are
  revoked when the new entry is allocated, before signing. A failed signing
  does not undo that: the subject holds no valid credential until the
  wallet's retry succeeds.
- **The [event register](../reference/event-register.md)** records the
  attempt: `credential.prepared` with the status entry (`uri`, `index`) it
  was given, then `credential.signed` with `outcome: "failure"`, and
  `issuance.rejected` with the wallet's error. A successful retry adds a new
  `credential.prepared`, a `credential.signed` with `outcome: "success"` and
  `credential.delivered`. At the credential endpoint, a `credential.signed`
  success without a `credential.delivered` of the same digest was not
  delivered: a credential of a failed batch, or of a request that failed
  after signing. A deferred credential is recorded as delivered with
  `deferred.delivered` once the wallet fetches it.
- **The log** holds the provider's error with the message "The credential
  could not be signed".

## Create a key in a provider

Choose the provider per key chain with `kmsProvider`; without it the
`defaultProvider` is used:

```bash
curl -X POST https://eudiplo.example.com/api/key-chain \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "usageType": "attestation",
    "type": "standalone",
    "kmsProvider": "vault",
    "alg": "ES256",
    "description": "Credential signing key"
  }'
```

`usageType` is one of the [usage types](../trust/keys-and-certificates.md#usage-types)
of a signing key chain; `type` is `standalone` or `internalChain`; `alg` is one
of the provider's [signing algorithms](#signing-algorithms) and defaults to its
`defaultAlgorithm`. Certificates,
rotation and key import are covered in [Keys and certificates](../trust/keys-and-certificates.md).
A key chain stays with its provider; to move it, create a new key chain in the
target provider and switch the configurations that reference it. Only the
operator can point a tenant's key chains at another provider that reaches the
same keys: [moving key chains to a provider with another
`id`](#moving-key-chains-to-a-provider-with-another-id).

## Per-tenant providers

A tenant can add providers of its own to the providers of the global file
[assigned to it](#assign-providers-to-tenants). They are stored in the
database, with their credentials encrypted at rest, so every backend replica
uses the same providers and no writable `CONFIG_FOLDER` is needed. The tenant
uses both sets together, and its `defaultProvider` wins. Two rules keep the
sets apart:

- **No provider of the tenant takes the `id` of a global provider the tenant
  can use.** Key chains name their provider by `id`, so the tenant's keys must
  never be looked up in another provider. `PUT /api/key-chain/providers/config`
  answers `400`, and the plan of a configuration bundle, also a `kms.json` of
  the tenant's folder, is blocked (`KMS_PROVIDER_ID_TAKEN`). A tenant `db`
  provider may have the `id` of a global `db` provider: the keys of both are
  stored with their key chain. A provider the tenant already has under that
  `id` is kept: when you later assign a global provider with the same `id` to
  the tenant, or the tenant's 10.x `kms.json` had one (the first import of a
  folder's `kms.json` keeps it), the tenant keeps its own provider, does not
  see the global one, and the startup logs an error that names the tenant and
  the provider. Leave the tenant out of the global provider's `tenants`, or
  rename one of the two.
- **A tenant provider cannot set `tenants`.** Only the global file assigns
  providers to tenants.

A tenant's providers come from three places, all of which write the same
stored configuration:

- `PUT` and `DELETE /api/key-chain/providers/config` (below).
- A `KmsConfig` document in a [configuration bundle](configuration-as-code.md),
  for example `kms.json` in the tenant's folder
  `<CONFIG_FOLDER>/<tenant-id>/kms.json`. The startup import applies it like
  every other file of the folder and records it as file-managed. Because you
  write that file, it may hold `${VAR}` placeholders outside a credential,
  which the API refuses ([below](#placeholders-in-a-tenant-kmsjson)), but no
  provider that only the global file may hold
  ([below](#files-and-aws-credentials-only-in-the-catalogue)).
  The backend does not read the file while it runs: a change applies at the
  next startup import or a [reattach](configuration-as-code.md).
- From 10.x: a tenant `kms.json` that exists when you upgrade. The startup
  import applies it. With `CONFIG_IMPORT_MODE=disabled`, or for a tenant
  whose folder plan did not apply, for example because another file blocked
  it, the backend imports it once at startup instead, as you wrote it, and
  logs that it did. The file stays where it is: the backend never writes or
  renames it, and no longer reads it while it runs. It is imported only while
  nothing else wrote the tenant's KMS configuration, so a later `DELETE`
  sticks with `CONFIG_IMPORT_MODE=disabled`. A provider of the file that only
  the global file may hold is imported too, so nothing of the file is lost,
  but cannot be used
  ([below](#files-and-aws-credentials-only-in-the-catalogue)). A file it cannot import, for
  example one that is not JSON or no valid KMS configuration, is logged as an
  error, without its content, and tried again at the next start. Until then
  every key operation of the tenant and `GET /api/key-chain/providers/config`
  answer `400` with the reason, as when a 10.x tenant file did not load: a key
  chain on a provider of the file must not find its key in a global provider
  with the same `id`. `PUT` or `DELETE` ends the retries. A file you add later
  is imported at the next start only while nothing has written the tenant's
  KMS configuration yet; otherwise use the API or an import
  ([upgrade guide](../upgrade/10.x-to-11.0.md#operators-and-integrators-tenant-kms-providers-are-stored-in-the-database)).

When the tenant's providers change, every backend process connects anew to
them and to the global providers the tenant uses at the tenant's next key
operation. For `pkcs11`, `aws-kms` and `http` providers with mTLS, operations
that already run have one minute to finish on the earlier connections, which
are then closed (for PKCS#11: the session); one that still runs after that
fails and can be retried.

Placeholders are resolved when the providers are loaded, not when they are
stored. While a variable they name is refused or unset, the providers do not
load: the tenant's key operations and
`GET /api/key-chain/providers/config` answer `400` with the reason, and the
startup logs the tenant. Set the variable, or replace the providers with `PUT`
or remove them with `DELETE`.

Manage them through the API. The configuration contains provider
credentials and decides where the tenant's keys are held, so it has a role of
its own, `kms:manage`, which includes `keys:manage` and which `keys:export`,
`tenant:admin` and `tenants:manage` include:

| Request                                  | Effect                                                                     |
| ---------------------------------------- | -------------------------------------------------------------------------- |
| `GET /api/key-chain/providers/config`    | `tenantConfig` (the tenant's own providers or `null`) and `effectiveConfig` (the global providers the tenant uses and its own) |
| `PUT /api/key-chain/providers/config`    | Validate and store the tenant's providers, body as in `kms.json`           |
| `DELETE /api/key-chain/providers/config` | Remove the tenant's providers; only the providers of the global file assigned to the tenant apply. `409` while key chains use a provider of its own ([shared providers](#keys-of-a-provider-that-tenants-share)) |

The API never returns credentials (`vaultToken`, `secretAccessKey`, `pin`,
`auth.token`, `auth.clientSecret`, `clientSecret`, `sad` and
`authorizeAuthData[].value`); it returns `<redacted>` instead. In
`tenantConfig`, a credential stored as a
[secret reference](#secret-references-in-a-tenant-kmsjson) is returned as the
reference, one that [names a secret](#credentials-that-name-a-secret) as
written, a whole `${VAR}` as `${env:VAR}`, and a placeholder in another
setting as written. In `effectiveConfig`, the tenant's providers appear as in
`tenantConfig`, so a placeholder is never returned as the variable's value;
providers of the global file appear with their non-secret settings only.

A `PUT` replaces all of the tenant's providers. To keep a stored credential,
send `<redacted>` back unchanged: it is replaced by the stored value of the
provider with the same `id` and `type`. Any other value replaces the
credential. `<redacted>` for a credential that is not stored, for example of
a global provider copied from `effectiveConfig`, is rejected with `400`. So
are a new `${VAR}` placeholder outside a credential
([below](#placeholders-in-a-tenant-kmsjson)), a new secret reference of the
tenant's own in a credential when the caller lacks `secrets:manage`
([below](#secret-references-in-a-tenant-kmsjson)), a `pkcs11` provider, mTLS
authentication and an `aws-kms` provider without credentials
([below](#files-and-aws-credentials-only-in-the-catalogue)), a server the
outbound URL policy refuses ([below](#servers-in-a-tenant-kmsjson)), and the
`id` of a global provider the tenant uses.

A stored credential is also kept only while the settings that decide where it
is used stay the same:

| Credential | Settings that must stay the same |
| --- | --- |
| `vaultToken` (`vault`) | `vaultUrl` |
| `auth.token` (`http`) | `baseUrl` |
| `auth.clientSecret` (`http`) | `auth.tokenUrl`, `baseUrl`, `auth.scope` |
| `clientSecret` (`csc`) | `tokenUrl`, `baseUrl`, `scope` |
| `sad`, `authorizeAuthData[].value` (`csc`) | `baseUrl` |

An OAuth client secret is sent to the token endpoint only, but the access
token obtained with it is sent to `baseUrl` and allows what the scope says. A
`PUT` that changes one of these settings, or adds or removes the scope, must
send the credential again; with `<redacted>` it is rejected with `400`, so
that nobody who may edit the configuration can redirect a credential they
cannot read, or a token obtained with it. The AWS secret access key only signs
requests and is kept when `region` changes. The audit log records the servers
of the tenant's providers with every `PUT`
([audit log](logging.md#audit-log)).

An export of a [configuration bundle](configuration-as-code.md) writes the
tenant's providers as `kms.json`, each credential as a reference to one of the
tenant's own variables, such as
`${env:EUDIPLO_ACME__KMSCONFIG_KMS_PROVIDERS_0_VAULTTOKEN}`; set the variables
before the provider is used
([exported secrets](../reference/config-bundle-format.md#exported-secrets)).
A credential that names a secret is exported as written.

### Credentials that name a secret

A credential of a tenant's own provider can name a
[secret of the tenant](secrets.md) instead of holding the value:

```json
{
    "providers": [
        {
            "id": "vault",
            "type": "vault",
            "vaultUrl": "https://vault.acme.example",
            "vaultToken": { "secretRef": "vault-token" }
        }
    ]
}
```

- The secret's `uses` must list the credential's field, such as
  `KmsConfig:providers.*.vaultToken`, and its `destinations` the origin of the
  address the credential is sent to (`vaultUrl` here; see
  [use a secret in a field](secrets.md#use-a-secret-in-a-field) for each
  type). This is checked when the configuration is stored, through the API,
  a bundle or a tenant folder (a plan blocks it with `NAMED_SECRET_REFUSED`),
  and again at every key operation.
- The value is read when the provider is used, without a restart. A stored
  value that is replaced, or a source the secret is changed to, reaches the
  provider at its next key operation; a value rotated in the variable or in
  Vault within the cache time of secret references
  ([when a value is read](secret-references.md#when-a-value-is-read)). While the secret is missing or
  no longer allows the field or the address, the provider's key operations
  fail with its credential error and the backend's log names the secret,
  never its value; other providers and tenants keep working.
- `tenantConfig` returns the credential as written: it is no secret, so it is
  not `<redacted>`. A `PUT` sends it as it is, and may change the address it
  is sent to: the secret's `destinations` decide, not the rule above for
  stored credentials. For an OAuth client secret they name the token endpoint
  only. Whoever has `kms:manage` chooses the `baseUrl` that gets the access
  token, and its scope, so list `auth.clientSecret` or `clientSecret` in the
  `uses` of a secret only when everyone with that role may use the KMS account
  it belongs to.
- Naming a secret needs `kms:manage`, as every change of the tenant's
  providers does; `secrets:manage` decides which secrets may be used where,
  but cannot change which provider names one. A secret that a provider names
  cannot be deleted (`409`), and `GET /api/secrets/{id}` lists the provider
  in `usedBy`.
- The global `kms.json` cannot name a secret: the instance has no secrets of
  a tenant. The backend does not start with one.

### Placeholders in a tenant `kms.json`

A placeholder makes the backend read a variable of its own environment and
send the value to the provider the file names. A tenant's administrators can
set the tenant's KMS configuration through the API, so three rules keep them away from the
instance's environment:

- **Only the variables of every tenant file resolve.** A tenant `kms.json`
  follows the rule of every file of a tenant folder: it resolves `PUBLIC_URL`
  and the [tenant's own variables](secret-references.md#a-tenants-variables),
  such as `EUDIPLO_ACME__VAULT_URL` for `acme`, and nothing else
  ([variables a file can use](../reference/config-bundle-format.md#variables-a-file-can-use)).
  Variables of EUDIPLO itself are refused. In a credential, a whole
  `${VAR}` is no placeholder but the
  [secret reference](#secret-references-in-a-tenant-kmsjson) `${env:VAR}`,
  read when the provider is used. This applies to
  every tenant `kms.json`, whoever wrote it. A file that names another
  variable outside a credential is refused by the startup import of that
  tenant's folder and a reattach of its KMS configuration. Stored providers
  whose variable is no longer allowed, or unset, do not load: the tenant's key
  operations and `GET /api/key-chain/providers/config` answer `400` with the
  variable's name, and the backend logs the tenant at startup. Replace them
  with `PUT` or remove them with `DELETE`.
- **The API accepts no new placeholders.** `PUT /api/key-chain/providers/config`
  and the import of a configuration bundle reject a setting other than a
  credential that contains `${VAR}` with `400` (plan issue
  `KMS_PLACEHOLDER_REFUSED`), also for one of the tenant's own variables.
  Secret references are accepted, a new one of the tenant's own only from a
  caller with `secrets:manage`
  ([below](#secret-references-in-a-tenant-kmsjson)), and a whole `${VAR}` in
  a credential is stored as the reference `${env:VAR}`. Write
  placeholders to the `kms.json` of the tenant's configuration folder
  yourself, which the startup import applies, or have the tenant send the
  value. A value that the stored configuration already holds in the same field of the provider with the same `id` and
  `type` is accepted unchanged, as long as the settings that say where the
  provider's credentials are sent (`vaultUrl`, `baseUrl`, `auth.tokenUrl`,
  `tokenUrl`) stay the same, for an OAuth client secret also its scope, and its
  variable is allowed and set. This does not hold for an identifier (next
  rule).
- **No placeholder in an identifier.** `defaultProvider` and the `id` of a
  provider cannot contain a placeholder, also not for one of the tenant's own
  variables and not in a file you wrote: the API returns identifiers as they
  are. Such a file is refused, with the same effects as for a refused
  variable.

Whoever can write a tenant's `kms.json` on disk, for example through a Git
repository of tenant folders, can use every variable of that tenant.

### Secret references in a tenant `kms.json`

A credential of a provider
(`vaultToken`; `auth.token` and `auth.clientSecret` of `http`; `clientSecret`,
`sad` and `authorizeAuthData[].value` of `csc`; `secretAccessKey` of
`aws-kms`) can be a secret reference such
as `${env:EUDIPLO_ACME__VAULT_TOKEN}` or `${vault:kv/eudiplo/acme/kms#token}`
([secret references](secret-references.md)); a whole `${VAR}` there is the
reference `${env:VAR}`. Unlike a `${VAR}` placeholder in another setting,
the tenant may write one through the API, because the tenant's own
references and the bound grants of the secret policy, not the tenant, decide
what it may name:

- The tenant chooses both the reference and the server the credential goes to,
  so only references in its own namespace are accepted. Its own secrets may go
  to any server the outbound URL policy allows, which a client with
  `secrets:manage` decides (next item). Other fields of the tenant
  cannot name a secret that the `kms.json` names, so a client without
  `kms:manage` cannot have a credential sent to its own server
  ([Grants](secret-references.md#grants)). A secret of the instance or of
  another tenant is outside its namespace and is refused with `400` (plan issue
  `KMS_SETTING_REFUSED`). An operator secret it may use only for one server is
  a `bound` grant, checked against the server the credential is sent to
  (`vaultUrl`, `baseUrl`, `auth.tokenUrl`, `tokenUrl`; the region's endpoint
  for `aws-kms`), not against the provider's `id` or position, which the
  tenant chooses: a provider named like the operator's gets the secret only
  for the granted server. For an OAuth client secret that server is the token
  endpoint. The tenant chooses the `baseUrl` that gets the access token, and
  its scope, so grant such a secret only to a tenant that may use the KMS
  account it belongs to.
- Only a caller with `secrets:manage`, which `tenant:admin` includes, brings
  a reference of the tenant's own namespace into a credential through
  `PUT /api/key-chain/providers/config`. The namespace also holds secrets
  that `kms:manage` alone must not get, such as the variable a client
  secret is read from when a tenant folder or bundle is applied, and the
  request chooses the server the value is sent to. A caller without
  `secrets:manage` is answered with `400` for a new reference. It keeps a
  stored one, in the same credential of the provider with the same `id` and
  `type`, as long as the settings that say where the provider's credentials
  are sent (`vaultUrl`, `baseUrl`, `auth.tokenUrl`, `tokenUrl`) stay the
  same, for an OAuth client secret also its scope, and it can
  [name a secret of the tenant](#credentials-that-name-a-secret) whose
  `uses` and `destinations` allow the credential. A bundle sent to the API
  and the `kms.json` of a tenant folder are not affected: `tenant:admin` and
  the operator write them.
- A provider with a reference counts as shared, like one with a `${VAR}`
  placeholder: EUDIPLO keeps the tenant to its own keys on it
  ([shared providers](#keys-of-a-provider-that-tenants-share)).
- The reference is checked again each time the credential is used, so one in a
  file you wrote, or one the policy no longer grants, fails the key operation
  and nothing is sent. Through `/api/key-chain` the request is answered with
  `409` when the configuration must change (a refused or malformed reference,
  or one without a value) and with `503` while the secret source does not
  answer; the message names the provider, not the reference. For a provider of
  the global `kms.json` it is always `503` and says only that its credentials
  cannot be read. Other requests that need the key, such as saving a trust
  list or a wallet's request, fail as a server error. Deleting a key chain
  still removes it from EUDIPLO; the key then stays in the KMS, and a warning
  is logged.
- `GET /api/key-chain/providers/health` reports a provider whose credentials
  cannot be used as not `ok`, with the same kind of message. For a tenant's
  own provider it says whether the configuration must change or the secret
  source does not answer, and for a provider of the global `kms.json` only
  that its credentials cannot be read. Any other failure to start a tenant's
  own provider shows as "this provider cannot be used; the backend's log
  names the reason"; a provider of the global `kms.json` shows the same text
  as for its credentials. For these failures the health names neither the
  reference nor the policy's reason. Both are in the backend's log.
- The value is read when the provider is used and cached for 5 minutes, so a
  reference whose variable is unset or whose Vault secret is missing fails
  the key operation, not the loading of the file. When it
  changes, EUDIPLO builds the provider anew with the new value; the old one is
  closed 60 seconds later, so running operations can finish.
- `GET /api/key-chain/providers/config` shows a reference of the tenant file
  as written, and a whole `${VAR}` in a credential as the reference
  `${env:VAR}` it is read as; a literal credential, and every credential of
  the global file, stays `<redacted>`.
- The rules on placeholders in other settings, on the providers only the
  global file may hold, and the outbound URL policy still apply: a reference
  is no file of the host and no server address.

The credentials of the global `kms.json` are references too, read when the
provider is used. It may name every variable that is no setting of EUDIPLO,
the settings a global file may name
([variables a file can use](../reference/config-bundle-format.md#variables-a-file-can-use)),
and every key of a listed Vault mount
([Vault](secret-references.md#vault)), and needs no grant. It may not name a
reference of a tenant's, a variable `EUDIPLO_<TENANT>__…` or a secret below
`<mount>/eudiplo/<tenant>/`, not even of a tenant that does not exist yet: a
tenant created with that ID could name it.

### Files and AWS credentials only in the catalogue

Two kinds of settings make the backend use something of its own host or cloud
account: a path (the PKCS#11 `library`, which the backend loads as native
code, and the mTLS `certFile`, `keyFile` and `caFile` of an `http` provider,
which it reads), and an `aws-kms` provider without credentials, for which the
AWS SDK uses the credentials of the backend's environment. Only the global
`kms.json`, your KMS catalogue, holds such providers. To give one to some
tenants, list them in its [`tenants`](#assign-providers-to-tenants):

```json
{
    "providers": [
        { "id": "db", "type": "db" },
        {
            "id": "hsm",
            "type": "pkcs11",
            "library": "/usr/lib/softhsm/libsofthsm2.so",
            "slot": "0",
            "pin": "${HSM_PIN}",
            "tenants": ["acme"]
        },
        {
            "id": "aws",
            "type": "aws-kms",
            "region": "eu-central-1",
            "tenants": ["acme", "globex"]
        }
    ]
}
```

A tenant's own configuration cannot hold them, whoever writes it:

| Provider | Refused setting |
| --- | --- |
| `pkcs11` | the provider (`type`) |
| `http` with `auth.type` `mtls` | `auth.type`; use `bearer` or `oauth2-client-credentials` |
| `aws-kms` without both `accessKeyId` and `secretAccessKey` | the missing value; one of the two alone does not choose the AWS identity of the instance either |

`PUT /api/key-chain/providers/config` answers `400` with a reason that names
the provider and the setting, the plan of a configuration bundle is blocked
(`KMS_SETTING_REFUSED`), also for a `kms.json` in the tenant's folder, and
`eudiplo config validate tenants <CONFIG_FOLDER>` reports such a provider in a
tenant `kms.json` with file and path. All tenants a provider of the catalogue is assigned to act as
the same host or AWS identity; which keys of it a tenant can use is described
[below](#keys-of-a-provider-that-tenants-share).

**Tenant providers from before 11.0.** Up to 10.x a tenant `kms.json` could
hold such a provider. The one-time import of the file
([above](#per-tenant-providers)) stores it as it is, so nothing is lost, but
it is blocked:

- Key operations on it, such as signing with a key chain on it or creating a
  key chain on it, answer `400` with a reason that names the tenant, the
  provider and what you do. The tenant's other providers and the providers of
  the catalogue keep working. It is not listed in
  `GET /api/key-chain/providers` or in the provider health.
- The startup logs each such provider of each tenant as an error.
- A `PUT` may keep it unchanged, as `GET` returns it, so the tenant can still
  change its other providers, also on the **KMS Providers** page of the Web
  Client, which names such a provider; a changed one is refused. While no key
  chain uses it, it can be removed. While key chains use it, it can be
  removed only once a provider with its `id` in the global `kms.json` lists
  only this tenant in `tenants` (`409` otherwise): that provider then takes
  the key chains over. On a provider other tenants use too, a key label the
  tenant chose could be another tenant's key, so give each tenant its own.
- With `CONFIG_IMPORT_MODE` other than `disabled`, the plan of a tenant
  folder whose `kms.json` holds such a provider that is not stored yet is
  blocked, so on the first start after the upgrade nothing of that folder is
  applied. The one-time import then stores the `kms.json` as it is, and from
  the next start the unchanged provider passes the plan and the folder
  applies again. Remove the provider from the folder's `kms.json` before the
  upgrade to avoid this. The same holds for a new tenant folder with such a
  provider: its `kms.json` is stored with the provider blocked.
- It keeps its `id` from the catalogue: a provider with the same `id` that
  you assign to the tenant is not used for the tenant until the tenant's
  entry is removed, and the startup logs that.

To move such a provider into the catalogue without losing its key chains,
which name their provider by `id`:

1. Add the provider to the global `kms.json` with the **same `id`** and the
   same settings, and list only the tenant that used it in `tenants`
   (`tenants` left out or naming other tenants too is not enough while key
   chains use the tenant's entry). Two tenants with their own provider `hsm`
   cannot both move this way, since the global file holds one `hsm`: move
   one, and for the other [move its key chains to another
   `id`](#moving-key-chains-to-a-provider-with-another-id). Restart the
   backend.
2. Remove the tenant's own entry: with `PUT /api/key-chain/providers/config`
   without it (or `DELETE` when it was the only provider), on the **KMS
   Providers** page of the Web Client, or from the tenant's `kms.json` when
   the folder is imported (`CONFIG_IMPORT_MODE` other than `disabled`). The
   tenant's key chains on that `id` then use the catalogue's provider, with
   the keys they had.

#### Moving key chains to a provider with another `id`

Key chains name their provider by `id`, and the global `kms.json` holds one
provider per `id`. When the same `id` is not available, for example because
two tenants each had their own provider `hsm` before 11.0, the operator
points the tenant's key chains at a provider with another `id`. The key
chains keep their key names and certificates; nothing is created again.

1. Add a provider with a new `id`, such as `hsm-globex`, to the global
   `kms.json` with the settings that reach the same keys, the same `type`,
   and `tenants` listing only this tenant. Restart the backend.
2. With a token that has the `tenants:manage` role:

   ```http
   POST /api/tenant/globex/kms-providers/hsm/move
   Content-Type: application/json

   { "to": "hsm-globex" }
   ```

   All key chains of the tenant on `hsm` move in one transaction, or none;
   the response lists them (`{ "from": "hsm", "to": "hsm-globex",
   "keyChains": ["pid-signing", …] }`). The audit log of the tenant records
   `key_chain_provider_moved` with the source, the target and the key chain
   IDs.
3. Remove `hsm` from the tenant's configuration: `PUT /api/key-chain/providers/config`
   without it, the **KMS Providers** page, or the folder's `kms.json`. A
   `defaultProvider` that names it stays until then, since a tenant's
   configuration can only name one of its own providers as its default:
   remove it in the same `PUT`, after which the default of the global
   `kms.json` applies.

The call refuses with `400` a target that is not a provider of the global
`kms.json` assigned to this tenant alone (on a provider other tenants use
too, a key name this tenant chose could be another tenant's key), one that a
provider of the tenant's own with the same `id` hides, the source itself, and
one of another `type`; with `404` a tenant that does not exist or a source
that is not a provider of the tenant's own configuration; with `409` while
another configuration operation of the tenant is running or needs recovery.
The source may be blocked or not. Whether source and target reach the same keys cannot be
checked: you state it by making the call. A tenant administrator cannot make
it, since it decides in which HSM or account the tenant's key names are
looked up.

**Key chains of a configuration folder** still name the old `id` in their
files. Change `kmsProvider`, or `keySource.provider`, in those files in the
same step. A file that is unchanged since it was last applied is not applied
again, so the key chain stays on the target. A changed file that still names
the old provider would bind the key chain to it again, and for a
`regenerate` or `private-jwk` key source create or import the key there: the
plan refuses it with `KMS_PROVIDER_BLOCKED` while the old provider is a
blocked provider of the tenant's own, and warns with
`KEY_CHAIN_PROVIDER_CHANGED` when the document names another provider than
the stored key chain uses. A changed document that names no provider is refused the
same way while the tenant's `defaultProvider` still names the blocked source,
until step 3 removes it.

Two rules hold for every `kms.json`, the global one included:

- An mTLS file is read only if it is a regular file of at most 1 MiB.
  Otherwise the provider cannot be created and the backend does not start
  (only the global file holds mTLS authentication).
- `keysPath` and `healthPath` of an `http` provider and `apiPath` of a `csc`
  provider must be paths on the server of `baseUrl`, such as `/v1/keys`. A
  value that makes the request go to another server, such as
  `@other.example/keys`, is refused, because the provider's credentials and
  client certificate belong to `baseUrl`: the API answers `400` (plan issue
  `KMS_SETTING_REFUSED`), the startup import refuses a tenant `kms.json`
  with such a provider, and a global file stops the startup.

### Servers in a tenant `kms.json`

A tenant's administrators choose the servers of the providers in their
`kms.json`: `vaultUrl` of a `vault` provider, `baseUrl` and `auth.tokenUrl` of
an `http` provider, `baseUrl` and `tokenUrl` of a `csc` provider. These must
pass the [outbound URL policy](../concepts/security-model.md#https-and-tls),
like a webhook URL: HTTPS, a public address, and a host on
`OUTBOUND_URL_ALLOWED_HOSTS` when that is set. The address is checked again on
every connection, and a redirect is not followed. A request to such a server
must finish within 30 seconds, and its body and answer are limited to 1 MiB
each. These requests do not use the proxy in `HTTPS_PROXY`, so the backend must
reach the server directly. A tenant can therefore not
name a KMS service, a Vault or a metadata endpoint of your network as a
provider of its own, unless `OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS` or
`OUTBOUND_URL_ALLOW_PRIVATE_NETWORK` allows its address.

`PUT /api/key-chain/providers/config` and the import of a configuration bundle
answer `400` (plan issue `KMS_SETTING_REFUSED`) for a server the policy
refuses, and the startup import refuses a tenant `kms.json` with one. Stored
providers with one, for example after you changed the policy, do not load:
all key use of that tenant then answers `400`, also for key chains of other
providers such as `db`, and so does `GET /api/key-chain/providers/config`.
The backend logs the tenant at startup. Replace the providers with `PUT` or
remove them with `DELETE`.
A host name that resolves to a private address that is not allowed passes
these checks and fails when the provider is used.

With `OUTBOUND_URL_ALLOWED_HOSTS` set, add the hosts of your tenants' KMS
servers to it. Name the final address of a server: one that answers with a
redirect, such as a Vault standby node, fails. For a tenant KMS inside your
network, move the provider to the global `kms.json`, which the policy does not
apply to but which makes it a provider [every tenant
shares](#keys-of-a-provider-that-tenants-share), or list its host in
`OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS`
([services in your network](outbound-requests.md#services-in-your-network))
and set `OUTBOUND_URL_ALLOW_HTTP=true` for a server without TLS. Both settings
apply to every outbound URL of the instance, webhooks included.

### Keys of a provider that tenants share

A key chain names its key by the provider's `id` and the key's name or ID in
that provider. A provider is shared when several tenants reach its keys with
the same credentials:

- every provider of the global `kms.json`, except a `db` provider, whose keys
  are stored with their key chain. This holds also for a provider whose
  [`tenants`](#assign-providers-to-tenants) list a single tenant, since you can
  add others; a tenant it does not list cannot reach its keys at all;
- a provider of a tenant `kms.json` that takes a value from a `${VAR}`
  placeholder, or a secret reference (which may name an operator secret other
  tenants are granted too). A tenant provider cannot use the instance's AWS
  identity or mTLS files ([only the catalogue can](#files-and-aws-credentials-only-in-the-catalogue)).

Every other provider of a tenant `kms.json` is the tenant's own, also an
`http` provider without authentication. EUDIPLO does not notice two tenant
files that hold the same credentials: keep those apart yourself.

:::warning A KMS service without authentication on an allowed private address

A tenant's administrators choose the `baseUrl` of the `http` providers in
their `kms.json`. The [outbound URL policy](#servers-in-a-tenant-kmsjson)
keeps them from the addresses of your network. If you allow the service's
address with `OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS`, or all of them with
`OUTBOUND_URL_ALLOW_PRIVATE_NETWORK=true`, a KMS service there that does not
authenticate the backend serves every tenant that names its address, as that
tenant's own provider, with every key it holds. Give each such service
authentication (`bearer` or `oauth2-client-credentials`, or `mtls` for a
provider of the global `kms.json`), also one of the global `kms.json`.

:::

On a shared provider, EUDIPLO keeps a tenant to its own keys:

- **A request names only keys the tenant already holds.** A `KeyChain`
  document with an `external-reference` key source, imported through
  `POST /api/config-bundles/import`, must name keys that key chains of the
  tenant on that provider hold. For any other key the plan is blocked
  (`KMS_REFERENCE_REFUSED`), the import answers `400`, and the key signs
  nothing. To attach a key you created in the KMS yourself, put the key chain
  document into `<CONFIG_FOLDER>/<tenant-id>/key-chains/`; the startup import and a
  [reattach](./configuration-as-code.md) of that file accept any key the
  provider reaches.
- **A tenant's own provider does not give way to a shared one under its key
  chains.** While key chains of the tenant use a provider of its own, the
  provider cannot be removed or changed into a shared one. `PUT` and
  `DELETE /api/key-chain/providers/config` answer `409`, and the plan of a
  bundle, also of the tenant folder's `kms.json`, is blocked
  (`KMS_PROVIDER_IN_USE`). Delete the key chains first. Without this, the key
  names the tenant chose in its own provider would be looked up in a shared
  provider with the same `id`: a global one its own provider hid, or one you
  add later. `db` providers are not concerned,
  on either side: a key chain whose key is held in the database names no key
  of a provider. If its provider `id` later belongs to a provider that holds
  keys outside the database, the key chain signs nothing, cannot be rotated
  (`409`) and deleting it deletes no key there. The `kid` of its key is never
  looked up in that provider.
- **A provider with one key serves one tenant.** On a `csc` provider that
  tenants share, a tenant gets a new key chain only while no other tenant has
  one there: the key chain would sign with the other tenant's key and could
  carry its certificate. `POST /api/key-chain` then answers `409`; nothing
  is signed, unless two tenants ask at the same moment, and then neither
  keeps its key chain. A bundle or tenant folder that generates a key chain
  there stops at it with `CONFIG_APPLY_FAILED` (`500` from the API; the
  reason is in the log, and the plan does not report it;
  [recovery](./configuration-as-code.md#plans-locks-and-recovery)). The
  authorization server key chain EUDIPLO creates on the first token request
  is not created, so the tenant's token requests fail with `500`. The
  operator's move of a tenant's key chains to such a provider is refused
  with `400`. What counts are the key chains stored, not `tenants`: after you
  assign the provider to another tenant, that tenant gets key chains once the
  former tenant's are deleted. If tenants already share such a provider,
  none of them gets a further or regenerated key chain there; their key
  chains keep signing and rotating, and EUDIPLO logs a warning at startup
  that names the provider and the tenants. A key chain file in a tenant's
  folder that attaches the credential as an `external-reference` is not
  checked, as for the other rules here.
- **EUDIPLO chooses the names of imported keys.** A private key that a
  request imports into a shared provider, with `POST /api/key-chain/import`
  or as a `private-jwk` key source of a bundle, is stored under the name
  `<key chain id>-import-<random>`, not under the `kid` of the imported JWK.
  A standalone key chain publishes that name as its `kid`. In an internal
  chain the imported key is the CA key, and the signing key is a new key
  named `<key chain id>-active-<random>`.

On its own provider a tenant can attach every key its credentials reach. The
rules cover requests, not files: whoever writes a tenant's folder on disk can
name any key of a shared provider.
