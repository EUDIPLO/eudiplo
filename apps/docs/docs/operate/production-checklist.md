---
title: Production Checklist
---

# Production Checklist

Work through this list before an instance serves real wallets and users, and
again after major upgrades. Each item links to the guide that explains it.

## Secrets

- [ ] `MASTER_SECRET` is a random value of at least 32 characters
      (`openssl rand -base64 32`), kept in a secret manager and never changed
      while the data exists ([Encryption keys](encryption-keys.md#keep-the-key-stable)).
- [ ] The encryption key is backed up: `MASTER_SECRET` with the default
      `ENCRYPTION_KEY_SOURCE=env`, or the key in `vault`, `aws` or `azure`
      ([Encryption keys](encryption-keys.md#choose-a-key-source)). An external
      key source is optional; it keeps the key out of the backend's
      environment. The bundled Vault of the `full` preset runs in development
      mode and loses the key on every restart
      ([presets](index.md#presets-and-profiles)).
- [ ] `AUTH_CLIENT_SECRET` is random. With the built-in server, changing it in
      the environment later has no effect; rotate it with
      `POST /api/client/<id>/rotate-secret`
      ([Tenants and access](tenants-and-access.md#built-in-oauth2-server)).
      With Keycloak, change it in the environment and restart.
- [ ] No default or example credentials remain: database password, RustFS/S3
      keys, Vault token `root`, the demo client `root`/`root` (another
      `AUTH_CLIENT_ID` [does not remove it](tenants-and-access.md#built-in-oauth2-server)), and a Grafana
      admin password from before the monitoring stack required one
      ([Monitoring](monitoring.md#run-the-bundled-stack)).
- [ ] No demo tenant or bundled demo keys (`eudiplo demo`, `--demo-tenant`,
      `--template demo`) are deployed.
- [ ] Secrets in tenant config files are not literal values: credentials of
      KMS providers and clients and private keys of key chains are
      [secret references](secret-references.md) in the tenant's own
      namespace (`EUDIPLO_<TENANT>__…` or Vault below
      `<mount>/eudiplo/<tenant>/`; private keys as `EUDIPLO_<TENANT>__KEY_…`
      or below `<mount>/eudiplo/<tenant>/keys/`); API keys of webhooks and
      attribute providers, upstream client secrets and the status list
      publication key name a [secret of the tenant](secrets.md)
      (`{ "secretRef": "<id>" }`) that reads that namespace, or a `bound`
      operator secret ([outbound fields](secret-references.md#outbound-fields)); other
      values are `${VAR}` placeholders of the tenant's own variables
      ([Configuration as code](configuration-as-code.md#provision-tenants-from-a-folder)).
- [ ] A variable `EUDIPLO_<TENANT>__…` and a Vault secret below
      `<mount>/eudiplo/<tenant>/` hold only values that tenant may read:
      whoever can write its folder or its `kms.json` can send them to any
      URL; an operator secret a tenant may only use lies outside
      `<mount>/eudiplo/` and is a `bound` grant
      ([a tenant's variables](secret-references.md#a-tenants-variables),
      [Vault](secret-references.md#vault)).
- [ ] With Vault references, EUDIPLO's Vault token or AppRole reads only
      `<mount>/eudiplo/` and the operator secrets the global `kms.json` and
      the bound grants name.

## Network and TLS

- [ ] `PUBLIC_URL` is the public `https://` URL, and its certificate is issued by
      a public CA. The backend is served at the root of its host name
      ([TLS and reverse proxy](tls.md)).
- [ ] The backend port is reachable only through the reverse proxy
      (`EUDIPLO_BIND_ADDRESS=127.0.0.1` in Compose).
- [ ] The reverse proxy sends `Strict-Transport-Security`; the backend sends it
      only with built-in TLS ([Security headers](tls.md#security-headers)).
- [ ] RustFS (ports 9000 and 9001) and Vault (8200) are not reachable from other
      hosts. The current Compose file binds them to `EUDIPLO_BIND_ADDRESS` like
      the backend. Older Compose files, including the `eudiplo.compose.yaml` of
      existing CLI projects, publish them on all interfaces: remove those
      `ports:` entries or block the ports in a firewall in front of the host
      ([Compose](docker-compose.md#services)).
- [ ] `CORS_ORIGINS` lists exactly the origins of the web client and of your own
      frontends that call `/api/*` from the browser, for example
      `CORS_ORIGINS=https://console.example.com`. Protocol endpoints stay open.
- [ ] The reverse proxy, API gateway or WAF rate-limits the token, PAR and
      credential endpoints and the management API; EUDIPLO has no built-in rate
      limiting. Where possible, restrict `/api/*` to known networks, and
      exclude the WAF rules that block wallet requests
      ([Web application firewall](waf.md)).
- [ ] `OUTBOUND_URL_ALLOW_HTTP` and `OUTBOUND_URL_ALLOW_PRIVATE_NETWORK` stay
      `false` (the default since 9.0). Webhooks, attribute providers, metadata,
      trust lists, status lists, status list publication targets (S3
      endpoints), federation entities, the EUDI Hub, external
      authorization servers, the upstream provider
      of a chained authorization server and the KMS providers of a tenant
      `kms.json` then need public HTTPS targets; CRLs
      may use HTTP.
      `OUTBOUND_URL_ALLOWED_HOSTS` additionally limits them to the listed
      hosts; it does not exempt a host from either check. For a webhook or
      attribute provider on a private address, list its host or range in
      `OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS`
      ([services in your network](outbound-requests.md#services-in-your-network)).
- [ ] Egress is restricted at the network level if EUDIPLO must not reach
      internal services: the KMS providers of the global `kms.json` are
      called without the outbound URL policy
      ([security model](../concepts/security-model.md#https-and-tls)).
- [ ] Services with private CAs (Vault, KMS, webhooks, PostgreSQL) are trusted
      through `NODE_EXTRA_CA_CERTS` or `DB_SSL_CA_PATH`, never by disabling
      certificate checks.

## Access

- [ ] Each application has its own API client with only the roles it needs,
      usually `issuance:offer` and `presentation:request`, limited with
      `allowedIssuanceConfigs` and `allowedPresentationConfigs` (a missing or
      `null` list allows all configurations, `[]` none), and without
      `clients:manage`, which lifts these limits
      ([Tenants and access](tenants-and-access.md#api-clients-with-least-privilege)).
- [ ] `tenants:manage` and `tenant:admin` are held only by operators and the
      configuration pipeline ([Roles](../reference/roles.md)).
- [ ] People sign in through your identity provider rather than with shared
      client secrets ([Keycloak SSO](keycloak.md)).

## Keys, certificates and checks

- [ ] Signing keys live in the KMS your security model requires
      ([KMS](kms.md)); the `db` provider stores them encrypted in the database.
- [ ] Access and registration certificates come from your registrar instead of
      self-signed certificates ([EUDI Hub](../trust/eudi-hub.md),
      [Registration certificates](../trust/registration-certificates.md)), and
      you know when they expire: EUDIPLO does not renew them.
- [ ] No presentation configuration sets `allowOverasking`; its page in the
      Web Client shows **Allow overasking (certificate does not cover the query)**
      as on ([Overasking check](../trust/registration-certificates.md#overasking-check)).
- [ ] No presentation configuration sets `allowUntrustedIssuers`; the Web
      Client marks such a configuration with **Untrusted issuers accepted**
      ([DCQL](../presentation/dcql.md#accept-only-trusted-issuers)).
- [ ] Outside the container image, for example with `node dist/main.js` from a
      source build, `NODE_ENV=production` is set. Otherwise EUDIPLO skips TLS
      certificate checks when it fetches status lists and trust lists, returns internal error messages to API
      callers, and `LOG_LEVEL` defaults to `debug` instead of `warn`
      ([Environment variables](../reference/environment-variables.md#general)).
- [ ] Issuance configurations require DPoP and wallet attestation where your use
      case demands it ([Authorization servers](../issuance/authorization-servers.md)).

## Data and logs

- [ ] PostgreSQL is used for anything beyond a single small instance, with
      `DB_SSL=true` when it is not on the same host ([Database](database.md)).
- [ ] Session retention (`SESSION_TTL`, `SESSION_CLEANUP_MODE`,
      `SESSION_EVIDENCE_RETENTION`, `SESSION_LOG_RETENTION`,
      `SESSION_KEEP_ISSUANCE_RECORDS`), webhook event retention
      (`WEBHOOK_EVENT_RETENTION`) and audit log retention
      (`AUDIT_LOG_RETENTION_DAYS`, `AUDIT_LOG_MAX_ENTRIES_PER_TENANT`) match
      your data protection and record-keeping rules
      ([Data Retention](data-retention.md),
      [Webhook delivery](../reference/webhooks.md#delivery),
      [Logging](logging.md#audit-log)).
- [ ] `AUDIT_LOG_READS=true` where reads of sessions, evidence, the event
      register or the audit log must be
      traceable, and `AUDIT_LOG_DENIALS` is not `false`
      ([Logging](logging.md#reads-of-sessions-and-evidence)).
- [ ] The [event register](../concepts/event-register.md#retention), which is
      not pruned, has room to grow, and its exports are kept where the
      database administrators cannot change them.
- [ ] `EVENT_REGISTER_REFERENCE=false` if the `reference` values of your offers
      can be linked to a person
      ([Personal data](../concepts/event-register.md#personal-data)).
- [ ] Where the register is evidence, its [signed checkpoints](event-checkpoints.md)
      go to a bucket with Object Lock that the database administrators do not
      control, and the key's thumbprint is with the people who verify.
- [ ] Logs do not capture personal data: `LOG_REDACT_SENSITIVE_DATA=true`,
      `LOG_HTTP_RESPONSE_BODY=false`, `LOG_OID4VP_DECRYPTED_RESPONSE=false`
      ([Logging](logging.md)).
- [ ] `LOG_SESSION_STORE` is not `verbose`, so session logs do not show
      server stack traces ([Logging](logging.md#session-logs)).

## Backups

Back up all of these together; a restore needs every part. The event register is the exception: export it separately and put the current one back after a restore ([Database](database.md#back-up-and-restore)).

| What                         | How                                                                                     |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| Database                     | `pg_dump` (bundled stack: `docker compose exec -T postgres pg_dump -U eudiplo -Fc eudiplo > eudiplo.dump`), or the SQLite file `<FOLDER>/service.db` while the backend is stopped |
| Object storage               | Bucket versioning or replication, or a copy of `LOCAL_STORAGE_DIR`                      |
| Encryption key               | `MASTER_SECRET` (with `ENCRYPTION_KEY_SOURCE=env`) or the external key, in your secret manager |
| Signing keys in a KMS        | The KMS's own backup (Vault snapshots, AWS KMS key policies, HSM backup)                |
| Configuration                | The config folder in version control, or `eudiplo config export` per tenant              |
| Environment                  | The env file or Kubernetes secret, without which the backend does not start             |

- [ ] Backups run on a schedule and a restore has been tested on a separate
      instance.
- [ ] A backup is taken before every upgrade; migrations cannot be undone
      ([Database](database.md#migrations)).
- [ ] The event register is exported regularly (`eudiplo events export`) and
      kept apart from the database backups, and the restore procedure puts the
      current register back, so a restore does not undo revocations
      ([Database](database.md#back-up-and-restore)).
- [ ] `STATUS_LIST_RECONCILE_ON_STARTUP` is not `false`, so the status lists
      are reconciled with the event register after a restore
      ([Database](database.md#reconcile-status-lists-after-a-restore)).

## Operations

- [ ] Image versions are pinned to a release (`X.Y.Z`), and backend and web
      client run the same version ([Kubernetes](kubernetes.md#2-pin-the-image-version),
      [CLI](cli.md#upgrade-the-application)).
- [ ] Metrics, traces and logs reach your monitoring, and someone receives the
      alerts ([Monitoring](monitoring.md)).
- [ ] The backend container has a memory limit of at least 512 MiB, which also
      sizes its heap ([Monitoring](monitoring.md#heap-size-and-heap-snapshots),
      [Compose and CLI](docker-compose.md#memory-limit)).
- [ ] The orchestrator gives the backend at least 10 seconds between SIGTERM
      and SIGKILL, Docker's default
      ([Stopping the backend](index.md#stopping-the-backend)).
- [ ] `eudiplo doctor --strict` passes, also as a scheduled check with
      `EUDIPLO_CLIENT_ID` and `EUDIPLO_CLIENT_SECRET` set ([CLI](cli.md#check-an-instance-with-doctor)).
      With the root client the KMS check is skipped; a tenant client with
      `issuance:manage` checks the KMS providers as well:

```bash
eudiplo doctor --instance production --strict
```
