---
title: Secrets of a Tenant
---

import SchemaReference from "@site/src/components/SchemaReference";

# Secrets of a Tenant

Define a tenant's secrets as resources of their own with `/api/secrets`,
the **Secrets** page of the Web Client or a
[configuration file](#secrets-in-files-and-bundles): where a value comes from, which
fields may use it and which origins it may be sent to. A webhook endpoint, an
attribute provider, a chained authorization server or a KMS provider of the
tenant then names the secret by its ID instead of holding the value. The role is `secrets:manage`, which `tenant:admin` includes.

## Create a secret

```bash
curl -X POST https://eudiplo.example.com/api/secrets \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "id": "crm-token",
    "description": "API key of the CRM",
    "source": { "type": "stored", "value": "…" },
    "uses": ["AttributeProvider:auth.config.value"],
    "destinations": ["https://crm.example"]
  }'
```

<SchemaReference name="secret" mode="table" />

A second secret with the same `id` is answered with `409`. The `id` cannot
be changed. The ID `create` is reserved, because the Web Client opens
`/secrets/create` as the create form: the API answers `400`, a bundle plan
blocks the document and gives the reason, and a tenant folder with such a
file does not import.

## Sources

| `source.type` | Value |
| ------------- | ----- |
| `stored` | Sent in `source.value` and stored encrypted in the database ([what is encrypted](encryption-keys.md#what-is-encrypted)). |
| `env` | Read from the environment variable `name` of the backend. |
| `vault` | Read from the key `key` of the KV secret `path` in the mount `mount`, optionally in `version`. |

`env` and `vault` read only what is the tenant's own, without a grant in
the secret policy: a variable `EUDIPLO_<TENANT>__…`
([a tenant's variables](secret-references.md#a-tenants-variables)) or a Vault
secret below `<mount>/eudiplo/<tenant>/` ([Vault](secret-references.md#vault)).
The request is answered with `400` and the reason, for example when:

- the source is not one of the tenant's own, also when a `bound` grant of the
  [secret policy](secret-references.md#the-policy-file) lets the tenant use
  that operator secret in a field;
- the source is one of the [tenant's keys](secret-references.md#a-tenants-keys)
  (`EUDIPLO_<TENANT>__KEY_…`, `<mount>/eudiplo/<tenant>/keys/`), which only
  the private key of a key chain reads;
- the instance has no Vault server set (`SECRET_VAULT_ADDRESS`), or does not
  list the mount;
- the tenant's KMS configuration names the same secret, or cannot be read, also
  when `uses` lists only fields of the KMS configuration: the credential
  would stop being read once the secret exists
  ([grants](secret-references.md#grants)).
- a stored field of the tenant names the same variable or Vault key, in any
  version, directly as a secret reference: the API key of a webhook endpoint
  or attribute provider, the upstream client secret of a chained
  authorization server, or the status list publication key. That field would
  stop being read once the secret exists. The answer names the fields; a
  secret that already reads the source can still be changed.

Creating or replacing a secret checks the source and does not read it.

While a secret reads a source, a field of the tenant can use that source only
by naming the secret. The same variable or Vault key, in any version, written
into a secret field as a [secret reference](secret-references.md)
(`${env:…}`, `${vault:…}`) is refused. This holds for every secret field:
the API key of a webhook endpoint or attribute provider, an upstream client
secret, KMS provider credentials, the status list publication key, and, in
an imported document, a client secret, the private key `d` of a key chain and
`source.value` of another stored secret. A request to a resource API or to
`POST /api/config-bundles/import` is refused with `400`, naming the secret to
use instead (`{ "secretRef": "<id>" }`); a tenant folder in `CONFIG_FOLDER`
reports the refusal in the log of the startup or reattach import. The
tenant's secrets are looked up when the field is checked, so every replica
refuses it as soon as the secret is stored.

To move fields that name a source into a secret without a gap, import the
`Secret` document together with those fields changed to
`{ "secretRef": "<id>" }`, in one bundle or tenant folder
([secrets in files and bundles](#secrets-in-files-and-bundles)). Through the
API alone, a field can name the secret only once it exists: define the
secret over another variable or Vault key that holds the same value, then
change the fields to name it. A credential of the tenant's KMS configuration
is the exception: change it first, since the stored KMS configuration keeps
its source from secrets, also in an import that changes both.

A field that names the source anyway, such as one that another request
stored while the secret was being created, or one stored before this check,
keeps its reference, and its value is no longer read: a webhook is not sent ("the API key of the webhook
could not be read"), the upstream login of a chained authorization server
ends with `server_error`, a status list is not published, and an operation of
the KMS provider fails with the provider's credential error. The backend's log
names the reference and the secret to name instead, never a value; so does
the error of a status list publication. Other providers, tenants and the
instance keep working. Replace the reference with the secret where the field
can name one, or delete the secret.

## Use a secret in a field

The API key of a webhook endpoint or an attribute provider, the upstream
client secret of a chained authorization server, the credentials of the
tenant's own [KMS providers](kms.md#credentials-that-name-a-secret), the
secret of an [API client](tenants-and-access.md#api-clients-with-least-privilege) of the built-in
authorization server and the secret access key of the
[status list publication target](../issuance/revocation.md#publish-status-lists-outside-eudiplo) can
name a secret. For the API keys, the upstream client secret and the
publication key, a secret is the only way to use one of the tenant's own
environment variables or Vault secrets: these fields send their value to an
address the resource names and refuse a direct `${env:…}` or `${vault:…}`
reference to them
([outbound fields](secret-references.md#outbound-fields)).

```json
{
    "id": "member-db",
    "name": "Member database",
    "url": "https://crm.example/claims",
    "auth": {
        "type": "apiKey",
        "config": { "headerName": "x-api-key", "value": { "secretRef": "crm-token" } }
    }
}
```

| Kind | Field to list in `uses` |
| ---- | ----------------------- |
| Webhook endpoint (`auth.config.value`) | `WebhookEndpoint:auth.config.value` |
| Attribute provider (`auth.config.value`) | `AttributeProvider:auth.config.value` |
| Issuance configuration (`authorizationServers[].upstream.clientSecret` of a `chained` server) | `IssuanceConfig:authorizationServers.*.upstream.clientSecret` |
| KMS configuration of the tenant: `vaultToken` (`vault`) | `KmsConfig:providers.*.vaultToken` |
| KMS configuration of the tenant: `secretAccessKey` (`aws-kms`) | `KmsConfig:providers.*.secretAccessKey` |
| KMS configuration of the tenant: `auth.token`, `auth.clientSecret` (`http`) | `KmsConfig:providers.*.auth.token`, `KmsConfig:providers.*.auth.clientSecret` |
| KMS configuration of the tenant: `clientSecret`, `sad`, `authorizeAuthData[].value` (`csc`) | `KmsConfig:providers.*.clientSecret`, `KmsConfig:providers.*.sad`, `KmsConfig:providers.*.authorizeAuthData.*.value` |
| API client (`secret`) | `Client:secret` |
| Status list publication target (`statusListPublication.secretAccessKey` of the tenant) | `Tenant:statusListPublication.secretAccessKey` |

- The secret must be one of the same tenant whose `uses` list the field, and
  the origin of the entry's `url` must be one of its `destinations`. For an
  upstream client secret that is the origin of `upstream.issuer` and, when
  the secret is sent, also of the token endpoint the issuer's discovery
  document names: list both when they differ. For a KMS credential it is the
  origin of the setting the credential is sent to (`vaultUrl`, `baseUrl`,
  `auth.tokenUrl` or `tokenUrl`), and for `aws-kms` the regional endpoint
  `https://kms.<region>.amazonaws.com`. For an OAuth client secret, list the
  origin of the provider's `baseUrl` as well when it differs: the access token
  goes there, and a caller without `secrets:manage` can only store the
  provider then ([KMS](kms.md#credentials-that-name-a-secret)). A tenant cannot add a `pkcs11`
  provider (only the global `kms.json` holds one), so a PKCS#11 `pin` cannot
  name a secret. For the status list publication key it is the origin of
  `endpoint`. A client secret is sent nowhere: EUDIPLO compares it with the
  secret a client sends to the token endpoint. It has no origin, so only a
  secret with `allowAnyDestination` can be named there.
- A secret with `"allowAnyDestination": true` instead of `destinations` goes
  to any address the outbound URL policy allows. Whoever may write a field
  that names the secret then decides where its value is sent, so use it only
  for a value all of them may know.
- EUDIPLO checks this when the entry is created or changed, also when only
  its `url`, `upstream.issuer` or `endpoint` changes, and answers `400` with the reason. It checks again each
  time it sends a request, together with the secret policy for a secret that
  is read from a source; a request whose secret is refused or has no value is
  not sent ([when a value is read](secret-references.md#when-a-value-is-read)).
  A client secret is checked again at each login: a login whose secret is
  refused, missing or cannot be read fails with `401`, and the log names the
  secret, never a value.
- Responses and the audit log show `{ "secretRef": "…" }` as written. It is no
  secret.
- Whoever may write the entry chooses among the secrets whose `uses` list
  its field; `secrets:manage` decides which those are and where they may go.
  Listing secrets needs `secrets:manage` too, so tell the people who
  configure these fields the ID to use. A refused `secretRef` is answered with
  the reason, which names the origins the secret allows.
- The private key `d` of a key chain takes no secret. Name it with a
  [key reference](secret-references.md#a-tenants-keys)
  (`EUDIPLO_<TENANT>__KEY_…` or `<mount>/eudiplo/<tenant>/keys/`) instead:
  `d` is read once, when the key chain is imported, so a secret's `uses`,
  `destinations`, `usedBy` and a replaced value would not apply to it, and a
  stored secret would keep a second copy of the private key.
- A webhook defined in a session request cannot name a secret, nor can a
  provider of the global `kms.json`, which belongs to the instance: the
  backend does not start with one, and `eudiplo config validate` reports it.
- A client secret can name a secret only with the built-in authorization
  server, which checks the logins itself. Whoever sets the value of such a
  secret can sign in as the client, so replacing it, through
  `PUT /api/secrets/{id}` or a bundle, also needs the right to grant each of
  the client's roles (`403` otherwise). With Keycloak, which keeps its own
  copy of the secret, `POST /api/client` answers `400` and a plan blocks the
  client document (`NAMED_SECRET_REFUSED`). A client that names a secret
  stores no secret of its own: each login reads the secret's value, so a
  replaced value takes effect at the next login. Replacing the secret in
  EUDIPLO also ends the tokens the client has, as a rotation does; a value
  that changes in its `env` or `vault` source does not, and those tokens
  stay valid until they expire. A secret that lists `Client:secret` can list
  no other field (`400` otherwise): it allows any destination, so another
  field could send the value wherever whoever writes that field chooses. `POST /api/client/{id}/rotate-secret` answers
  `409` for such a client: replace the secret's value instead, or apply a
  client document with another `secret` (`!generate` too).
- A configuration file or bundle holds the `secretRef` in the entry and the
  secret as a document of its own
  ([secrets in files and bundles](#secrets-in-files-and-bundles)). A plan
  blocks an entry it would create or change whose secret is missing, also
  from the bundle, or not meant for the field or its address
  (`NAMED_SECRET_REFUSED`), and an import refuses it.

## Secrets in files and bundles

A secret is a configuration document of kind `Secret`
([bundle format](../reference/config-bundle-format.md)): a file in
`<tenant>/secrets/` of a [tenant folder](configuration-as-code.md), and a
document of an export or bundle. Its `spec` has the fields of the request
above. Secrets are applied before the KMS configuration, clients, webhook
endpoints, attribute providers and issuance configuration, so one bundle or
folder can define a secret and name it. The tenant settings (`info.json`)
come first of all: a status list publication key there may name a secret
that the same bundle or folder brings, which is checked when it is applied
and at the first push; a secret the tenant already has is checked at once.

```json
{
    "$schema": "https://eudiplo.dev/schemas/v1/SecretConfigFile.schema.json",
    "spec": {
        "id": "crm-token",
        "uses": ["AttributeProvider:auth.config.value"],
        "destinations": ["https://crm.example"],
        "source": { "type": "stored", "value": "${EUDIPLO_ACME__CRM_TOKEN}" }
    }
}
```

- `source.value` of a stored secret can be the value, or a
  [secret reference](secret-references.md) such as
  `${EUDIPLO_ACME__CRM_TOKEN}` or `${vault:kv/eudiplo/acme/crm#token}`. A
  reference is read once, when the document is applied; the secret then
  stores the value encrypted, not the reference. To have the value read each
  time it is used, write an `env` or `vault` source instead. A reference
  that another secret of the tenant reads as its source is refused
  ([sources](#sources)), also when that secret is the one the document
  replaces.
- Leave `source.value` out to keep the stored value. A new stored secret
  needs it, and so does one that gets a field in `uses`, an origin or
  `allowAnyDestination` (plan issue `SECRET_VALUE_REQUIRED`).
- An export writes a stored secret without its value: `source.value` is a
  reference to a variable of the tenant, and the manifest asks for it
  (`SECRET_REQUIRED`), as for
  [every other stored secret](../reference/config-bundle-format.md#exported-secrets).
  Set the variable, or write the value, before you import the export: also
  into the same tenant, where the plan otherwise blocks the document
  (`SECRET_REFERENCE_REFUSED`).
- Applying a document replaces the secret, as `PUT /api/secrets/{id}` does:
  a field that is left out is removed. The same value again changes
  nothing.
- A plan blocks a document that would be refused: a reference that cannot be
  read (`SECRET_REFERENCE_REFUSED`), and a source that is not the tenant's
  own or a destination that is no origin (`SECRET_REFUSED`).
- A plan judges the sources of secrets as they are after the import: the
  tenant's secrets, with those the bundle creates or changes and without
  those `replace` mode deletes; a `Secret` document the plan skips or blocks
  leaves the stored secret. A document whose secret field names the source
  of such a secret directly, as `${env:…}` or `${vault:…}`, is blocked
  (`SECRET_REFERENCE_REFUSED`, naming the secret). A `Secret` document whose
  new source a stored field names directly is blocked
  (`SECRET_SOURCE_NAMED`, naming the field), unless the import also writes
  the resource that holds the field: a bundle that defines the secret and
  changes the field to `{ "secretRef": "<id>" }` passes.
- In `replace` mode, a secret that this folder or bundle imported earlier
  and no longer contains is deleted, unless an entry still names it after
  the import (`SECRET_IN_USE`). A secret created through the API stays.
- A secret that a tenant folder manages cannot be changed through the API
  until it is [detached](configuration-as-code.md).
- An import writes no `secret_*` entry; the
  [audit log](logging.md#audit-log) records the import itself.

## What the API returns

`GET /api/secrets` and `GET /api/secrets/{id}` return the source, `uses`,
`destinations`, `allowAnyDestination` and, for a stored value, when it was
last written (`valueUpdatedAt`). `GET /api/secrets/{id}` also lists the
webhook endpoints, attribute providers, authorization servers, KMS
providers, clients and the status list publication target that name the
secret (`usedBy`), each with its `kind` (`WebhookEndpoint`,
`AttributeProvider`, `IssuanceConfig`, `KmsConfig`, `Client` or `Tenant`;
later releases may add kinds), its `id` and a `description`. For
`IssuanceConfig`, `id` is the ID of the authorization server, for
`KmsConfig` the ID of the KMS provider, for `Client` the client ID and for
`Tenant` (the publication target) the tenant's ID.
Changing `uses` or `destinations` is not refused while they name it: an entry
the secret no longer allows stops sending its requests. A value is never returned, by any request, and the
[audit log](logging.md#audit-log) records that a value was replaced, never the
value.

## Replace or delete a secret

`PUT /api/secrets/{id}` replaces the secret; fields that are left out are
removed.

- For a `stored` secret, leave out `source.value` to keep the stored value.
  That is refused with `400` when the request adds a field to `uses`, adds an
  origin or sets `allowAnyDestination`: send the value again, so that nobody
  can direct a value they do not know to a new place.
- Changing the source to `env` or `vault` deletes the stored value. Changing
  it back to `stored` needs `source.value`.
- Two requests that replace the same secret at the same time: one is answered
  with `409`. Read the secret again and repeat the change.

`DELETE /api/secrets/{id}` removes the secret and its stored value. While a
webhook endpoint, attribute provider, authorization server or KMS provider
names the secret, it answers `409` and lists them; change these first.

## Who gets the role

Give `secrets:manage` only to people who may know the tenant's secrets. Only
`tenant:admin` and `tenants:manage` include it
([roles](../reference/roles.md#how-roles-include-each-other)).
