---
title: Secret References
---

# Secret References

Keep the API keys of webhook endpoints and attribute providers, the
upstream client secrets of chained authorization servers and the credentials
of KMS providers in a secret store
instead of in EUDIPLO's database. The value is then a reference such as
`${vault:kv/eudiplo/acme/shop#token}`, which EUDIPLO reads when it sends a
request and keeps only in memory.

Secret references are off until EUDIPLO loads a secret policy:
`secret-policy.json` in `CONFIG_FOLDER` ([the policy file](#the-policy-file)). Without one, no reference is read. A configuration file or bundle that holds
one in a secret field is refused (plan issue `SECRET_REFERENCE_WITHOUT_POLICY`),
so that its text never becomes the secret; only a value written directly
through the API, such as `${vault:…}` as a webhook API key, is stored and sent
as written.

To try it with one webhook endpoint and an environment variable, follow the cookbook [Webhook API key as a secret reference](../cookbooks/secret-references.md).

## Where references are read

| Resource           | Field               | Read                                   |
| ------------------ | ------------------- | -------------------------------------- |
| Webhook endpoint   | `auth.config.value` | Each time a webhook is sent            |
| Attribute provider | `auth.config.value` | Each time claims are fetched           |
| Issuance configuration | `authorizationServers[].upstream.clientSecret` of a `chained` server | Each time an upstream code is exchanged at the token endpoint |
| Tenant (`info.json`, `PUT /api/status-list-config/publication`) | `statusListPublication.secretAccessKey` ([status list publication](../issuance/revocation.md#publish-status-lists-outside-eudiplo)) | Each time status list tokens are pushed; the destination is the target's `endpoint` |
| Tenant and global `kms.json` | The credentials of a provider ([KMS](kms.md#secret-references-in-a-tenant-kmsjson)) | When the provider is used; a changed value rebuilds the provider |
| Client (tenant folder or bundle) | `secret` | When the client's document is applied; only the hash is stored. A restart does not apply an unchanged client file again, so a rotated value reaches the client only with **Apply from file** or a reattach. Without a policy, a client secret that is a reference is refused |

The reference must be the whole value. A webhook defined in a session request
(an offer's `credentialClaims.<id>.webhook`, a presentation request's `webhook`)
cannot use a reference: the request is refused with `400`, because its API
client also chooses the URL. Configure a webhook endpoint or attribute provider
and refer to it by ID instead.

## Reference syntax

| Source | Reference                                     | Reads                                                        |
| ------ | --------------------------------------------- | ------------------------------------------------------------ |
| `env`  | `${env:SHOP_TOKEN}`                           | A variable of the backend's environment                       |
| `vault`| `${vault:kv/eudiplo/acme/shop#token}`         | Key `token` of the secret `eudiplo/acme/shop` in KV mount `kv` |
| `vault`| `${vault:kv/eudiplo/acme/shop#token@3}`       | The same key in version 3 (KV v2 only)                        |

The source is lowercase, which tells a reference apart from a `${VAR}`
placeholder of a configuration file. A reference has no default value. While
a policy is set, every value of these fields that has the form `${<source>:…}`
is read as a reference, also when a configuration file wrote it as `$${…}`; it
cannot be stored as a literal API key. A value written like that before the
policy was set is read as a reference from then on.

## The policy file

The policy file says which sources exist, what each tenant may name and, optionally, which variables besides `PUBLIC_URL` the [placeholders of tenant folders](#placeholders-in-tenant-folders) may use. An
`instance` key next to `tenants` holds the grants of the global `kms.json`
([KMS](kms.md#secret-references-in-a-tenant-kmsjson)). EUDIPLO reads it once at startup and does not start when it is
invalid. It is not part of any tenant configuration and cannot be changed
through the API.

EUDIPLO reads `secret-policy.json` in `CONFIG_FOLDER`, next to the global
`kms.json`, if that file exists; there is no other location. Without the file,
EUDIPLO runs without a policy. Whoever can write the policy can grant secrets,
so the root of `CONFIG_FOLDER` belongs to the operator, as the global
`kms.json` does: when others can change the tenant folders, for example
through a [Git repository](tenant-folders-in-git.md), keep them from writing
`secret-policy.json`, for example by mounting the file read-only into the
folder.

```json
{
    "sources": {
        "vault": {
            "address": "https://vault.example:8200",
            "auth": { "method": "approle" },
            "mounts": { "kv": { "version": 2 } }
        }
    },
    "tenants": {
        "*": { "vault": ["kv/eudiplo/{tenant}/"] },
        "acme": {
            "env": ["ACME__*"],
            "bound": [
                {
                    "ref": "${vault:kv/operator/crm#token}",
                    "fields": ["AttributeProvider:auth.config.value"],
                    "destinations": ["https://crm.example"]
                }
            ]
        }
    }
}
```

### Grants

A tenant's own grants are namespaces: everything inside is the tenant's, and
it may send those values to any URL the
[outbound URL policy](../reference/webhooks.md#redirect-and-limits) allows. Put
only the tenant's own secrets there.

Inside a tenant, every client that may write a secret field can name any
reference of the namespace there, whatever role guards the field that names
it now. A client with `presentation:manage` can set a webhook endpoint's API
key to the reference of an upstream client secret and send its value to its
own server. One exception is built in: a secret that the tenant's `kms.json`
names, as a reference or as a `${VAR}` placeholder, is kept to KMS provider
credentials, which only `keys:export` may set. Writing a webhook endpoint,
attribute provider or other field that names it from the tenant's own
namespace is refused with `400`. A webhook endpoint or attribute provider
stored before the `kms.json` named it fails when it is sent and sends
nothing. While the tenant's `kms.json` cannot be read or is no valid KMS
configuration, no field
outside the KMS configuration may name a reference of the tenant's own
namespace, because EUDIPLO cannot tell which secrets the file names. For any
other secret that only some clients of a tenant may use, use a `bound` grant
instead of the namespace.

- `tenants.<id>` grants one tenant. `tenants.*` grants every tenant, and each
  of its `vault` grants must contain `{tenant}`, which stands for the tenant ID
  and must be a whole path segment.
- `vault` grants are a path prefix ending in `/`, a secret
  (`kv/eudiplo/acme/shop`) or one key (`kv/eudiplo/acme/shop#token`).
- `env` grants are a variable name or a prefix ending in `*` (`ACME__*`;
  `ACME_*` would also cover `ACME_SHOP__…` of a tenant `acme-shop`).
  `tenants.*` cannot have `env` grants, and no grant covers EUDIPLO's own
  settings. For a tenant, a prefix never covers the cloud credentials of the
  instance (`AWS_SECRET_ACCESS_KEY` and the others in
  [variables a file can use](../reference/config-bundle-format.md#variables-a-file-can-use));
  a grant of the exact name does.
- Exports name a tenant's secrets `${env:<TENANT>__…}`, so `<TENANT>__*`
  (for example `ACME__*` for `acme`) is the `env` grant that covers them
  ([exported secrets](../reference/config-bundle-format.md#exported-secrets)).
- `bound` lists operator secrets a tenant may use but not read: the reference
  is accepted only in the listed fields and only while the field's URL has one
  of the listed origins. Fields are written `<Kind>:<path>`:
  `WebhookEndpoint:auth.config.value`,
  `AttributeProvider:auth.config.value`,
  `IssuanceConfig:authorizationServers.*.upstream.clientSecret`,
  `Tenant:statusListPublication.secretAccessKey`,
  `KmsConfig:providers.*.vaultToken`. `*` stands for any key or position, and
  a position in a list is always `*`; a field with a number in its place is
  refused. A field names the kind of
  credential, never one provider or server: positions change when a list is
  reordered, and a tenant chooses the positions and IDs of what it writes.
  What ties a bound secret down is the tenant, the field and the address. The URL of an
  API key is the endpoint's or provider's `url`, and that of the secret
  access key of a status list publication target its `endpoint`. An upstream client secret is
  checked for `upstream.issuer` when it is stored and, when it is sent, also
  for the token endpoint that the issuer's discovery document names: list the
  origins of both when they differ.

EUDIPLO refuses a policy in which two tenants' namespaces overlap, a tenant's
namespace reaches into the instance's, or a `bound` secret lies inside a
tenant's own namespace (the tenant could read it).

### Vault source

| Field             | Description                                                                 |
| ----------------- | --------------------------------------------------------------------------- |
| `address`         | The Vault server. Must use `https:` unless it is a loopback address or `allowHttp` is `true`. |
| `auth.method`     | `token` (reads `SECRET_VAULT_TOKEN`) or `approle` (reads `SECRET_VAULT_ROLE_ID` and `SECRET_VAULT_SECRET_ID`; optional `mount`, default `approle`) |
| `mounts`          | The KV mounts references may name, each with `version` `1` or `2`. Other mounts are never asked. |
| `namespace`       | Vault Enterprise namespace                                                  |
| `allowHttp`       | Allow `http:` for a host that is not a loopback address                     |

The credentials are environment variables, so the file holds no secret. Give
EUDIPLO's Vault token or AppRole read access to the granted paths only.

### Placeholders in tenant folders

A `${VAR}` placeholder in a file of a tenant folder, the tenant's `kms.json`
included, may name only `PUBLIC_URL` and the variables `templates.tenant`
lists ([variables a file can use](../reference/config-bundle-format.md#variables-a-file-can-use)).
Without `templates.tenant`, and without a policy file, tenant files can name
no variable of yours. List the variables the operator approves for every
tenant:

```json
{
    "templates": { "tenant": ["SHOP_*", "PARTNER_PORTAL_URL"] }
}
```

- An entry is a variable name or a prefix ending in `*`. A prefix never covers
  the cloud credentials of the instance (`AWS_SECRET_ACCESS_KEY` and the
  others in the table linked above); list one by its exact name to allow it.
- Every tenant may use every listed variable. For a secret of one tenant, use
  a [reference](#reference-syntax) in a field that takes one instead, which
  the grants of that tenant cover.
- Settings of EUDIPLO keep their own rules: `PUBLIC_URL` is always available,
  the others never, listed or not.
- A file that names a variable not on the list fails the import of its tenant,
  as any refused placeholder does; other tenants continue. A tenant `kms.json`
  stored through the API that names one is not loaded, and the tenant's key
  operations fail until it is replaced.
- The global `kms.json` keeps its own rules, and the CLI resolves placeholders
  of a folder it sends from its own environment (`--allow-env`).
- `templates` needs `tenant`. `["*"]` allows every variable that is no
  setting of EUDIPLO and no cloud credential of the instance, in every file of
  every tenant folder, also in the placeholders of a tenant `kms.json`. Only
  the operator writes those: the API accepts no new placeholders in a
  `kms.json`.
- Exports do not need `templates.tenant`: they name secrets as references in
  the tenant's namespace ([exported secrets](../reference/config-bundle-format.md#exported-secrets)).
- A policy file set only for `templates` also turns secret references on:
  with no grants, every [reference](#reference-syntax) is then refused.

`eudiplo config validate tenants ./config --secret-policy <file>` checks the
folders against the list and every secret reference against the grants of
its tenant, and the global `kms.json` against the `instance` grants
([validate in CI](configuration-as-code.md#validate-in-ci)).
`eudiplo config secret-policy suggest ./config` prints the grants and
`templates.tenant` entries the folder needs, and `--write` merges them into
its `secret-policy.json`
([suggest a policy from the folder](#suggest-a-policy-from-the-folder)).

### Suggest a policy from the folder

`eudiplo config secret-policy suggest` lists what the files of a
configuration folder need in its `secret-policy.json`, as a diff against the
file:

```bash
eudiplo config secret-policy suggest ./config           # print the additions
eudiplo config secret-policy suggest ./config --write   # merge them into ./config/secret-policy.json
```

With a policy that sets `sources.vault`, the output looks like this:

```text
Secret policy: /srv/repo/config/secret-policy.json

Grants and templates the folder needs:
+ tenants.acme.env: "ACME_SHOP_KEY"  (acme/webhook-endpoints/shop.json)
+ tenants.beta.vault: "kv/tenants/beta/shop#key"  (beta/webhook-endpoints/shop.json)
+ templates.tenant: "SHOP_NAME"  (acme/info.json)

Write these placeholders in secret fields as secret references (the grants above assume it):
  acme/clients/shop.json secret: ${ACME_CLIENT_SECRET} -> ${env:ACME_CLIENT_SECRET}

Run with --write to add them to /srv/repo/config/secret-policy.json; existing entries are kept.
```

- It suggests the narrowest grants: the exact `env` variable or `vault` key of
  each reference no grant covers yet, under `tenants.<id>`, and under
  `instance` for the global `kms.json`. Replace them with a namespace, such
  as a prefix `ACME_*` or `kv/tenants/{tenant}/`, when you prefer one.
  Folders whose names are no tenant IDs are skipped.
- A `${VAR}` placeholder that makes up a secret field is suggested as the
  reference `${env:VAR}` with its grant, not as a `templates.tenant` entry,
  which would give the variable to every tenant. Rewrite the field yourself;
  the command changes no tenant file. Other placeholders become
  `templates.tenant` entries.
- It never suggests giving a tenant a secret of the instance: a cloud
  credential of the instance, a secret the `instance` grants cover, or one
  the global `kms.json` names. A tenant grant would let the tenant send the
  value to any address, so it lists these as problems; grant one yourself,
  by name or as a [bound grant](#grants), only if the tenant may use it.
- `--write` adds the entries to the file, or creates it, and never removes or
  reorders an existing entry. It writes nothing when there is nothing to add,
  or when the backend would refuse the policy with the additions, such as
  when two tenants name the same secret and their grants would overlap.
- It then checks the secret references of the folder against the policy with
  the additions. What a grant cannot fix is listed under
  `Still refused with these grants`, and the command exits `1`: a vault
  reference without a `sources.vault`, a secret of the instance, a reference
  that a `bound` grant or the tenant's `kms.json` keeps to other fields, or a
  placeholder in an identifier of a tenant `kms.json`.
- Like `config validate`, it does not know the settings of EUDIPLO itself: it
  can suggest a grant or `templates.tenant` entry for one, which the backend
  refuses. Run `eudiplo config validate tenants` after adding the entries.
- `--format json` prints the additions (`add.grants`, `add.templates`),
  `rewrites`, `problems` and whether the file was `written`.

## When a value is read

- **Writing.** Creating or updating a webhook endpoint, an attribute provider,
  the authorization servers of the issuance configuration or a tenant
  `kms.json`, through the API, a bundle or a configuration folder, checks the
  reference against the policy without reading it. A bundle plan already
  reports a refused reference of a `kms.json` (`KMS_SETTING_REFUSED`), a
  client secret whose reference is refused or has no value
  (`SECRET_REFERENCE_REFUSED`, the one reference a plan reads), and, without a
  policy, every reference in a secret field (`SECRET_REFERENCE_WITHOUT_POLICY`).
  Through the API, a refused or
  malformed reference is answered with `400`; a bundle with one is refused when
  it is imported, not yet when it is planned; a configuration folder file with
  one is skipped and logged at startup, like any file that does not import,
  and the stored resource it would replace is kept. A `kms.json` of a folder
  is the operator's file and is not checked at startup: a refused reference in
  it fails when a key operation uses it
  ([KMS](kms.md#secret-references-in-a-tenant-kmsjson)).
  Changing only the `url` (or `upstream.issuer`) checks it again, so a bound
  reference cannot follow the resource to a new address.
- **Sending.** EUDIPLO checks the policy again and reads the value. Values are
  cached in memory for 5 minutes, so a rotated secret is used at the latest
  5 minutes later. While the source does not answer, the last value is used for
  up to 1 hour and a warning is logged; after that the request that needs it
  fails.
- **Failing.** When a value cannot be read, the webhook delivery fails with
  "the API key of the webhook could not be read", and the upstream login of a
  chained authorization server ends with `server_error` for the wallet, and a
  key operation of a KMS provider fails, with `409` or `503` through the key
  chain API ([KMS](kms.md#secret-references-in-a-tenant-kmsjson)). The log
  names the reference and the reason, never the value.

## What EUDIPLO shows

A reference is no secret. Responses of the webhook endpoint, attribute
provider, issuance configuration and tenant KMS configuration API show it as
written, and so do the audit log entries of the first three (the audit log
records only the field names of a KMS configuration, see
[Audit log](logging.md#audit-log)); a literal API key stays
`<redacted>` in responses and `[REDACTED]` in the audit log, as does a
literal upstream client secret. A
[configuration export](configuration-as-code.md#export-a-tenant) still replaces
a stored value with a reference in the tenant's namespace and keeps a stored reference as written ([exported secrets](../reference/config-bundle-format.md#exported-secrets)). Sessions keep only the ID of a configured webhook endpoint, so
neither the reference nor the value is copied into session data.
