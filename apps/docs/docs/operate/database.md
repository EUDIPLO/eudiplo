---
title: Database
---

# Database

Connect EUDIPLO to SQLite or PostgreSQL, understand how schema migrations run,
back up and restore the database without undoing revocations, and set how long
session data is kept. Sensitive columns are encrypted; the key
is configured in [Encryption keys](encryption-keys.md).

## Choose a database

`DB_TYPE` accepts `sqlite` (default) and `postgres`.

| Database   | Use it for                                                       | Data location                       |
| ---------- | ---------------------------------------------------------------- | ----------------------------------- |
| SQLite     | One backend process: tests, demos, small single-VM installations | `<FOLDER>/service.db`               |
| PostgreSQL | Production, and every setup with more than one backend replica   | Your PostgreSQL server              |

`FOLDER` is `/app/config` in the container image (so the file is
`/app/config/service.db`); outside the image it defaults to `../../tmp` relative
to the working directory. With SQLite, `DB_HOST`, `DB_DATABASE` and the other
connection variables are ignored.

## Connect to PostgreSQL

```env
DB_TYPE=postgres
DB_HOST=postgres.internal
DB_PORT=5432
DB_USERNAME=eudiplo
DB_PASSWORD=<password>
DB_DATABASE=eudiplo
```

All five connection variables are required with `postgres`. In the bundled
Compose and Kubernetes setups the host is `postgres`.

For servers that require TLS, typically managed cloud databases:

```env
DB_SSL=true
DB_SSL_REJECT_UNAUTHORIZED=true                  # default; keep it in production
DB_SSL_CA_PATH=/certs/postgres-ca.crt           # for private CAs
DB_SSL_CERT_PATH=/certs/client.crt              # client certificate, if required
DB_SSL_KEY_PATH=/certs/client.key
DB_SSL_KEY_PASSPHRASE=<passphrase>              # for an encrypted client key
```

The files must be readable by the backend's non-root user
([Non-root user](docker-compose.md#non-root-user)).

`DB_SSL_REJECT_UNAUTHORIZED=false` accepts any server certificate; use it only
for local tests. All variables are listed under
[Database](../reference/environment-variables.md#database).

**Checkpoint:** `GET /health` reports `"database": { "status": "up" }`.

## Migrations

The backend applies pending schema migrations on start (`DB_MIGRATIONS_RUN=true`,
the default). A fresh, empty database is created by the same migrations, so
leave `DB_SYNCHRONIZE=false` from the first start on; `DB_SYNCHRONIZE=true`
lets TypeORM change the schema from the entity definitions and is meant for
development only. With `DB_MIGRATIONS_RUN=false`, the backend logs a warning
when migrations are pending; to apply them, start a single backend instance
once with `DB_MIGRATIONS_RUN=true`, wait until `GET /health` is `ok`, and
start the other instances afterwards.

Plan upgrades with migrations in mind:

- **Back up the database before every upgrade.** Some migrations convert or
  remove data and cannot be reverted (for example the move of keys into key
  chains, or the removal of `provided_attestations` in 9.0). Starting the
  previous image afterwards does not restore the old schema. To roll back,
  restore the backup and run the previous version. A version without the
  event register cannot re-apply the revocations made since the backup:
  export the register before the rollback and repeat them from the export.
  Within one version, use the [restore procedure](#restore-procedure-postgresql).
- **Let one process migrate.** With several replicas, scale to one replica (or
  start one new replica first), wait until it is healthy, then scale up.
- **Replace replicas of the previous version soon.** While one still runs
  against the migrated database, it may behave differently from the new ones.
  After the migration that moves the free indexes of status lists, such a
  replica reports the existing lists as full (`availableEntries: 0`) and
  creates a new shared list for a tenant the first time it issues a credential
  with a status entry. No index is given to two credentials, and the new
  version uses the remaining indexes of such a list later.

Developers who create migrations find the commands in the
[backend architecture guide](../contributing/backend-architecture.md).

## Back up and restore

All state is in the database, including the status lists and the
[event register](../concepts/event-register.md). A restore brings the status
lists back to the time of the backup: a credential revoked or suspended after
the backup is valid again in the restored list and in the token EUDIPLO
publishes next. The event register records every status change
(`credential.status_changed`) and is not pruned, so EUDIPLO re-applies those
changes from it after a restore, as long as **the register is not restored
from the same backup**. Keep it apart:

- **Export the register regularly** with `eudiplo events export` (role
  `audit:read`), one file per tenant, and keep the files outside the database
  host. Keep at least each export's `headHash` and `lastSequence`.
- **Before a restore, export again and save the register table.** The export
  is the evidence; the table copy is what you put back into the restored
  database.

### Restore procedure (PostgreSQL)

1. Export the register of every tenant while the instance still runs:

   ```bash
   eudiplo events export --output before-restore-<tenant>.jsonl
   ```

   The export is recorded in the audit log, so it needs a database that can be
   written to. If it fails, step 3 still saves the register.

2. Stop every backend instance, so nothing is issued or revoked against the
   restored lists before they are reconciled.
3. Save the current register table:

   ```bash
   pg_dump -Fc --data-only -t register_event eudiplo > register.dump
   ```

4. Restore the backup, for example `pg_restore --clean -d eudiplo eudiplo.dump`.
5. Put the saved register back over the restored one:

   ```bash
   psql -d eudiplo -c 'TRUNCATE register_event'
   pg_restore --data-only -t register_event -d eudiplo register.dump
   ```

   The saved table and the restored schema must have the same columns, so
   this works for a restore within one EUDIPLO version (or between versions
   whose `register_event` table is the same).
6. Start one backend instance. With `STATUS_LIST_RECONCILE_ON_STARTUP=true`
   (the default) it [reconciles the status lists](#reconcile-status-lists-after-a-restore)
   of every tenant before it serves requests and logs what it re-applied. If
   reconciling fails for a tenant, the instance still starts, logs an error
   and leaves that tenant's lists as restored: run step 7 without `--dry-run`
   to repeat it.
7. Check each tenant against the export from step 1, then start the other
   instances:

   ```bash
   eudiplo status-lists reconcile --dry-run --register-export before-restore-<tenant>.jsonl
   ```

   It reports nothing to re-apply and no `registerBehind` finding when the
   register is complete.

With SQLite, stop the backend, copy `service.db` aside, restore the backup
file, and copy the `register_event` rows over with the `sqlite3` shell
(`ATTACH` the copy, `DELETE FROM register_event`, `INSERT INTO register_event
SELECT * FROM copy.register_event`). Continue with step 6.

If the register was restored from the same backup (step 5 skipped), it lacks
the changes made after the backup, and later exports no longer match
[checkpoints](event-checkpoints.md) signed since. Reconcile with the export from step 1: the
CLI sends its latest status change per entry and the indexes of the
credentials it records as issued along, and EUDIPLO applies them like the
register's own (role `tenant:admin`, since EUDIPLO cannot verify the export;
a reason not in `STATUS_CHANGE_REASONS` is dropped):

```bash
eudiplo status-lists reconcile --register-export before-restore-<tenant>.jsonl --apply-export
```

Without an export taken before the restore, the changes after the backup are
lost and must be repeated by hand.

### Reconcile status lists after a restore

Reconciling compares each status list of a tenant with the latest
`credential.status_changed` event per entry in the event register:

- **Revocations and suspensions are re-applied.** An entry the register shows
  as revoked is revoked again; one it shows as suspended is suspended again
  if the list holds it as valid.
- **Re-applied entries stop refresh grants.** An entry that belongs to a
  [refresh grant that carries the claims](../issuance/authorization-servers.md#refresh-tokens-that-carry-the-claims)
  and is revoked or suspended again stops that grant, also when EUDIPLO had
  revoked it only because the credential was renewed.
- **Nothing is reinstated.** A revoked entry is never changed, and a change
  back to valid (or from revoked to suspended) is not re-applied but reported
  under `kept`, for you to decide.
- **Issued indexes are reserved.** Indexes of credentials issued after the
  backup (`credential.prepared`) are taken off the free entries, so a new
  credential never gets the index of one that is already out.
- **Lists with re-applied entries are published.** Their tokens are signed
  again right away, whatever `immediateUpdate` says, recorded as
  `status_list.published` (trigger `status_changed`) and pushed to the
  tenant's [publication target](../issuance/revocation.md#publish-status-lists-outside-eudiplo)
  like any other update, unless the signing
  certificate chain has expired (`published: false`; see
  [Revocation](../issuance/revocation.md#public-endpoints)). A list that only had
  indexes reserved keeps its token.
- **Only the list's own events count.** Events recorded before a list was
  created belong to an earlier list with the same ID (deleted and created
  again from configuration) and are ignored.
- **Everything is recorded.** Each changed list is recorded as
  `status_list.reconciled` in the register and `status_list_reconciled` in the
  [audit log](logging.md#audit-log). Each re-applied entry also gets a
  `credential.status_changed` event with cause `reconcile`, so the register
  holds it even when the change came from an export. The re-applied changes are also reported
  like other status changes, with cause `reconcile` and the reason of the
  original change: `credential_status_changed` audit entries and
  `credentials.status_changed` events (see
  [Revocation](../issuance/revocation.md#reasons-and-requester)). They are
  recorded as `system` at startup and as the caller for the API or CLI.

It runs at every start unless `STATUS_LIST_RECONCILE_ON_STARTUP=false`; when
the lists match the register, it changes nothing. It reads each tenant's
`credential.status_changed` and `credential.prepared` events before the
instance serves requests, so the start takes longer as the register grows;
allow for that in startup and readiness probe timeouts (the shipped Kubernetes
manifest allows 5 minutes). Run it at any time with
`eudiplo status-lists reconcile` or `POST /api/status-lists/reconcile` (role
`credentials:status`; refused for clients limited to some credential
configurations). `--dry-run` (`dryRun`) only reports. `--register-export`
(`expectedHead`) and `--apply-export` (`exportedChanges`, `exportedIssued`)
need `tenant:admin`.

`registerBehind` in the result, and an error in the startup log, warn that the
register looks older than the status lists:

| Finding | Meaning |
| --- | --- |
| `expected_head_missing`, `expected_head_mismatch` | The register no longer holds the head of the export you passed with `--register-export` (`expectedHead`): it was restored as well. |
| `published_token_not_in_register` | A status list serves a token issued after the newest `status_list.published` the register records for that list: the register ends before the latest published token. Lists without a recorded publication are not checked. |
| `status_changes_not_in_register` | A status entry changed after the register's last status change: the register is older than the database. Changes made before the register's first event, for example before an upgrade to the release that added it, are not counted. |

Without an export to compare with, a register restored from the same backup
as the status lists cannot be told apart from one where nothing happened
after the backup. That is why the export before the restore matters.

## Session retention

The backend checks sessions every `SESSION_TIDY_UP_INTERVAL` seconds (default
`3600`): it marks open sessions whose lifetime has passed as `expired`, and
clears or deletes session data by category: claims after `SESSION_TTL`
(for the session of a sealed refresh, shortly after its access token expires),
evidence after `SESSION_EVIDENCE_RETENTION`, session logs after
`SESSION_LOG_RETENTION`. Issuance sessions whose credentials carry a status are
kept (`SESSION_KEEP_ISSUANCE_RECORDS`), and sessions under legal hold are left
untouched. Tenants override the periods through `/api/session-config`. See
[Data Retention](data-retention.md).

Session retention does not apply to the
[event register](../concepts/event-register.md#retention): its events are kept
without limit, so plan database capacity for them.
