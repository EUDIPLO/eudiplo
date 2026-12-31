---
title: Upgrade
---

# Upgrading EUDIPLO

Minor and patch releases are drop-in: change the image tag and restart. The exceptions are fixes that close a security, conformance or consistency gap: [Fixes in 12.x that change behavior](./12.x-fixes.md), [Fixes in 11.x that change behavior](./11.x-fixes.md) and [Fixes in 10.x that change behavior](./10.x-fixes.md) list them. A new major version can need changes to your configuration, integration or deployment; its upgrade guide lists every one of them.

## Upgrade guides

Upgrade one major version at a time and read every guide on the way.

| From | To | Guide |
| --- | --- | --- |
| 11.x | 12.0 | [11.x to 12.0](./11.x-to-12.0.md): deleting a tenant deletes its clients and the people EUDIPLO created in Keycloak, deleting a user keeps a Keycloak account that EUDIPLO did not create, the password of such an account can be set and the account enabled or disabled only in Keycloak, a tenant ID that still has accounts in Keycloak is refused, sending `POST /api/tenant` again gives the admin client a new secret with Keycloak, a tenant created with a used ID does not see the old audit log, a second delete of a tenant is refused while one runs, revocation with the wallet unit uses the built-in authorization server's trust lists, error responses of the management API have `errorCode` but no longer `code`, new configuration file formats |
| 10.x | 11.0 | [10.x to 11.0](./10.x-to-11.0.md): roles include narrower roles and five roles are new, tenant IDs that map to the same variable prefix are refused, creates refuse an ID the tenant already uses, an empty client allow-list allows no configuration, a presentation configuration's registration certificate must match its access certificate, `SKIP_TRUST_AUTHORITY` and `SKIP_OVERASKING_CHECK` replaced by opt-ins per presentation configuration, credentials never outlive their signing certificate, the backend image starts as `node`, config folder files other than `kms.json` must be documents with `$schema` and `spec`, placeholders of tenant folders name only `PUBLIC_URL` and the tenant's own variables `EUDIPLO_<TENANT>__…` and `CONFIG_VARIABLE_STRICT` is removed, a new secret policy with secret references, exports name secrets as secret references, tenant KMS providers are stored in the database and host-bound KMS providers are allowed only in the global `kms.json`, private keys of key chains are exported only on request, webhooks are delivered with retries and signatures and their payloads carry `type`, issuance records are kept, managed trust lists have one profile and publish ETSI TS 119 602 scheme information, deferred credential responses follow OpenID4VCI 1.0, the interactive authorization endpoint requires the steps of every configuration the token covers, mDOC images are issued as byte strings and every mDOC claim path names a namespace, signed issuer metadata carries `exp`, status list capacity is limited to 1,000,000, new configuration file formats |
| 9.x | 10.0 | [9.x to 10.0](./9.x-to-10.0.md): callers grant only their own roles to clients and people, `credentials:status` instead of `issuance:offer` for credential status changes, unique client IDs, webhook time and size limits, checked webhook redirects, stricter inline webhook validation, sandbox registrar integration removed, new configuration file formats, key chain imports remove an omitted description and rotation settings, key chain rotation needs `intervalDays`, unchanged key chain documents are not applied again, unchanged `!generate` clients keep their secret |
| 8.x | 9.0 | [8.x to 9.0](./8.x-to-9.0.md): object storage, outbound URL and schema synchronization defaults, TLS fails closed, stricter OAuth and OID4VP, role-scoped sessions, key export and KMS configuration, session expiry, presentation webhooks, new configuration file formats |
| 7.x | 8.0 | [7.x to 8.0](./7.x-to-8.0.md): canonical `$schema` envelopes for configuration files |
| 6.x | 7.0 | [6.x to 7.0](./6.x-to-7.0.md): verifier material for wallet-provider trust lists |
| 5.x | 6.0 | [5.x to 6.0](https://github.com/EUDIPLO/eudiplo/blob/v8.1.0/apps/docs/docs/migration/5.x-to-6.0.md) (at tag v8.1.0): `authorizationServers` model |
| 4.x | 5.0 | [4.x to 5.0](https://github.com/EUDIPLO/eudiplo/blob/v8.1.0/apps/docs/docs/migration/4.x-to-5.0.md) (at tag v8.1.0): field-based credential configuration |
| 3.x | 4.0 | [3.x to 4.0](https://github.com/EUDIPLO/eudiplo/blob/v8.1.0/apps/docs/docs/migration/3.x-to-4.0.md) (at tag v8.1.0): `/api` prefix, key chains, attribute providers |
| 2.x | 3.0 | No action; the migration system was introduced and runs automatically. |

## Upgrade procedure

1. **Read the guide** of every major version you cross, [Fixes in 12.x that change behavior](./12.x-fixes.md) when the target is a 12.x release, [Fixes in 11.x that change behavior](./11.x-fixes.md) when the target is an 11.x release, [Fixes in 10.x that change behavior](./10.x-fixes.md) when the target is a 10.x release, and the [release notes](https://github.com/EUDIPLO/eudiplo/releases) of the versions in between.
2. **Back up** everything you would need to go back:
    - the database (for PostgreSQL `pg_dump`; for SQLite a copy of the database file taken while EUDIPLO is stopped),
    - the configuration folder (`CONFIG_FOLDER`; `config/` in a CLI project) and the env file,
    - uploaded files (`LOCAL_STORAGE_DIR` or the S3 bucket),
    - the key material behind encrypted columns: `MASTER_SECRET` when `ENCRYPTION_KEY_SOURCE=env`, otherwise the key in Vault, AWS or Azure. A database backup cannot be read without it.
3. **Export the tenant configuration** if you manage it as files: `eudiplo config export --output <bundle>`, then `eudiplo config upgrade <bundle> --dry-run` shows the format migrations the new release applies ([Configuration as code](../operate/configuration-as-code.md)).
4. **Apply the changes** the guide lists for your environment variables, configuration and integrations.
5. **Deploy the new version.**
    - Compose project created with the CLI: update the CLI to the target release first ([install](../operate/cli.md)), then run `eudiplo upgrade --image-tag X.Y.Z`. It rewrites `EUDIPLO_IMAGE` and `EUDIPLO_CLIENT_IMAGE` in the instance's env file, pulls these two images, recreates the services and prints the upgrade guide for every major version it crosses. It changes nothing else: the Compose file and the other variables stay as they are.
    - Any other deployment: set the tag of `ghcr.io/eudiplo/eudiplo` and `ghcr.io/eudiplo/eudiplo-client` to the new version and redeploy. Use the same version for both; the client shows a warning when it talks to a backend from a different release.
    - Start one backend instance first; it applies the database migrations on startup (`DB_MIGRATIONS_RUN=true`, the default). Scale out after it is healthy.
6. **Verify.** `GET /health` reports `"status": "ok"`, the startup log shows no migration or configuration import errors, `eudiplo doctor --strict` passes for CLI-managed instances, and `GET /api/version` reports the new version. Run one issuance and one presentation end to end.

Pin a full version tag (`:11.0.0`) in production. The release images are also tagged `:11.0`, `:11` and `:latest`.

The images of the latest release are rebuilt when its operating system packages get a HIGH or CRITICAL security fix. The code and the version stay the same, but the tag then points to a new digest: pull the tag again, for example once a week, to get the fixes: `eudiplo pull` and `eudiplo up` for a CLI-managed instance (`eudiplo upgrade` to the version you already run changes nothing), `docker compose pull` and `docker compose up -d` for Compose, and on Kubernetes a new digest or `imagePullPolicy: Always`, because the shipped manifests use `IfNotPresent`. To run one exact image, pin its digest (`ghcr.io/eudiplo/eudiplo:11.0.0@sha256:…`); you then get no rebuilds.

:::warning[No downgrades]
Database migrations are not reverted when you start an older image. To go back, restore the backup taken in step 2. Revocations and suspensions made since the backup are undone by that restore: export the event register first (`eudiplo events export`) and repeat them from the export. Within one version, the [restore procedure](../operate/database.md#restore-procedure-postgresql) re-applies them automatically.
:::

:::danger[`:main` images]
Images tagged `:main` are development builds. Their database migrations can still change before the release, so upgrading a `:main` database to a later snapshot or to a release is not supported. Use a fresh database for every `:main` snapshot, or run a release.
:::

## Compatibility policy

EUDIPLO follows [Semantic Versioning](https://semver.org/):

- **Breaking changes only in major versions.** Removed or renamed API fields and endpoints, changed defaults, stricter validation, new required environment variables and changed configuration formats wait for a major release, which comes with an upgrade guide. A breaking change in a minor or patch release is a bug; please [report it](https://github.com/EUDIPLO/eudiplo/issues/new?template=bug_report.md). The exception is a fix that closes a security, conformance or consistency gap, where a consistency gap is an operation that leaves stored configuration naming a resource that no longer exists or no longer fits the use that names it: it ships in a minor or patch release and is listed in [Fixes in 12.x that change behavior](./12.x-fixes.md), [Fixes in 11.x that change behavior](./11.x-fixes.md) or [Fixes in 10.x that change behavior](./10.x-fixes.md).
- **Deprecation before removal** where feasible: a minor release deprecates, the next major removes.
- **Database migrations are automatic.** No manual SQL is needed.
- **Configuration files are versioned per resource.** A release imports files of its own and older format versions and upgrades them; it rejects files with a newer version. Files exported from a new major can therefore not be imported into the previous one.
- **Web Client, CLI and backend** of the same release work together; releases that differ only in the patch version are compatible.

## Verifying release artifacts

The standalone CLI archives and `SHA256SUMS.txt` of every release carry a signed GitHub build provenance attestation; the Sigstore bundle is attached to the release as `provenance.sigstore.json`. Download the archive for your platform and the bundle from the same release, then verify with the GitHub CLI:

```bash
gh attestation verify ./eudiplo-vX.Y.Z-linux-x64.tar.gz \
  --repo EUDIPLO/eudiplo \
  --signer-workflow EUDIPLO/eudiplo/.github/workflows/release.yml \
  --bundle ./provenance.sigstore.json
```

Releases up to v8.1.0 were built before the repository moved from `openwallet-foundation/eudiplo` to `EUDIPLO/eudiplo`; verify them with `openwallet-foundation/eudiplo` in both `--repo` and `--signer-workflow`. For v8.0.1, which has no attached bundle, omit `--bundle` to fetch the attestation from GitHub; earlier releases have none. The attestation proves which workflow built the artifact; a checksum alone only detects changes relative to the checksum file.

## If the upgrade fails

1. Read the startup log: migrations, configuration import and environment validation report their errors there.
2. Compare your env file with the `.env.example` of the target release.
3. Check the upgrade guide again for the area that fails.
4. If the guide does not cover your case, [open an issue](https://github.com/EUDIPLO/eudiplo/issues/new?template=bug_report.md). Restore the backup if you need the old version back.
