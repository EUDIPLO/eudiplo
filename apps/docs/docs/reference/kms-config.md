---
title: KMS Config (kms.json)
---

# KMS Config (`kms.json`)

Fields of the global `<CONFIG_FOLDER>/kms.json`, of a tenant's own providers
(`<CONFIG_FOLDER>/<tenant-id>/kms.json`, which the startup import stores in
the database, a `KmsConfig` document of a bundle, and the body of
`PUT /api/key-chain/providers/config`), generated from the backend's validation
schema. How to choose and set up a provider is described in
[Key management (KMS)](../operate/kms.md).

Every object is strict: unknown fields are rejected. In the two files, string
values accept `${VAR}` placeholders (upper-case letters, digits and `_`),
resolved from the backend's environment; a file that references an unset or
empty variable is rejected. So is a file that references a variable it may not
use: a tenant file resolves only `PUBLIC_URL` and the tenant's own
variables, `EUDIPLO_<TENANT>__…`, and never in `defaultProvider` or the `id`
of a provider; neither file resolves the variables of EUDIPLO
itself, apart from a few
([variables a file can use](config-bundle-format.md#variables-a-file-can-use)).
A credential is the exception: a whole `${VAR}` there is the
[secret reference](../operate/kms.md#secret-references-in-a-tenant-kmsjson)
`${env:VAR}`, read when the provider is used, so an unset variable fails the
key operation instead. In a tenant file it names one of the tenant's own
variables, such as `${EUDIPLO_ACME__VAULT_TOKEN}`, unless a bound grant of
the secret policy allows another. `PUT /api/key-chain/providers/config`
accepts a new reference to one of the tenant's own variables or Vault
secrets only from a caller with `secrets:manage`
([secret references in a tenant `kms.json`](../operate/kms.md#secret-references-in-a-tenant-kmsjson)).
A credential of a tenant's provider can also name a secret of the tenant,
`{ "secretRef": "<id>" }`, whose `uses` and `destinations` must allow it
([credentials that name a secret](../operate/kms.md#credentials-that-name-a-secret));
the global file cannot.
The body of `PUT /api/key-chain/providers/config` accepts no new placeholders
outside a credential
([placeholders in a tenant `kms.json`](../operate/kms.md#placeholders-in-a-tenant-kmsjson)).
A tenant file cannot hold a `pkcs11` provider or mTLS authentication, and its
`aws-kms` providers need `accessKeyId` and `secretAccessKey`: only the global
file holds providers that use the backend's host or AWS identity, and assigns
them to tenants with `tenants`
([files and AWS credentials only in the catalogue](../operate/kms.md#files-and-aws-credentials-only-in-the-catalogue)).
The servers of its providers must pass the outbound URL policy
([servers in a tenant `kms.json`](../operate/kms.md#servers-in-a-tenant-kmsjson)).
Unlike configuration import files, `kms.json` has no `${VAR:default}` syntax. `defaultProvider` must match a provider `id`, and
provider IDs must be unique. A tenant's provider cannot take the `id` of a
provider of the global file the tenant uses, except a `db` provider over a
global `db` provider
([per-tenant providers](../operate/kms.md#per-tenant-providers)).

`tenants` of a provider is a setting of the global file only, the operator's
KMS catalogue: it lists the tenants that may use the provider, and every
tenant may when it is left out. A tenant file or `PUT` body that sets it is
rejected. A `db` provider takes no `tenants`, and the default provider
(`defaultProvider`, else `db`) must have none
([assign providers to tenants](../operate/kms.md#assign-providers-to-tenants)).

Both files are either the bare content below, which unlike other files of a
configuration folder is still accepted because 10.x wrote the tenant's file in
that form, or a `KmsConfig` document with
`$schema` (`https://eudiplo.dev/schemas/v3/KmsConfigFile.schema.json`, older
versions are migrated) and the content in `spec`; see
[Document envelope](config-bundle-format.md#document-envelope). A document of
another kind is rejected.

import SchemaReference from "@site/src/components/SchemaReference";

## File

<SchemaReference name="kms-config" maxDepth={1} />

Each entry of `providers` has one of the shapes below, selected by `type`.

## Database (`db`)

<SchemaReference name="kms-provider-db" />

## HashiCorp Vault (`vault`)

<SchemaReference name="kms-provider-vault" />

## AWS KMS (`aws-kms`)

<SchemaReference name="kms-provider-aws-kms" />

## PKCS#11 (`pkcs11`)

<SchemaReference name="kms-provider-pkcs11" />

## Remote HTTP service (`http`)

<SchemaReference name="kms-provider-http" />

### HTTP provider API

A service used as `http` provider implements these endpoints relative to
`baseUrl`. Bodies are JSON; requests carry the authentication configured in
`auth`. A reference service that keeps keys in memory and supports only `ES256`, for
development only, is in [EUDIPLO/examples](https://github.com/EUDIPLO/examples/tree/main/kms-reference).

| Request                         | Body                                         | Response                                                    |
| ------------------------------- | -------------------------------------------- | ----------------------------------------------------------- |
| `POST {keysPath}`               | `{ "kid": "<key id>", "alg": "ES256" }`      | `200 { "publicJwk": { "kty": "EC", "crv": "<curve of alg>", … } }` |
| `POST {keysPath}/{kid}/sign`    | `{ "data": "<base64 bytes>", "alg": "ES256" }` | `200 { "signature": "<base64url raw r‖s, 64, 96 or 132 bytes>" }`    |
| `DELETE {keysPath}/{kid}`       | -                                            | `204`                                                       |
| `GET {healthPath}`              | -                                            | `200` (for example `{ "ok": true }`)                        |
| `POST {keysPath}/{kid}/import`  | `{ "privateJwk": { … }, "alg": "ES256" }`    | `200 { "publicJwk": { … } }`; only called with `canImport: true` |

`keysPath` defaults to `/keys`, `healthPath` to `/health`. Both must be paths
on the server of `baseUrl`, as must `apiPath` of a `csc` provider
([Key management](../operate/kms.md#files-and-aws-credentials-only-in-the-catalogue)).

`alg` is `ES256`, `ES384` or `ES512`; the provider's `algorithms` decide which
ones EUDIPLO sends for new and imported keys (only `defaultAlgorithm`, `ES256`
unless set, if `algorithms` is missing). The returned `publicJwk` must be on the matching curve
(P-256, P-384 or P-521), otherwise the key is refused. `sign` hashes `data` with
SHA-256, SHA-384 or SHA-512 and returns the raw `r‖s` of 64, 96 or 132 bytes.
`data` is a JWS signing input (SD-JWT VCs and other JWTs), a COSE
`Sig_structure` (the `IssuerAuth` of mDOCs and status list CWTs) or the
to-be-signed part of a certificate or certificate signing request; a service
that checks what it signs has to accept all of them.

## Cloud Signature Consortium (`csc`)

<SchemaReference name="kms-provider-csc" />
