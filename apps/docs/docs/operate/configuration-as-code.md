---
title: Configuration as Code
---

# Configuration as Code

Keep tenant configuration in files, validate it in CI, and move it between
instances with reviewed plans. The file layout, envelope, versions and plan
semantics are specified in the [config bundle format](../reference/config-bundle-format.md).
The [Manage an instance with the CLI](../cookbooks/manage-with-cli.md) cookbook
walks through a tenant folder from creation to CI.

## Configuration model

A tenant's configuration (credential, issuance and presentation configs, key
chains, clients, trust lists, KMS settings, …) consists of JSON
documents with a `$schema`, optional `metadata` and the `spec`. The backend
stores them in the database. They get there in three ways:

| Way                     | Use it for                                     | Ownership after the write   |
| ----------------------- | ---------------------------------------------- | --------------------------- |
| Startup import          | Tenant folders in `CONFIG_FOLDER`, GitOps      | `file-managed`              |
| Bundle import (API/CLI) | Promoting a tenant between instances           | `file-managed`              |
| Management API, web client | Ad-hoc changes                              | `unmanaged`                 |

A `file-managed` resource rejects API and web client edits with `409 Conflict`,
so a later import cannot silently overwrite manual changes. Detach it to edit it
by hand:

```bash
curl -X POST "$EUDIPLO_URL/api/config-bundles/resources/PresentationConfig/age-check/detach" \
  -H "Authorization: Bearer $EUDIPLO_TOKEN"
```

A detached resource has the ownership `detached` and stays detached while you
edit it. The startup import skips it with the warning `RESOURCE_DETACHED`, and
the rest of the tenant is still imported. This also holds for the tenant
settings in `info.json` (resource `Tenant/tenant`), such as the session and
status list settings; the log names it as `Tenant 'tenant'`. The default key
chains (`access` and `authorizationServer`) are a resource of their own,
`KeyChainDefaults/defaults` in `key-chain-defaults.json`, so they are detached
and reattached apart from them.

To keep your edits, write them into the tenant folder with
[`eudiplo config pull`](tenant-folders-in-git.md#pull-changes-made-in-the-web-client),
which shows how each file differs before it overwrites it, deploy the folder,
then reattach the resource.

To discard your edits and return to the file version, reattach the resource. Plan
first, review the changes, then apply with the plan's fingerprint:

```bash
curl -X POST "$EUDIPLO_URL/api/config-bundles/resources/PresentationConfig/age-check/reattach/plan" \
  -H "Authorization: Bearer $EUDIPLO_TOKEN"
curl -X POST "$EUDIPLO_URL/api/config-bundles/resources/PresentationConfig/age-check/reattach?planFingerprint=$FINGERPRINT" \
  -H "Authorization: Bearer $EUDIPLO_TOKEN"
```

Reattaching reads the resource from the tenant folder in `CONFIG_FOLDER`,
applies it, and makes the resource `file-managed` again. Its stored generation
becomes the file's generation, so later startups apply the folder again.

Both endpoints first read and upgrade the files of the requested kind in the
tenant folder, for example every file in `clients/` for a `Client`, as the
startup import does; reattaching `Tenant/tenant` reads only `info.json`. Files
of other kinds are not read, so a broken trust list file does not block
reattaching a client. If a file of the requested kind cannot be imported, for
example a trust list file of 9.x without `contactUri` and `website` when you
reattach a trust list, they answer `400` with the code
`CONFIG_FOLDER_INVALID`. The answer names every file that cannot be imported,
not only the first, so that you can fix them all at once: `files` holds one
entry per file, in the order the files are read, each with the `file` relative
to the tenant folder, its `message` and the blocking `issues` of that file,
each with the JSON pointer `path`, the issue `code` and the `resource`, in the
shape the [plan](#plan-and-import) of a bundle uses for a `blocked` item.
`file` and `issues` at the top level are those of the first file, and
`message` joins the messages of all files with ` | `. A file without the document envelope
(`$schema`, `metadata`, `spec`), other than `kms.json`, gets one issue
`BARE_CONFIG_FILE` that tells you to run `eudiplo config upgrade`
([Upgrade old files](#upgrade-old-files)). Another file that cannot be read as a
document, for example one that is no JSON, holds another resource kind or has
an unresolved `${VAR}` placeholder, gets one issue `CONFIG_FILE_INVALID`. Both
have the reason as their `message`, an empty `path` and no `resource`. The startup
import logs the same `message` as `Failed to import tenant`, without an
operation report, since nothing was applied. Fix the files and plan again:

```json
{
  "errorCode": "CONFIG_FOLDER_INVALID",
  "message": "trust-lists/eaa.json: TRUST_LIST_CONTACT_URI_MISSING in TrustList/eaa at /spec/entities/0/info/contactUri: Add contactUri: ...; TRUST_LIST_WEBSITE_MISSING in TrustList/eaa at /spec/entities/0/info/website: Add website ...",
  "file": "trust-lists/eaa.json",
  "issues": [
    {
      "severity": "required-input",
      "code": "TRUST_LIST_CONTACT_URI_MISSING",
      "path": "/spec/entities/0/info/contactUri",
      "message": "Add contactUri: ...",
      "resource": { "kind": "TrustList", "id": "eaa" }
    },
    {
      "severity": "required-input",
      "code": "TRUST_LIST_WEBSITE_MISSING",
      "path": "/spec/entities/0/info/website",
      "message": "Add website ...",
      "resource": { "kind": "TrustList", "id": "eaa" }
    }
  ],
  "files": [
    {
      "file": "trust-lists/eaa.json",
      "message": "trust-lists/eaa.json: TRUST_LIST_CONTACT_URI_MISSING in TrustList/eaa at /spec/entities/0/info/contactUri: Add contactUri: ...; TRUST_LIST_WEBSITE_MISSING in TrustList/eaa at /spec/entities/0/info/website: Add website ...",
      "issues": [
        { "severity": "required-input", "code": "TRUST_LIST_CONTACT_URI_MISSING", "...": "as above" },
        { "severity": "required-input", "code": "TRUST_LIST_WEBSITE_MISSING", "...": "as above" }
      ]
    }
  ]
}
```

The web client lists ownership and offers **Detach** and **Reset to file**, and
for clients from the config folder **Apply from file**, under
**Settings > Config Portability** (shown to a tenant's clients and users with
`tenant:admin`, which `tenants:manage` includes). Its resource table filters by kind and
ownership and searches its Resource and Source columns; the select-all checkbox
in the table header and **Detach selected** act only on the `file-managed` rows
the filters show. On the screens of a `file-managed` resource it shows a lock
notice and disables editing and deleting, also for clients that only have the
role managing that resource, such as `issuance:manage` for credential configs.

## Provision tenants from a folder

Mount a config root with one folder per tenant and enable the startup import:

```env
CONFIG_FOLDER=/app/config
CONFIG_IMPORT_MODE=create
```

| `CONFIG_IMPORT_MODE` | On every start                                                                      |
| -------------------- | ----------------------------------------------------------------------------------- |
| `disabled` (default) | Nothing is imported                                                                 |
| `create`             | Creates missing resources, leaves existing ones untouched                           |
| `upsert`             | Creates missing and updates existing resources                                      |
| `replace`            | Like `upsert`, and deletes resources this folder created earlier but no longer contains |

If a resource in the folder has a lower `metadata.generation` than the stored
one, it was changed through the API or web client. The startup import skips it
with the warning `STALE_GENERATION` and imports the rest of the tenant. Reattach
the resource to apply the file version, or raise `metadata.generation` in the
file to at least the stored generation shown under **Settings > Config
Portability**.

A tenant folder whose plan has a `blocked` item is not imported on that start:
none of its files is applied, the other tenants are imported and the backend
starts. The log names each blocking issue in the error `Failed to import
tenant: Configuration bundle has blocking issues`. In `replace` mode this
includes a file you removed while other configuration still names its resource,
for example with `PRESENTATION_CONFIG_IN_USE` or `KEY_CHAIN_IN_USE`.

A folder of a tenant that does not exist yet is imported only if it contains
`info.json`. With Keycloak, it is skipped with an error when a
[deleted tenant](keycloak.md#5-delete-a-tenant) had the ID and its accounts are
still there. String values can reference environment variables as `${VAR}` or
`${VAR:default}`; a placeholder without a default whose variable is unset
fails the import of that tenant while other tenants continue. A
whole `${VAR}` in a secret field is a secret reference instead, read when the
value is used ([when a value is read](secret-references.md#when-a-value-is-read)). A
placeholder of a tenant folder can name only `PUBLIC_URL` and the
[tenant's own variables](secret-references.md#a-tenants-variables), those
that start with `EUDIPLO_<TENANT>__`, such as `${EUDIPLO_ACME__SHOP_URL}` in a
file of `acme`, never a variable that configures EUDIPLO itself, such as
`MASTER_SECRET`
([placeholders in tenant folders](secret-references.md#placeholders-in-tenant-folders));
any other variable fails the import of that tenant too. In a secret field, a
whole `${EUDIPLO_ACME__…}` is a [secret reference](secret-references.md),
read when it is used and never stored; the
[outbound fields](secret-references.md#outbound-fields) refuse it and name a secret of
the tenant instead. One start
names every file that cannot be read this way
([variables a file can use](../reference/config-bundle-format.md#variables-a-file-can-use)).
Restart the backend to apply changed files. The folder layout is listed in the
[format reference](../reference/config-bundle-format.md#tenant-folder-layout).

With `OIDC_PROVIDER=generic`, the identity provider manages the clients, so
leave `clients/` out of the folder: a client file fails the import of its
tenant, and the other tenants are still imported. Create the clients in the
identity provider
([details](../reference/config-bundle-format.md#clients-with-another-identity-provider)).

### Clients with generated secrets

A client file with `"secret": "!generate"` gets a random secret when it is first
imported from this folder or the content of its file changes, but a startup import cannot return it. The backend
writes a warning to its application log (not to the audit log) that names the
client, never the secret:

```text
[acme] Client 'shop-backend' got a generated secret ("secret": "!generate"), which a startup import does not show. ...
```

To get a secret you can use, apply the client from the file again: choose
**Apply from file** in its row under **Settings > Config Portability**, or
reattach it through the API as above, with `Client/shop-backend` in the path.
The client stays `file-managed`, its old secret stops working, and the new one
is shown once in the result. Later startups keep the secret while the content of the
file does not change; a newer `$schema` alone, as `eudiplo config upgrade`
writes it, keeps it too. To skip this step, give the secret as a
[secret reference](secret-references.md), for example
`"secret": "${env:EUDIPLO_ACME__SHOP_BACKEND_SECRET}"`, one of the tenant's
own variables, which needs no grant. EUDIPLO reads the value when the file is applied and stores only its hash. A
restart does not apply an unchanged client file again, so after you rotate the
variable apply the client from its file (**Apply from file** under
**Settings > Config Portability**, or a reattach).

## Validate in CI

The CLI validates tenant folders against the same schemas as the backend,
without a running instance:

```bash
eudiplo config validate tenants ./config --format json   # every tenant folder
eudiplo config tenant validate acme --config-directory ./config
eudiplo config upgrade ./config --check                  # exit 1 if a file needs an upgrade
```

The commands exit non-zero on any invalid document, which is enough for a CI
gate. Each error names its file and, when it is about one value, its `path`:
the JSON pointer of the value from the root of the file as written,
`/spec/auth/config/value` in a document as in an import plan, and
`/providers/0/vaultToken` in a bare `kms.json`. A missing property is reported
at the object that lacks it (`/` for the root). The backend runs a few checks
on top that the schemas cannot express,
such as the check of a presentation configuration's registration certificate,
so an import can still fail on a folder that passed validation. Like the
backend, the validator resolves `${VAR}` placeholders from its environment and
fails on one without a value or default, so give the CI job a dummy value for
each; the real secrets stay on the instance. Of the rules on
[which variables a file can use](../reference/config-bundle-format.md#variables-a-file-can-use),
the validator checks those it can know: it fails on every variable other
than `PUBLIC_URL` and the
[tenant's own variables](secret-references.md#a-tenants-variables), with the
backend's reason and the name to rename it to, and on two tenant folders whose
IDs map to the same prefix. It does not know the variables that configure
EUDIPLO itself; the backend refuses those on import. In a
[secret](secrets.md) of `secrets/`, it fails on each entry of `destinations`
that is no origin (scheme, host and port only), at
`/spec/destinations/<index>` and with the backend's reason.

The validator also checks every [secret reference](secret-references.md)
(`${env:…}`, `${vault:…}`, and a whole `${VAR}` in a secret field) against
the tenant's own variables and Vault secrets and the
[bound grants](secret-references.md#grants) of the instance's secret policy,
with the rules of the backend, and reports each reference the backend would
refuse with its reason, such as
`/spec/secret: ${vault:kv/shop#key} is refused: no grant of tenant 'acme' covers it; name a secret below kv/eudiplo/acme/, which is the tenant's own`.
It takes the Vault mounts from `SECRET_VAULT_MOUNTS` of its own environment,
as the backend does; without it, every `${vault:…}` reference is refused.
For a tenant or global `kms.json`, the backend refuses such a reference when
a key operation uses it rather than at startup; the validator reports it
all the same. `validate tenants` checks the references of the global
`kms.json` in the configuration folder with the rules of the instance and
reports them as `instance (global kms.json)`. Of the rest of that file it
checks only `tenants` of its providers (a non-empty list of tenant IDs, none
on a `db` or the default provider) and warns about an ID without a tenant
folder ([assign providers to tenants](kms.md#assign-providers-to-tenants)).
The JSON report holds the result in `instance` (`valid`, `errors[]`,
`warnings[]`), and `valid` and `summary.errors` count it. The CLI
checks the policy file with the backend's rules and stops on a file the
backend would refuse. It cannot see two things the backend checks at
startup: a grant or reference that names a setting of EUDIPLO itself, and
whether the Vault address and credentials are set. To list the variables to
rename and the Vault secrets to move, see
[suggest renames and moves](secret-references.md#suggest-renames-and-moves). A file the backend skips does not
fail validation: a `registrar.json` left from the removed sandbox registrar
integration prints `warning registrar.json: …` under its tenant, and the JSON
report lists it in the tenant's `warnings[]` (`file`, `message`).
`eudiplo config upgrade --check` counts such a file as needing an upgrade and
exits `1` until it is deleted. A workflow
that validates every tenant folder and checks for pending upgrades:

```yaml title=".github/workflows/config.yml"
jobs:
  validate:
    runs-on: ubuntu-latest
    env:
      EUDIPLO_ACME__SHOP_URL: https://shop.example   # one per ${VAR} placeholder
      SECRET_VAULT_MOUNTS: kv:2                      # as on the instance, for ${vault:…} references
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npx @eudiplo/cli@12 config validate tenants ./config --secret-policy ./secret-policy.json
      - run: npx @eudiplo/cli@12 config upgrade ./config --check
```

`--secret-policy` takes a copy of the instance's secret policy file
(`secret-policy.json` in its `CONFIG_FOLDER`); without it, the CLI reads
`secret-policy.json` of the configuration folder that holds the tenant folders
(the folder given to `validate tenants`, the parent of the one given to
`validate tenant`) if it exists, and says so. When the repository does not
hold the instance's policy, pass a copy with `--secret-policy`, so that the
job refuses the references the backend refuses; the file holds no secret.
Without a policy file the CLI checks the folder as an instance without one:
each tenant may name `PUBLIC_URL`, its own variables and, with
`SECRET_VAULT_MOUNTS` set, its own Vault secrets. For such an instance, pass `--no-secret-policy`, so that a
`secret-policy.json` in the configuration folder is not read. Given both
flags, the last one wins. Use the CLI major version that matches your backend: 10.x and 11.0 read `$${`
in `config plan` and `config import` differently
([Escaped placeholder text](../upgrade/10.x-to-11.0.md#operators-and-integrators-exports-write-placeholder-text-in-an-escaped-form)). For completion and inline
validation in VS Code, run `eudiplo config editor setup` in the repository; it
copies the schemas of the installed CLI to `.vscode/eudiplo-schemas/` and adds
the file associations to `.vscode/settings.json`.

## Export a tenant

Bundle commands act on one tenant and need a token bound to that tenant with the
`tenant:admin` role (or `tenants:manage`). The tenant-less root client cannot
export. Create an admin client for the tenant once, for example with
`POST /api/tenant` and `"roles": ["tenant:admin"]` (see
[Tenants and access](tenants-and-access.md#create-a-tenant)), then:

```bash
export EUDIPLO_TOKEN="$(curl -s -X POST https://eudiplo.example.com/api/oauth2/token \
  -d grant_type=client_credentials -d client_id=acme-admin -d client_secret="$SECRET" \
  | jq -r .access_token)"

eudiplo config export --instance production --output acme.zip
```

The export never contains secrets or database-held private keys. It replaces
secrets with secret references such as `${env:EUDIPLO_ACME__CLIENT_SHOP_BACKEND_SECRET}`
in the tenant's own namespace
([exported secrets](../reference/config-bundle-format.md#exported-secrets)) and private keys with
`keySource: { "type": "required" }`, and lists both as requirements in
`manifest.json`; supply the values on the target instance or let the import
generate them (see
[secret and key policy](../reference/config-bundle-format.md#secret-and-key-policy)).

To keep a tenant in Git as a tenant folder instead of a bundle, see
[Keep a tenant in Git](tenant-folders-in-git.md).

## Download one resource

**Download configuration** on the page of a credential, issuance or
presentation configuration, a webhook endpoint, an attribute provider, a trust
list or a key chain saves the resource as a document named `<id>.json`, ready
for the config folder. The API is
`GET /api/config-bundles/resources/<kind>/<id>/document`
([single resources](../reference/config-bundle-format.md#single-resources)).
Secrets are secret references to environment variables in the tenant's
namespace, as in a bundle export; the Web Client names the variables after the
download. Set them in the backend's environment; they are the tenant's own
variables and need no grant
([exported secrets](../reference/config-bundle-format.md#exported-secrets)).
The API key of a webhook endpoint or attribute provider, an upstream client
secret and the status list publication key name a secret of the tenant
instead, `{ "secretRef": "<id>" }`, whose document is not in the file; the Web
Client names those secrets. Import the file together with the bundle export's
`Secret` documents, or after creating the secrets.
**Choose bundle or document** under **Settings > Config Portability** also
takes the file and plans it like a bundle with that one resource. A key chain document
needs `keys:export`, which `tenant:admin` includes. It contains the private
keys of a `db` key chain only when the operator sets
`KEY_CHAIN_PRIVATE_KEY_EXPORT=true`; otherwise its `keySource` is `required`,
as in a bundle, and the Web Client says so after the download.

**JSON View** on the edit page of the issuance configuration and on the create
and edit pages of a credential or presentation configuration, a webhook
endpoint and an attribute provider also takes the file: paste it whole, and
the editor shows its `spec`. Nothing is stored until you apply the changes and
save the page. An edited resource keeps its ID, whatever ID the file has. JSON
View names the settings of the file that the page cannot set, such as
`skewSeconds` of a presentation configuration or `disabled` of a credential
configuration, unless the file has the default value; an edited resource keeps
its stored value of them. An import under **Settings > Config Portability**,
which needs `tenant:admin`, applies every setting. JSON View takes only the
current format version; import an older file there, or
[upgrade it](#upgrade-old-files) first.
Placeholders such as `${EUDIPLO_ACME__SHOP_URL}` are not filled in, as they are
in the config folder; replace them with the values. An image the file names by
file name has to be uploaded in the tenant already, or it is left out.

## Upgrade old files

After a backend upgrade, files and bundles in an older format keep working on
import, but upgrade them in your repository to stay on the current schemas.
The exception are trust list files: those of 9.x (format v1) lack the web
site that 10.0 requires, and those of 10.x (format v2) lack the scheme
information and the profile that 11.0 requires, so their import and
`eudiplo config upgrade` stop until you rewrite them as v3
([Lists stored by 10.x](../trust/trust-list-profiles.md#lists-stored-by-10x),
[Upgrading from 10.x to 11.0](../upgrade/10.x-to-11.0.md#integrators-operators-and-wallets-managed-trust-lists-profiles-and-scheme-information)).
Another: from 11.0, files of a tenant folder without the document envelope
(*bare* files, which hold only the `spec`) no longer import, except
`kms.json`. Run `eudiplo config upgrade` on the folder to turn them into
documents of the version 10.x read them as
([document envelope](../reference/config-bundle-format.md#document-envelope)).

```bash
eudiplo config upgrade acme.zip --dry-run
eudiplo config upgrade acme.zip --output acme-upgraded.zip
eudiplo config upgrade ./config --output ./config-upgraded --diff
```

The command writes to a separate output, never invents missing security-relevant
values, and leaves the output untouched when validation fails. A bundle exported
by a newer release cannot be imported into a release that does not know its
format versions, for example a 10.0 bundle into 9.x
([format versions](../reference/config-bundle-format.md#resource-types-and-versions)).

## Plan and import

Always review the server-side plan, then import exactly that plan:

```bash
eudiplo config plan acme-upgraded.zip --instance staging --mode upsert --diff --output plan.json
eudiplo config import acme-upgraded.zip --instance staging --mode upsert --plan plan.json
```

The plan lists every resource as `create`, `update`, `unchanged`, `skip`,
`delete` or `blocked`, with its field changes (secrets redacted). A plan with a `blocked` item
cannot be applied: fix the reported issue (missing secret, stale generation,
unknown reference, including an OpenID Federation trust anchor that is not
registered, client ID used by another tenant, a deleted trust list or trust
anchor that a configuration still uses) and plan again. A plan
that grants roles beyond the caller's own, changes a client with more roles,
or creates a client that takes over a Keycloak client with more roles, answers
`403` ([granting roles](../reference/roles.md#granting-roles)). The import sends the plan's fingerprint; if
the bundle, the mode or the target configuration changed in between, it fails
with `CONFIG_PLAN_STALE` before writing anything.

`config plan` prints the plan as JSON; `--format text` (or its alias `--diff`)
prints one line per resource with its field changes instead.

`config plan` and `config import` also take a tenant folder instead of a
bundle; see [Keep a tenant in Git](tenant-folders-in-git.md#plan-and-import-the-folder).

The web client does the same under **Settings > Config Portability**:
**Plan and validate** lists each changed field with its current value and its
value after the import, marking secrets as `secret`, values whose type changes
as `changed`, and values the import deletes as `removed`, and **Apply bundle**
imports that plan. It asks for confirmation before applying a plan that removes
stored values, and before every `replace` import.

`replace` deletes resources that the same bundle source created earlier and the
bundle no longer contains. The plan blocks deleting a trust list that a
configuration surviving the import still references, including a configuration
created through the API or Web Client (`TRUST_LIST_IN_USE`, see
[Delete a trust list](../trust/trust-lists.md#delete-a-trust-list)),
deleting a federation trust anchor whose entity ID such a configuration still
names (`FEDERATION_TRUST_ANCHOR_IN_USE`, see
[Delete a trust anchor](../trust/federation.md#delete-a-trust-anchor)),
or deleting a key chain (`KEY_CHAIN_IN_USE`, see
[Delete a key chain](../trust/keys-and-certificates.md#delete-a-key-chain)), a
presentation configuration (`PRESENTATION_CONFIG_IN_USE`, see
[Delete a configuration](../presentation/configure-verification.md#delete-a-configuration))
or a webhook endpoint (`WEBHOOK_ENDPOINT_IN_USE`, see
[Delete an endpoint](../reference/webhooks.md#delete-an-endpoint)) that such a
configuration names. A field that a document leaves out keeps its stored value
and still counts. The plan does not block deleting an attribute provider that
such a configuration still names.

`replace` needs its own plan and an explicit confirmation:

```bash
eudiplo config plan acme.zip --instance staging --mode replace --output replace-plan.json
eudiplo config import acme.zip --instance staging --mode replace \
  --plan replace-plan.json --confirm-replace
```

Client secrets generated during the import (`"secret": "!generate"`) are
returned once in the import result; store them immediately. The client keeps its
secret on later imports of the same document from the same source; change the
document or raise `metadata.generation` to get a new one
([details](../reference/config-bundle-format.md#import-modes-and-plan-actions)).
A startup import cannot return the secret; see
[clients with generated secrets](#clients-with-generated-secrets).

## Plans, locks and recovery

One configuration writer per tenant runs at a time, across all replicas. Imports,
config API edits, key imports (`POST /api/key-chain/import`) and asset uploads
take this lock; issuance, presentations and
status updates continue. A request that finds the lock taken answers `409`
with the code `CONFIG_WRITER_ACTIVE`: retry it, or recover an interrupted
operation as described below.

An import is not one transaction. If a step fails, the API returns
`CONFIG_APPLY_FAILED` with an ordered report: completed steps stay applied, the
failed step may be partial, later steps (including deletions) do not run.
Inspect the affected resources, fix the cause, and plan again.

`eudiplo config import` shows that report as one line per resource and exits
with `1`:

```text
Import stopped at resource TrustList/eu: 2 completed, 1 failed, 2 not started.
  completed images/logo.jpg
  completed KeyChain/signing
  failed    TrustList/eu
  pending   PresentationConfig/pid
  pending   Client/legacy (delete)
Completed resources stay applied; the failed one may have partial effects.
Inspect the report with: eudiplo config operations 708f0de1-…
Then run plan again before retrying.
```

The full report goes to standard output as JSON. It includes any client secrets
generated before the failure (`generatedSecrets`); they are not shown again, so
store them immediately. Progress is also stored in the database:

```bash
eudiplo config operations --instance staging                 # latest 50 operations
eudiplo config operations <operation-id> --instance staging  # one report
```

If the backend crashed during an import, the operation stays `running` and keeps
the tenant lock. Make sure the original process is stopped on every replica,
then release the lock:

```bash
eudiplo config recover <operation-id> --instance staging --confirm-worker-stopped
```

Recovery marks the operation `interrupted`; it does not undo or replay steps.
Check the resource the report shows as `running`, then create a new plan. Rotate
any client secret whose import response was lost.
