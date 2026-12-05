---
title: Secrets of a Tenant
---

import SchemaReference from "@site/src/components/SchemaReference";

# Secrets of a Tenant

Define a tenant's secrets as resources of their own with `/api/secrets` or
the **Secrets** page of the Web Client: where a value comes from, which
fields it is meant for and which origins it is meant to go to. The role is
`secrets:manage`, which `tenant:admin` includes.

:::note Nothing reads these secrets yet

No field takes a secret by its ID. Webhook endpoints, attribute providers,
the issuance configuration, clients and the KMS configuration take a value
or a [secret reference](secret-references.md) as before, so `uses` and
`destinations` are stored and checked for form, and nothing sends a value
because of them. Exports and configuration bundles do not contain the
secrets of a tenant.

:::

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

`env` and `vault` need a [secret policy](secret-references.md#the-policy-file)
that grants the source to the tenant as its own namespace: `tenants.<id>.env`,
`tenants.<id>.vault` or a `tenants.*` `vault` grant with `{tenant}`
([grants](secret-references.md#grants)). The request is answered with `400`
and the reason, for example when:

- the instance has no secret policy, so only `stored` secrets can be defined,
  or its policy does not configure the source (`vault` without
  `sources.vault`);
- the source lies outside the tenant's namespace, also when a `bound` grant
  lets the tenant use that operator secret in a field;
- the tenant's `kms.json` names the same secret, or cannot be read, and
  `uses` lists a field outside the KMS configuration
  ([grants](secret-references.md#grants)).

Creating or replacing a secret checks the source and does not read it.

## What the API returns

`GET /api/secrets` and `GET /api/secrets/{id}` return the source, `uses`,
`destinations` and, for a stored value, when it was last written
(`valueUpdatedAt`). A value is never returned, by any request, and the
[audit log](logging.md#audit-log) records that a value was replaced, never the
value.

## Replace or delete a secret

`PUT /api/secrets/{id}` replaces the secret; fields that are left out are
removed.

- For a `stored` secret, leave out `source.value` to keep the stored value.
  That is refused with `400` when the request adds a field to `uses`, adds an
  origin to a secret that already lists `destinations`, or removes all of its
  `destinations`: send the value again, so that nobody can direct a value
  they do not know to a new place.
- Changing the source to `env` or `vault` deletes the stored value. Changing
  it back to `stored` needs `source.value`.
- Two requests that replace the same secret at the same time: one is answered
  with `409`. Read the secret again and repeat the change.

`DELETE /api/secrets/{id}` removes the secret and its stored value.

## Who gets the role

Give `secrets:manage` only to people who may know the tenant's secrets. Only
`tenant:admin` and `tenants:manage` include it
([roles](../reference/roles.md#how-roles-include-each-other)).
