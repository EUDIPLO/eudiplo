---
title: Secrets of a Tenant
---

import SchemaReference from "@site/src/components/SchemaReference";

# Secrets of a Tenant

Define a tenant's secrets as resources of their own with `/api/secrets` or
the **Secrets** page of the Web Client: where a value comes from, which
fields may use it and which origins it may be sent to. A webhook endpoint, an
attribute provider or a chained authorization server then names the secret by
its ID instead of holding the value. The role is `secrets:manage`, which `tenant:admin` includes.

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
be changed.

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
- the tenant's `kms.json` names the same secret, or cannot be read, and
  `uses` lists a field outside the KMS configuration
  ([grants](secret-references.md#grants)).

Creating or replacing a secret checks the source and does not read it.

While a secret reads a source, the API key of a webhook endpoint or attribute
provider and an upstream client secret can use that source only by naming the
secret: the same variable or Vault key written into the field as a
[secret reference](secret-references.md) (`${env:…}`, `${vault:…}`) is
refused with `400`, when the entry is written and when its value is sent.
The other secret fields, such as KMS credentials, do not know the tenant's
secrets: whoever may write them can still name any of the tenant's own
references ([grants](secret-references.md#grants)).

## Use a secret in a field

The API key of a webhook endpoint or an attribute provider, and the upstream
client secret of a chained authorization server, can name a secret:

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

- The secret must be one of the same tenant whose `uses` list the field, and
  the origin of the entry's `url` must be one of its `destinations`. For an
  upstream client secret that is the origin of `upstream.issuer` and, when
  the secret is sent, also of the token endpoint the issuer's discovery
  document names: list both when they differ.
- A secret with `"allowAnyDestination": true` instead of `destinations` goes
  to any address the outbound URL policy allows. Whoever may write a field
  that names the secret then decides where its value is sent, so use it only
  for a value all of them may know.
- EUDIPLO checks this when the entry is created or changed, also when only
  its `url` or `upstream.issuer` changes, and answers `400` with the reason. It checks again each
  time it sends a request, together with the secret policy for a secret that
  is read from a source; a request whose secret is refused or has no value is
  not sent ([when a value is read](secret-references.md#when-a-value-is-read)).
- Responses and the audit log show `{ "secretRef": "…" }` as written. It is no
  secret.
- Whoever may write the entry chooses among the secrets whose `uses` list
  its field; `secrets:manage` decides which those are and where they may go.
  Listing secrets needs `secrets:manage` too, so tell the people who
  configure these fields the ID to use. A refused `secretRef` is answered with
  the reason, which names the origins the secret allows.
- A webhook defined in a session request cannot name a secret.
- The other values `uses` accepts (a client secret, KMS provider
  credentials) can be listed, but those fields cannot name a secret.
- A configuration file, bundle or export holds the `secretRef`, not the
  secret: define a secret with the same ID in the tenant before you import
  the entry. A plan blocks an entry it would create or change whose secret
  is missing or not meant for the field or its address
  (`NAMED_SECRET_REFUSED`), and an import refuses it, so for a new tenant create the tenant first, define its secrets, and
  then import the files that name them.

## What the API returns

`GET /api/secrets` and `GET /api/secrets/{id}` return the source, `uses`,
`destinations`, `allowAnyDestination` and, for a stored value, when it was
last written (`valueUpdatedAt`). `GET /api/secrets/{id}` also lists the
webhook endpoints, attribute providers and authorization servers that name
the secret (`usedBy`), each with its `kind` (`WebhookEndpoint`,
`AttributeProvider` or `IssuanceConfig`; later releases may add kinds), its
`id` and a `description`. For `IssuanceConfig`, `id` is the ID of the
authorization server.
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
webhook endpoint, attribute provider or authorization server names the
secret, it answers `409` and lists them; change these first.

## Who gets the role

Give `secrets:manage` only to people who may know the tenant's secrets. Only
`tenant:admin` and `tenants:manage` include it
([roles](../reference/roles.md#how-roles-include-each-other)).
