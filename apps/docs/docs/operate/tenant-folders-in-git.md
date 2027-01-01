---
title: Keep a Tenant in Git
---

# Keep a Tenant in Git

Export a tenant from a running instance as a
[tenant folder](../reference/config-bundle-format.md#tenant-folder-layout),
commit it, plan and import changes to it from the folder, and pull changes
made in the web client back into it. Bundles, plans and
ownership are explained in [Configuration as code](configuration-as-code.md);
this page uses the same commands and token
([Export a tenant](configuration-as-code.md#export-a-tenant)).

## Export the tenant as a folder

End `--output` with a slash, or name an existing empty directory:

```bash
eudiplo config export --instance production --output ./config/acme/
```

Any other `--output` writes a bundle file: JSON for `.json`, a ZIP otherwise,
also without an extension.

- **Names.** Files are named after the resource ID (`clients/<clientId>.json`,
  `key-chains/<id>.json`, `issuance/issuance.json`, …). An ID that is no valid
  file name on every system, that is longer than 80 characters or that differs
  from another only in case gets a short hash suffix; the ID inside the
  document is what counts.
- **Stable output.** Keys are sorted and indented by two spaces, so exporting
  the same configuration again writes the same files and `git diff` shows only
  real changes.
- **Secrets.** Secret references and `keySource: { "type": "required" }` are
  written as the export has them
  ([exported secrets](../reference/config-bundle-format.md#exported-secrets)). Instead of a `manifest.json`, the command lists each
  value to supply with its file:

  ```text
  2 value(s) to supply before this folder can be imported:
    clients/portal.json /spec/secret: ${env:EUDIPLO_ACME__CLIENT_PORTAL_SECRET} (CLIENT_SECRET_REQUIRED)
    key-chains/signing.json /spec/keySource: private key (PRIVATE_KEY_REQUIRED)
  ```

- **Target.** The directory must not exist or must be empty; the folder is
  written in full or not at all. Name it after the tenant: the startup import
  takes the tenant from the folder name, and a CLI import uses it as the
  bundle source.

## Plan and import the folder

`config plan` and `config import` take the folder in place of a bundle:

```bash
eudiplo config plan ./config/acme --instance staging --mode upsert --diff --output plan.json
eudiplo config import ./config/acme --instance staging --mode upsert --plan plan.json
```

1. The CLI validates the folder offline, like
   [`eudiplo config tenant validate`](configuration-as-code.md#validate-in-ci).
   A folder with errors exits with `1` and is not sent, and so is a folder
   with a symbolic link that points outside it or does not resolve. The
   rules on which variables a file of `CONFIG_FOLDER` can use
   (the [tenant's own variables](secret-references.md#a-tenants-variables))
   do not apply to placeholders here, because the CLI fills them in
   (step 2).
2. It fills in the `${VAR}` placeholders you wrote from the variables named
   in `--allow-env` (see below), for example
   `--allow-env SHOP_URL` for `"url": "${SHOP_URL}/hooks"`. It leaves the
   secret references of an export, such as `${env:EUDIPLO_ACME__CLIENT_PORTAL_SECRET}`,
   and a whole `${VAR}` in a secret field, which is the reference
   `${env:VAR}`, to the backend, which reads them from its own environment:
   set the variable there; the tenant's own variables need no grant
   ([exported secrets](../reference/config-bundle-format.md#exported-secrets)). A placeholder without a value is named in a
   warning and sent as it is; the plan blocks that resource with
   `SECRET_REQUIRED` until the variable is set and named. One inside a
   longer value is stored as text, and the plan warns with
   `PLACEHOLDER_STORED_AS_TEXT`. In the folder's
   `kms.json`, fill in every placeholder outside a credential: the API
   accepts none there
   ([placeholders in a tenant `kms.json`](kms.md#placeholders-in-a-tenant-kmsjson)).
   A credential, like every secret field (such as a client's `secret` or a
   key chain's `d`), is sent as the reference
   `${env:VAR}`, even when `--allow-env` names the variable: name a variable
   of the tenant, `EUDIPLO_<TENANT>__…` (`EUDIPLO_<TENANT>__KEY_…` for a key
   chain's `d`, see [a tenant's keys](secret-references.md#a-tenants-keys)),
   and set it on the backend. API keys, upstream client secrets and
   `secretAccessKey` in `info.json` name such a variable only through a
   secret of the tenant ([outbound fields](secret-references.md#outbound-fields)).
   It also refuses a `pkcs11` provider, mTLS authentication and an `aws-kms`
   provider without credentials there, which only the global `kms.json` holds
   ([files and AWS credentials only in the catalogue](kms.md#files-and-aws-credentials-only-in-the-catalogue)),
   and a provider whose server the outbound URL policy refuses
   ([servers in a tenant `kms.json`](kms.md#servers-in-a-tenant-kmsjson)).
3. It sends the folder as a bundle archive, `info.json` and `images/` included.
   The bundle is the same for the same files and environment, so the import
   matches the reviewed plan. `$${` stays as it is and a filled-in value that
   contains `${` is sent as `$${`, except in `kms.json`, which has no escaped
   form. Before it sends the folder, the CLI reads the backend's version
   from `/api/version` and warns when the backend is 10.1.0 or older: such a
   backend stores `$${` as it is, so values containing `${` or `$${` are
   stored differently. Upgrade the CLI and the backend together
   ([upgrade notes](../upgrade/10.x-to-11.0.md#operators-and-integrators-exports-write-placeholder-text-in-an-escaped-form)).

The tenant comes from the access token, not from the folder name.

Planning a freshly exported folder against the same instance, whose backend
has the exported variables set, shows every resource as `unchanged`: a client compares the
value of its reference with the stored hash, and stays `unchanged` only while
the variable holds the secret the client already has; with another value it
shows an `update` that replaces the client's secret. A resource that stored a literal
API key or credential shows one `update`, which replaces the literal with the
reference. A key chain with `"type": "required"` is blocked with
`PRIVATE_KEY_REQUIRED`, as when the bundle export itself is planned. A client
whose variable has no value is blocked with `SECRET_REFERENCE_REFUSED`: set
it, or replace the reference with the value
([exported secrets](../reference/config-bundle-format.md#exported-secrets)).

## Pull changes made in the web client

A resource you [detached](configuration-as-code.md#configuration-model) and edited in the
web client differs from its file. `config pull` shows the difference and, after
you confirm, writes the instance's version into the folder:

```bash
eudiplo config pull ./config/acme --instance production
```

```text
presentation/age-check.json: changed (PresentationConfig/age-check, detached)
  /metadata/generation: (absent) -> 4
  /spec/description: "Age check" -> "Age check for the shop"
Overwrite presentation/age-check.json? [y/N]:
```

The folder must exist and be named after the tenant of the token; to write a
new folder, use `config export`. The command needs the same token as the
export and, like it, exports the tenant: each run, also with `--check`, adds a
`config_bundle_exported` entry to the audit log.

- **Which resources.** Without further arguments, the resources with the
  ownership `detached`. `--all` compares every resource of the tenant. To pull
  single resources whatever their ownership, name them as `<Kind>/<id>` after
  the folder, for example `PresentationConfig/age-check`; `--all` and names
  exclude each other, and a name the tenant does not have is refused.
- **Files.** A resource is matched to its file by the ID in the file, not by
  the file name. One without a file is written as a new file, named as the
  export names it, with the `$schema` and `metadata` of the export. If that
  name is taken by a file that holds something else or cannot be read, or by
  a symbolic link, the pull stops and names the file. Another file that cannot
  be read as a document of its kind is named in a warning (`not compared`)
  and left as it is. A changed file gets the `$schema` of the instance, so a
  newer instance moves it to the newer format version; a changed `kms.json`
  without `$schema` is written as a document with one.
- **What differs.** A field the instance holds and the file leaves out is
  shown as `(absent) -> value`: a value set in the web client, or a default
  the instance stores, such as `skewSeconds`. A field unset on the instance
  and left out of the file is no difference. One the file sets and the
  instance has unset becomes `null` where the export writes `null`, and is
  removed otherwise; whether `null` or a missing field clears the stored
  value depends on the kind
  ([plan actions](../reference/config-bundle-format.md#import-modes-and-plan-actions)).
  A changed file is written with two spaces and keeps the key order of the
  file, with new keys after them. A value whose JSON text is longer than 120
  characters, such as a certificate, is shortened, with a note when two
  shortened values only differ further on.
- **Images.** An image in `images/` that is new or differs is part of the
  pull, except when you name resources.
- **Confirmation.** The command asks for each file. `--yes` writes all of
  them; without a terminal it is required. `--check` writes nothing and exits
  with `1` when a file differs, for example in CI.
- **Secrets.** Secret values are shown as `[redacted]`. A value the instance
  does not export, such as a client secret or the private key of a key chain
  ([exported secrets](../reference/config-bundle-format.md#exported-secrets)),
  keeps what the file has. A secret or key you rotated in the web client is
  therefore not in the file: update it by hand. A new file has what the
  export writes there, a secret reference or
  `keySource: { "type": "required" }`, and the command lists each value to
  supply, as the export does.
- **Placeholders.** The instance stores the value of a `${VAR}` placeholder,
  not the placeholder. Name the variable in `--allow-env`, as for a plan: when
  its value gives what the instance holds, the file keeps the placeholder.
  Otherwise the instance's value replaces it and the command says so. A whole
  `${VAR}` in a secret field is the reference `${env:VAR}` and stays without
  `--allow-env` ([below](#placeholders-and-the-clis-environment)).
- **Generation.** `metadata.generation` is raised to the stored generation, so
  that the startup import does not skip the file with `STALE_GENERATION`. The
  rest of `metadata` stays as the file has it.
- **Never deleted.** A file whose resource the instance no longer has stays;
  remove it yourself.

A pulled detached resource stays `detached`. Review and commit the files,
deploy the folder to the instance's `CONFIG_FOLDER`, then
[reattach](configuration-as-code.md#configuration-model) the resource to make it
`file-managed` again. The reattach plan then shows no changes, with three
exceptions that are always applied
([plan actions](../reference/config-bundle-format.md#import-modes-and-plan-actions)):
a client whose file says `"secret": "!generate"` gets a new secret and the old
one stops working
([clients with generated secrets](configuration-as-code.md#clients-with-generated-secrets)),
every client is an `update` when the instance uses Keycloak, and a key chain
whose file says `"type": "regenerate"` gets new keys. A resource of another
ownership, pulled with `--all` or by name, keeps its ownership: a pull changes
nothing on the instance.

## Placeholders and the CLI's environment

A placeholder can sit in any field, and the plan shows field values. So that a
change to the folder cannot copy a value out of the environment the CLI runs in,
for example a CI runner:

- `${VAR}` placeholders resolve only from the variables named in
  `--allow-env` (comma-separated). The CLI reads no other variable, and the
  option applies to a folder only. The server fills in no placeholder of a
  bundle it receives: the plan blocks a value that is only a placeholder with `SECRET_REQUIRED`
  ([placeholders and the API](../reference/config-bundle-format.md#placeholders-and-the-api)),
  except in a secret field, where a whole `${VAR}` is the secret reference
  `${env:VAR}`, which the CLI leaves to the backend.
- Secret fields are excluded from `--allow-env`: the CLI never fills in a
  whole `${VAR}` there, even when the option names the variable. The backend
  reads the reference from its own environment or from Vault
  ([secret references](secret-references.md)).
- `EUDIPLO_TOKEN`, `EUDIPLO_CLIENT_ID` and `EUDIPLO_CLIENT_SECRET` hold the
  CLI's own credentials and are refused in `--allow-env`.
- The plan or result that `config plan` and `config import` print or save,
  and an error the API answers, show each filled-in value as its placeholder
  again, in field values and messages; kinds, IDs and the plan fingerprint stay
  as they are. A value shorter than eight characters is only replaced where it
  is the whole value.

`config import` still stores the filled-in values: review which variables a
change adds to `--allow-env` before you import it. The startup import fills
placeholders from the backend's environment, except for the variables a file
cannot use
([variables a file can use](../reference/config-bundle-format.md#variables-a-file-can-use)).

## Folder imports and the startup import

Every import records its source on the resources it writes: a CLI import of a
folder `bundle:<folder name>`, the startup import the folder in
`CONFIG_FOLDER`. `replace` mode deletes only resources whose recorded source is
its own. If both import the same tenant, each takes over the resources it
writes: switching between them gives `!generate` clients a new secret, applies
unchanged key chains again (a `regenerate` key source gets new keys), and a
`replace` of one does not delete resources last written by the other. Manage a
tenant with one of the two.

When the repository is the backend's `CONFIG_FOLDER`, the
[secret policy](secret-references.md#the-policy-file) is its
`secret-policy.json`: keep that file to the operator, for example with a
code owner who must approve each change to it, or by mounting the file
read-only over the checkout.
