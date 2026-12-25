---
title: Secret References
---

# Secret References

Keep the API keys of webhook endpoints and attribute providers, the upstream
client secrets of chained authorization servers, the credentials of KMS
providers, client secrets and the private keys of imported key chains in a
secret store instead of in configuration files or EUDIPLO's database. The
value is then a reference such as `${vault:kv/eudiplo/acme/shop#token}`,
which EUDIPLO reads when it needs the value and keeps only in memory.

Three rules cover the model:

1. In a secret field, `${NAME}` is read each time the value is used, as a
   secret reference; in any other field of a configuration file it is a
   template, read once when the file is imported.
2. A tenant may name the environment variables `EUDIPLO_<TENANT>__*`
   ([a tenant's variables](#a-tenants-variables)) and the Vault secrets below
   `<mount>/eudiplo/<tenant>/` ([Vault](#vault)), without any configuration.
3. The fields that send their value to an address the resource names (the
   API key of a webhook endpoint or attribute provider, an upstream client
   secret and the status list publication key) use the tenant's own
   references only through a [secret of the tenant](secrets.md), which limits
   the value to that field and to the addresses it lists
   ([outbound fields](#outbound-fields)).

Anything else a tenant may use is an operator secret that the
[policy file](#the-policy-file) binds to one field and address.

To try it with one webhook endpoint and an environment variable, follow the cookbook [Webhook API key from an environment variable](../cookbooks/secret-references.md).

## Where references are read

| Resource           | Field               | Read                                   |
| ------------------ | ------------------- | -------------------------------------- |
| Webhook endpoint   | `auth.config.value` | Each time a webhook is sent            |
| Attribute provider | `auth.config.value` | Each time claims are fetched           |
| Issuance configuration | `authorizationServers[].upstream.clientSecret` of a `chained` server | Each time an upstream code is exchanged at the token endpoint |
| Tenant (`info.json`, `PUT /api/status-list-config/publication`) | `statusListPublication.secretAccessKey` ([status list publication](../issuance/revocation.md#publish-status-lists-outside-eudiplo)) | Each time status list tokens are pushed; the destination is the target's `endpoint` |
| Tenant and global `kms.json` | The credentials of a provider ([KMS](kms.md#secret-references-in-a-tenant-kmsjson)) | When the provider is used; a changed value rebuilds the provider. An unset variable fails the key operation, not the loading of the file |
| Client (tenant folder or bundle) | `secret` | When the client's document is applied; only the hash is stored. A restart does not apply an unchanged client file again, so a rotated value reaches the client only with **Apply from file** or a reattach |
| Secret (tenant folder or bundle) | `source.value` of a `stored` [secret of the tenant](secrets.md#secrets-in-files-and-bundles) | Once, when the secret's document is applied; the value is stored encrypted, and the reference is not kept. Only one of the tenant's own references is accepted |
| Key chain (tenant folder or bundle) | `d` of `keySource.jwk` and `keySource.activeJwk` (`private-jwk` key source) | Once, when the document is imported; the key is then stored as a key written into the document is, and the reference is not kept. Only a reference to the tenant's [keys](#a-tenants-keys) is accepted |

The reference must be the whole value. In the first four rows, a reference
is accepted only for an operator secret that a `bound` grant gives the tenant;
the tenant's own references go through a secret of the tenant
([outbound fields](#outbound-fields)). A webhook defined in a session request
(an offer's `credentialClaims.<id>.webhook`, a presentation request's `webhook`)
cannot use a reference: the request is refused with `400`, because its API
client also chooses the URL. Configure a webhook endpoint or attribute provider
and refer to it by ID instead.

## Outbound fields

The API key of a webhook endpoint and of an attribute provider, the upstream
client secret of a chained authorization server and the secret access key of
the status list publication target are sent to an address that the resource
itself names. A client that may write one of these fields could name any
reference of the tenant there, point the resource at its own server and
receive the value, even a value that another resource of the tenant uses. So
these fields never name one of the tenant's own references
(`${env:EUDIPLO_<TENANT>__…}`, `${vault:<mount>/eudiplo/<tenant>/…}`) directly:

- To use a value from the tenant's variables or Vault secrets, create a
  [secret of the tenant](secrets.md) whose source reads it, list the field in
  its `uses` and the origin of the address in its `destinations`, and write
  `{ "secretRef": "<id>" }` in the field. The secret then decides where the
  value may go.
- A reference to one of the tenant's own references is refused with `400`
  through the API. A bundle plan blocks the document
  (`SECRET_REFERENCE_REFUSED`), so neither the bundle nor, at startup, the
  tenant folder that holds it is imported; the reason is logged.
  `eudiplo config validate` reports it.
  The message names the field and says to use a secret. When a secret of the
  tenant reads the same source, the message names that secret.
- An operator secret that a `bound` grant gives the tenant for the field and
  origin stays a reference: the grant already ties it to that field and
  address ([grants](#grants)).
- A value written into the field, such as a literal API key, is stored
  encrypted as before.

The client secrets of the built-in authorization server, the private keys of
key chains and the value of a stored secret are not sent to an address a
tenant writes in the same resource, and keep accepting the tenant's own
references. So do KMS credentials, which are sent to the provider's address:
through the API, a client that manages the tenant's secrets
(`secrets:manage`) brings such a reference in
([Grants](#grants)).

## Reference syntax

| Source | Reference                                     | Reads                                                        |
| ------ | --------------------------------------------- | ------------------------------------------------------------ |
| `env`  | `${env:EUDIPLO_ACME__SHOP_TOKEN}`             | A variable of the backend's environment                       |
| `vault`| `${vault:kv/eudiplo/acme/shop#token}`         | Key `token` of the secret `eudiplo/acme/shop` in KV mount `kv` |
| `vault`| `${vault:kv/eudiplo/acme/shop#token@3}`       | The same key in version 3 (KV v2 only)                        |

The source is lowercase, which tells a reference apart from a `${VAR}`
placeholder of a configuration file. A reference has no default value. Every
value of these fields that has the form `${<source>:…}` is read as a
reference, also when a configuration file wrote it as `$${…}`; it cannot be
stored as a literal API key.

In a configuration file (a file of a tenant folder, `info.json` and the
tenant's and the global `kms.json` included, or a document of a bundle), a
secret field that holds a whole `${NAME}` is read as the reference
`${env:NAME}`, so a file writes one syntax:
`"secret": "${EUDIPLO_ACME__SHOP_SECRET}"` is read when it is used and never
stored, while `${NAME}` in any other field is read once at import. A secret
field has no default: `${NAME:default}` there fails the file.

## A tenant's variables

A tenant's own variables are those whose names start with `EUDIPLO_`, the
tenant ID in upper case with `_` for each run of other characters, and two
underscores:

| Tenant ID   | Prefix                 | Example                                  |
| ----------- | ---------------------- | ---------------------------------------- |
| `acme`      | `EUDIPLO_ACME__`       | `EUDIPLO_ACME__SHOP_TOKEN`               |
| `acme-shop` | `EUDIPLO_ACME_SHOP__`  | `EUDIPLO_ACME_SHOP__CRM_URL`             |

The files of a tenant folder may name them as `${VAR}` placeholders, except
the tenant's keys `EUDIPLO_<TENANT>__KEY_…` ([a tenant's keys](#a-tenants-keys)),
and its secret fields as references. Of the other variables, a tenant may
name only `PUBLIC_URL`, as a placeholder:

- EUDIPLO reads only variables under the `EUDIPLO_` prefix for tenants, so
  its own settings, the cloud credentials of the instance and the variables of
  other software in the same environment are never a tenant's, whatever the
  tenant is called.
- The double underscore keeps tenants apart: `EUDIPLO_ACME__` does not cover
  `EUDIPLO_ACME_SHOP__…`, and the variables of the CLI and the Compose setup
  (`EUDIPLO_URL`, `EUDIPLO_CLIENT_SECRET`, …) belong to no tenant.
- Two tenant IDs that differ only in `-` and `_`, such as `acme-shop` and
  `acme_shop`, map to the same prefix. EUDIPLO refuses to create the second
  one with `409`. When both exist already, from a version before 11.0,
  neither has variables of its own and the startup logs an error; delete one
  of them. With several replicas, the other replicas give the remaining
  tenant its variables after their next restart.
- A tenant from before the tenant ID pattern of 10.0, such as `Acme`, maps
  the same way (`EUDIPLO_ACME__`), and collides with `acme` like any other
  pair.
- A value two tenants need is set once per tenant, for example
  `EUDIPLO_ACME__CRM_URL` and `EUDIPLO_BETA__CRM_URL`.

### A tenant's keys

The variables `EUDIPLO_<TENANT>__KEY_…` and the Vault secrets below
`<mount>/eudiplo/<tenant>/keys/` are kept to the private keys of key chains.
Only `d` of `keySource.jwk` and `keySource.activeJwk` may name them, such as
`${EUDIPLO_ACME__KEY_ROOT}` or `${vault:kv/eudiplo/acme/keys/signing#d}`, and
that `d` may name nothing else. A client that may write a webhook endpoint
therefore cannot send a private key to its own server.

- Any other field that names one is refused with
  `tenant 'acme' keeps it to the private keys of key chains (KeyChain:keySource.*.d), not <field>`.
- A `d` that names another reference, a bound grant included, is refused with
  `a key chain's private key is kept among the tenant's keys: name a variable starting with EUDIPLO_ACME__KEY_`
  or, for Vault, `…: name a secret below kv/eudiplo/acme/keys/`.
- A `${VAR}` placeholder that names one, in any field of any file of the
  tenant folder, is refused with
  `${EUDIPLO_ACME__KEY_ROOT} is a private key of tenant 'acme': only a key chain's keySource.jwk.d or keySource.activeJwk.d may name it, as a secret reference, since a placeholder in another field would copy the key into its value`.
  A whole `${EUDIPLO_ACME__KEY_ROOT}` in `d` is a reference, not a
  placeholder, and is accepted.
- A [bound grant](#grants) of a key chain's private key is refused: `d` names
  only the tenant's keys.

## Vault

`${vault:…}` references read from one HashiCorp Vault server, configured with
environment variables
([secret references settings](../reference/environment-variables.md#secret-references)):

```bash
SECRET_VAULT_ADDRESS=https://vault.example:8200
SECRET_VAULT_MOUNTS=kv:2,legacy:1      # KV mounts with their version, 1 or 2
SECRET_VAULT_AUTH=approle              # token (default) or approle
SECRET_VAULT_ROLE_ID=...               # with approle; SECRET_VAULT_TOKEN with token
SECRET_VAULT_SECRET_ID=...
```

`SECRET_VAULT_APPROLE_MOUNT` names another AppRole mount than `approle`,
`SECRET_VAULT_NAMESPACE` a Vault Enterprise namespace, and
`SECRET_VAULT_ALLOW_HTTP=true` allows an `http:` address for a host that is
not a loopback address. With `SECRET_VAULT_ADDRESS` set, a missing mount list
or credential stops the startup with the setting to set. Without it, every
`${vault:…}` reference is refused.

- **A tenant's Vault secrets** are those below `<mount>/eudiplo/<tenant>/`
  of every listed mount, such as `${vault:kv/eudiplo/acme/shop#token}` for
  `acme`. The tenant needs no grant for them. A tenant ID that is no single
  path segment, from before the tenant ID pattern of 10.0, has none. Those
  below `<mount>/eudiplo/<tenant>/keys/` are kept to private keys of key
  chains ([a tenant's keys](#a-tenants-keys)).
- **The instance's global files**, the global `kms.json`, may name every key
  of the listed mounts, and every variable that is no setting of EUDIPLO or
  is one of the few settings a global file may name
  ([variables a file can use](../reference/config-bundle-format.md#variables-a-file-can-use)).
  It needs no grant. It may not name a reference in the space of a tenant,
  below `<mount>/eudiplo/<tenant>/` or `EUDIPLO_<TENANT>__…`, even of a
  tenant that does not exist yet: a secret at `kv/eudiplo/global/…` would be
  handed to a tenant created with the ID `global`. Such a reference is
  refused with `lies among the references of a tenant (kv/eudiplo/<tenant>/), which a tenant created with that ID could name; keep the instance's secrets outside them`.
- **Other mounts** are never asked.
- **Operator secrets** that a tenant may use but not read belong outside
  `<mount>/eudiplo/`; a [bound grant](#grants) below it is refused.

Give EUDIPLO's token or AppRole read access to `<mount>/eudiplo/*` (for a
KV v2 mount `kv/data/eudiplo/*`) and to the operator secrets that the global
`kms.json` and the bound grants name, and nothing else.

## The policy file

The policy file lists the operator secrets a tenant may use in a bound field:
`tenants.<id>.bound`. EUDIPLO reads it once at startup and does not start
when it is invalid. It is not part of any tenant configuration and cannot be
changed through the API.

EUDIPLO reads `secret-policy.json` in `CONFIG_FOLDER`, next to the global
`kms.json`, if that file exists; there is no other location. Without the file,
each tenant may name its own variables and Vault secrets and nothing else.
Whoever can write the policy can grant secrets, so the root of
`CONFIG_FOLDER` belongs to the operator, as the global `kms.json` does: when
others can change the tenant folders, for example through a
[Git repository](tenant-folders-in-git.md), keep them from writing
`secret-policy.json`, for example by mounting the file read-only into the
folder.

```json
{
    "tenants": {
        "acme": {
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

The file has no other keys than `$schema` and `tenants`, and a tenant has no
other key than `bound`. Keys of earlier 11.0 previews stop the startup with
a message that names what replaced them:

| Key | Replaced by |
| --- | --- |
| `sources` | The `SECRET_VAULT_*` environment variables ([Vault](#vault)) |
| `instance` | Nothing: the global `kms.json` may name every variable that is no setting of EUDIPLO and every key of a listed Vault mount, outside the tenants' references (`EUDIPLO_<TENANT>__…`, `<mount>/eudiplo/<tenant>/`) |
| `env` | Nothing: a tenant's variables are those of its prefix |
| `vault` | Nothing: a tenant's Vault secrets are those below `<mount>/eudiplo/<tenant>/` |
| `templates` | Nothing: the files of a tenant folder may name `PUBLIC_URL` and the tenant's own variables |
| `tenants.*` | Nothing: each tenant's own references need no grant; give bound grants per tenant |

### Grants

A tenant's own variables and Vault secrets are its namespace: everything
inside is the tenant's, and it may send those values to any URL the
[outbound URL policy](../reference/webhooks.md#redirect-and-limits) allows. Put
only the tenant's own secrets there.

Inside a tenant, every client that may write a secret field other than the
[outbound fields](#outbound-fields) and the credentials of its KMS providers
can name any reference of the namespace there, whatever role guards the
field that names it now. The outbound fields, which send a value to an
address of the resource's choosing, name the namespace only through a secret
of the tenant. A KMS credential is sent to an address of its configuration
too, so through the API only a client with `secrets:manage` brings a
reference of the namespace into one
([KMS](kms.md#secret-references-in-a-tenant-kmsjson)). Where a value of the
namespace is sent is therefore decided by `secrets:manage`, by
`tenant:admin`, which includes it, or by the operator's files. Three further
exceptions are built in, and they hold for every secret field. The tenant's
[keys](#a-tenants-keys) are kept to the private keys of key chains, so no
other field can name them. A secret that the tenant's KMS configuration
names, as a reference or as a `${VAR}` placeholder, is kept to KMS provider
credentials, which only `kms:manage` may set. Writing a webhook endpoint,
attribute provider or other field that names it from the tenant's own
namespace is refused with `400`. A webhook endpoint or attribute provider
stored before the KMS configuration named it fails when it is sent and sends
nothing. While the tenant's KMS configuration cannot be read from the
database, no field
outside the KMS configuration may name a reference of the tenant's own
namespace, because EUDIPLO cannot tell which secrets it names. A
reference that one of the tenant's [secrets](secrets.md#sources) reads is
kept to that secret: no secret field of the tenant may name it, and a field
written before the secret existed fails when its value is used and sends
nothing. The fields that can name a secret do so with
`{ "secretRef": "<id>" }`. For any other secret that only some clients of a tenant may use,
define a [secret of the tenant](secrets.md) with a stored value, or use a
`bound` grant instead of the namespace.

- `tenants.<id>` names one tenant; there is no entry for every tenant.
- Exports name a tenant's secrets `${env:EUDIPLO_<TENANT>__…}`, its own
  variables, which need no grant; for an outbound field, the export writes a
  secret of the tenant that reads such a variable
  ([exported secrets](../reference/config-bundle-format.md#exported-secrets)).
- `bound` lists operator secrets a tenant may use but not read: the reference
  is accepted only in the listed fields and only while the field's URL has one
  of the listed origins. An origin is scheme (`http` or `https`), host and
  port only, as in a
  [secret's](secrets.md) `destinations`, and is compared as a URL writes it:
  `https://CRM.example:443` and `https://crm.example` are one origin, and an
  entry with a path, query, fragment or credentials is refused. Fields are
  written `<Kind>:<path>`:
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
  origins of both when they differ. The OAuth client secret of a KMS provider
  is sent to its token endpoint and the access token to `baseUrl`: list both
  origins too, or the tenant cannot store the provider.

EUDIPLO refuses a policy whose `bound` secret is a tenant's own, which that
tenant could send anywhere: a variable inside `EUDIPLO_<TENANT>__` of any
tenant, such as `EUDIPLO_ACME__TOKEN`, or a Vault secret below
`<mount>/eudiplo/`. It refuses a `bound` grant whose `fields` name a key
chain's private key, such as `KeyChain:keySource.*.d`
([a tenant's keys](#a-tenants-keys)). It also refuses a `bound` reference to a source the
instance does not have, such as `${vault:…}` without `SECRET_VAULT_ADDRESS`.

### Placeholders in tenant folders

A `${VAR}` placeholder in a file of a tenant folder, the tenant's `kms.json`
included, may name only `PUBLIC_URL` and the [tenant's own variables](#a-tenants-variables)
([variables a file can use](../reference/config-bundle-format.md#variables-a-file-can-use)).

- A file that names another variable fails the import of its tenant, as any
  refused placeholder does; other tenants continue. The log names the
  variable and the name to rename it to, such as
  `EUDIPLO_ACME__SHOP_URL` for `${SHOP_URL}` in a file of `acme`. Stored
  tenant KMS providers that name one outside a credential, because the
  variable was refused only after they were stored, do not load, and the
  tenant's key operations fail until they are replaced.
- Settings of EUDIPLO keep their own rules: `PUBLIC_URL` is always available,
  the others never.
- The global `kms.json` keeps its own rules, and the CLI resolves placeholders
  of a folder it sends from its own environment (`--allow-env`).
- A secret belongs in a secret field: there the placeholder is a
  [reference](#reference-syntax), read when it is used and never stored
  (outside the [outbound fields](#outbound-fields), which refuse it).

`eudiplo config validate tenants ./config` checks the placeholders and
secret references of every tenant folder against the tenant's own variables
and Vault secrets and, with a `secret-policy.json` in the folder (or
`--secret-policy <file>`), against its bound grants
([validate in CI](configuration-as-code.md#validate-in-ci)). It also refuses
a reference to the source of a secret document in the same tenant folder
(`secrets/*.json`); secrets that exist only on the backend are checked when
the folder is imported. It takes the
Vault mounts from `SECRET_VAULT_MOUNTS` of its own environment; without it,
every Vault reference is refused, as on a backend without Vault.
`eudiplo config secret-policy suggest ./config` prints the variables to
rename and the Vault secrets to move
([suggest renames and moves](#suggest-renames-and-moves)).

### Suggest renames and moves

`eudiplo config secret-policy suggest` lists what the files of a
configuration folder name outside each tenant's own references, and where to
move it:

```bash
eudiplo config secret-policy suggest ./config
```

- Every variable a tenant's files name outside its own, as a placeholder or
  as an `env` reference, is listed with the name to rename it to, such as
  `SHOP_NAME -> EUDIPLO_ACME__SHOP_NAME`. Rename it in the files and in the
  backend's environment.
- Every Vault reference outside the tenant's own secrets is listed with the
  path to move the secret to, below `<mount>/eudiplo/<tenant>/`. Move the
  secret in Vault and change the reference.
- A key chain's `d` that names something outside the
  [tenant's keys](#a-tenants-keys) is listed with a name among them:
  a variable is renamed to `EUDIPLO_<TENANT>__KEY_…`, such as
  `ROOT_D -> EUDIPLO_ACME__KEY_ROOT_D` or
  `EUDIPLO_ACME__ROOT_D -> EUDIPLO_ACME__KEY_ROOT_D`, and a Vault secret is
  moved below `<mount>/eudiplo/<tenant>/keys/`, such as
  `kv/eudiplo/acme/root -> kv/eudiplo/acme/keys/root`.
- What neither fixes is listed as a problem, such as a secret of the
  instance, a reference in an [outbound field](#outbound-fields) that no
  `bound` grant covers (use a secret of the tenant there instead), a
  reference that a `bound` grant or the tenant's `kms.json`
  keeps to other fields, another field or a placeholder that names the
  tenant's keys, a default in a secret field, or two folders whose IDs
  map to the same prefix. Folders whose names are no tenant IDs are skipped.
- The command changes no file, no environment and no Vault secret. It exits
  `1` while anything is left to rename, move or fix.
- `--format json` prints `policy` (the path of the policy file), `exists`,
  `renames`, `moves` and `problems`. A problem names its `file` and, when it
  is about one value, its `path`: the JSON pointer of the value from the
  root of the file.

## When a value is read

- **Writing.** Creating or updating a webhook endpoint, an attribute provider,
  the authorization servers of the issuance configuration or a tenant
  `kms.json`, through the API, a bundle or a configuration folder, checks the
  reference against the policy without reading it. A bundle plan already
  reports a refused reference of a `kms.json` (`KMS_SETTING_REFUSED`), a
  client secret, private key of a key chain or value of a stored secret
  whose reference is refused or has no value (`SECRET_REFERENCE_REFUSED`,
  the references a plan reads), and
  a default in a secret field (`SECRET_FIELD_DEFAULT`), and blocks a refused
  reference in an [outbound field](#outbound-fields) (`SECRET_REFERENCE_REFUSED`)
  without reading it, so neither the bundle nor, at startup, the tenant
  folder that holds it is imported. Through the API, a refused or malformed
  reference is answered with `400`. A
  `kms.json` of a folder is the operator's file and is not checked at
  startup: a refused reference in it, or one whose variable is unset, fails
  when a key operation uses it
  ([KMS](kms.md#secret-references-in-a-tenant-kmsjson)).
  Changing only the `url` (or `upstream.issuer`) checks it again, so a bound
  reference cannot follow the resource to a new address.
- **Importing a key chain.** A reference in `d` is read once, when the
  `KeyChain` document is applied, and the key is stored as if the document
  had held it. A plan blocks the document while the reference is refused or
  has no value (`SECRET_REFERENCE_REFUSED`), unless it leaves the key chain
  unchanged, and an import answers `400`.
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

A tenant can also define secrets as resources of their own:
[Secrets of a tenant](secrets.md).

## What EUDIPLO shows

A reference is no secret. Responses of the webhook endpoint, attribute
provider, issuance configuration and tenant KMS configuration API show it as
written, and so do the audit log entries of the first three (the audit log
records only the field names of a KMS configuration, see
[Audit log](logging.md#audit-log)); a literal API key stays
`<redacted>` in responses and `[REDACTED]` in the audit log, as does a
literal upstream client secret. A
[configuration export](configuration-as-code.md#export-a-tenant) still replaces
a stored value with a reference to one of the tenant's own variables, in an
outbound field through a secret of the tenant, and keeps a stored reference as written ([exported secrets](../reference/config-bundle-format.md#exported-secrets)). Sessions keep only the ID of a configured webhook endpoint, so
neither the reference nor the value is copied into session data.
