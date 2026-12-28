---
title: Logging
---

# Logging

Set the log level and destinations, keep per-session protocol logs for
troubleshooting, and bound the audit log. Metrics and traces are covered in
[Monitoring](monitoring.md).

import ConfigTable from "@site/src/components/ConfigTable";

<ConfigTable group="log" />

## Log level and destinations

`LOG_LEVEL` accepts `trace`, `debug`, `info`, `warn`, `error` and `fatal`. Its
default is `debug`, but `warn` when `NODE_ENV=production`, which the container
image sets. Set `LOG_LEVEL=info` to see startup messages in a container.

The backend writes logs to up to three destinations:

| Destination            | Format                         | Level | Enabled by                                           |
| ---------------------- | ------------------------------ | ----- | ---------------------------------------------------- |
| Console (stdout)       | Human-readable (pino-pretty), or JSON with `LOG_FORMAT=json` | `LOG_LEVEL` | always |
| File                   | JSON, one object per line      | `LOG_LEVEL` | `LOG_TO_FILE=true`, path `LOG_FILE_PATH`             |
| OpenTelemetry (Loki)   | OTLP log records with trace IDs | `LOG_OTEL_LEVEL` | always, unless `OTEL_SDK_DISABLED=true` ([Monitoring](monitoring.md)) |

`LOG_OTEL_LEVEL` is the value of `LOG_LEVEL` unless you set it. For example,
`LOG_LEVEL=warn` with `LOG_OTEL_LEVEL=info` keeps the console quiet and sends
informational messages to Loki. The steps of a flow are among them with
`LOG_ENABLE_SESSION_LOGGER=true` ([Session logs](#session-logs)).

For structured logs in a log platform, use the OpenTelemetry export, the JSON
file, or `LOG_FORMAT=json` if the platform collects the output of the container.
With `LOG_FORMAT=json`, one `info` line with port, TLS and sign-in mode replaces
the start banner, which the default format prints at every level. Some output
stays plain text: messages of database migrations and of the container's
entrypoint, the error of a start that fails before the logger is set up,
such as an invalid variable, and the OpenTelemetry SDK's own messages
(`OTEL_LOG_LEVEL`). The file is not rotated; use `logrotate` or similar.

Of an error, the logs contain its type, message, stack trace, code and HTTP
status, with the causes and the errors of an `AggregateError`. Other properties
are left out, because an error of a failed HTTP request also holds the request's
`Authorization` header and body. In Loki they are the fields `exception_type`
(the code, if the error has one), `exception_message` and `exception_stacktrace`,
without the HTTP status and the errors of an `AggregateError`. Session logs
instead write name, message and stack trace of an error in the field `error`.

## HTTP request logs

`LOG_ENABLE_HTTP_LOGGER=true` logs requests and responses of the wallet-facing
endpoints. Management API calls (`/api/...`) and `/health` are never logged this
way. A request is logged with its method, URL, user agent and content type;
the caller's IP address and forwarding headers (`X-Forwarded-For`,
`Forwarded`) are not logged, also not for the public status list and trust
list endpoints. Other request headers, such as `Authorization`, `Cookie` and
`DPoP`, and response headers are never logged.

`LOG_HTTP_RESPONSE_BODY=true` adds response bodies (up to
`LOG_HTTP_RESPONSE_BODY_MAX_LENGTH` bytes). With `LOG_REDACT_SENSITIVE_DATA=true`
(default), their fields `access_token`, `refresh_token`, `id_token`, `c_nonce`,
`credential`, `credentials` and `attestation_challenge` are replaced by
`[redacted]`. Bodies can contain credentials and
personal data; enable it only while debugging.

To inspect decrypted wallet responses during local debugging, set both
`LOG_LEVEL=trace` and `LOG_OID4VP_DECRYPTED_RESPONSE=true`. These logs contain
personal data; never enable this in shared or production environments. They go
to every destination whose level is `trace`; `LOG_OTEL_LEVEL=info` keeps them out
of Loki.

## Session logs

Session logs record the protocol steps of one issuance or presentation
session, each with its result, and the reason of every refusal. Enable them and
choose what is stored in the database:

```env
LOG_ENABLE_SESSION_LOGGER=true
LOG_SESSION_STORE=errors
```

| `LOG_SESSION_STORE` | Stored                                                                  |
| ------------------- | ----------------------------------------------------------------------- |
| `off` (default)     | Nothing; events go only to the log destinations                         |
| `errors`            | Warnings and errors                                                     |
| `all`               | All events                                                              |
| `verbose`           | All events, and the stack trace of each error                           |

`LOG_SESSION_STORE` has no effect without `LOG_ENABLE_SESSION_LOGGER=true`. While
nothing is stored, the **Logs** tab of a session without entries says so in the
web client.

| `level` | Entries |
| --- | --- |
| `info` | Offer created, wallet attestation accepted, authorization completed, token issued, key attestation accepted, claim source called, credential issued, issuance deferred or completed, wallet notification received, credential status changed, session cancelled; presentation request created, response received, credentials verified, result sent |
| `warn` | A check that was skipped or whose failure was tolerated, for example a disabled status check, or a status list that could not be fetched with `best_effort`; a claim source that failed; claims that do not match the presented person; a result that has no webhook endpoint to go to; a failed credential verification |
| `error` | Every refusal with its reason: wallet or key attestation, token request, credential request, authorization or upstream sign-in, presentation response (also one that does not decrypt); a presentation request that could not be created, also one for the authorization; failed or rejected deferred issuance; a failed webhook delivery |

The level is that of the session. In the log destinations, the session log writes a
refusal as `warn`. `error` stays for failures of EUDIPLO, its configuration or a
service it depends on: a failed webhook delivery, a presentation request that could
not be created, claims that could not be fetched or do not match the credential
configuration, a failed signature, a failed deferred issuance, a failed sign-in at an
authentic source, a trust, status or revocation list that could not be loaded to
check a presentation, and any unexpected error.

`AllExceptionsFilter` writes an answer with a `4xx` status as `warn`, with its stack
trace at `debug`, and a `5xx` as `error`. The credential verifiers write a credential
they refuse, such as a revoked one, as `warn`. A credential rejected because a trust,
status or revocation list could not be loaded, or because its status list failed its own
checks, is an `error`, as is an unexpected failure. With `statusCheckMode: best_effort`,
a status list that cannot be fetched is a `warn`, since the credential is accepted.

If an entry cannot be stored, the flow goes on and the backend logs
`Could not store an entry of the session log` as a `warn` with the `sessionId`.

How a result was reached (caches, fetched lists, parsed certificates, HTTP
requests) is not part of the session log; it goes to the log destinations with
`LOG_LEVEL=debug`, with the `sessionId` ([Correlate logs with sessions](#correlate-logs-with-sessions)).
A wallet attestation refused at a PAR endpoint appears only when the request
names the offer with `issuer_state`: without it, there is no session yet. An
accepted one appears at the token endpoint. Requests refused because the offer is
already redeemed or expired, and repeated responses to a presentation that has ended, are
not stored.

A wallet can repeat a request at will, so a session keeps at most 20 undecryptable
or malformed presentation responses, 20 failed upstream sign-ins or presentation
requests, 20 skipped or tolerated checks, and 20 failures of those recorded in the [event register](../concepts/event-register.md).

Read the entries with `GET /api/session/:id/logs` (role `issuance:offer` for
issuance sessions, `presentation:request` for presentation sessions,
`sessions:read` for both) or in the **Logs** tab of a session in the web client.
They are deleted with their session, or earlier after `SESSION_LOG_RETENTION`
seconds; entries of sessions under legal hold are kept ([Data Retention](data-retention.md)).
`verbose` exposes internal file paths of the server to everyone who can read
the session logs; use it for debugging only. The web client shows a stored
stack trace collapsed under **Stack trace**.

With [OpenTelemetry](monitoring.md), an entry's `detail` also holds the `traceId`
of the request that logged it, if the trace was sampled. With `GRAFANA_URL`, the
web client links the entry to its trace; without it, it shows the ID.

## Correlate logs with sessions

Once a request has resolved its session (by offer ID, `walletNonce`, `issuer_state`, code or access token), every following log line of that request, including the HTTP request log, carries `sessionId` and `tenantId`. This works with or without OpenTelemetry; with it, the request span and the span handling the session also get `session.id`.

In Loki, `sessionId` is structured metadata, not part of the text of a line. This query finds the lines that carry the ID of a session:

```logql
{service_name="eudiplo-backend"} | sessionId="<session ID>"
```

The **Logs** button of a session in the web client opens it. The button needs `GRAFANA_URL` ([Monitoring](monitoring.md)) and always uses the default service name; with another `OTEL_SERVICE_NAME`, replace `eudiplo-backend` in the query. The query needs logs sent over OTLP; for JSON log lines collected from a file, filter the text instead: `|= "<session ID>"`.

- Wallet-facing paths carry the session's `walletNonce`, with which anyone can fetch the credential offer or answer the presentation request. Logged URLs and the `url.path` span attribute replace it with `[redacted]` in `/issuers/{tenant}/vci/credential-offers/{walletNonce}`, `/presentations/{walletNonce}/oid4vp/...` and `/presentations/{walletNonce}/iso-18013-7`, and the `auth_session` in `/issuers/{tenant}/authorize/interactive/complete-web-auth/{auth_session}`. Since 10.0; 9.x logged the nonce in the URL and as `req.walletNonce`.
- The values of the query parameters `q` (session and audit log search; a session search can contain a pre-authorized code), `issuer_state`, `request_uri`, `code` and `response_code` are always replaced by `[redacted]` in logged URLs and in the `url.query` span attribute.

To go from a log line or a pasted offer link to the session, search the session list with `GET /api/session?q=...` ([Finding sessions](../concepts/sessions.md#finding-sessions)).

## Audit log

The audit log covers management actions. The steps of each issuance and presentation are recorded in the tenant's hash-chained [event register](../concepts/event-register.md), which survives session deletion.

Changes to a tenant and to its credential, issuance, presentation and
status-list configurations, webhook endpoints, attribute providers,
federation trust anchors and the clients of the
[OpenID Provider](oidc-provider.md) and their secrets are recorded with actor, time and changed fields, as are bundle imports, exports,
exports of single resources as documents (`config_resource_exported`, with kind
and ID), detach and reattach actions, generated client secrets, cancelled sessions (with the
reason), presentations a user requested (`presentation_requested`, with `after.sessionId` and `after.presentationConfigId`; those of API clients are only in the [event register](../concepts/event-register.md#presentations)), the approvals and rejections of deferred issuance (`deferred_transaction_approved`, `deferred_transaction_rejected`, with the dataset digest and the reason; see [Recorded decisions](../issuance/deferred-issuance.md#recorded-decisions)), legal holds set and lifted (`legal_hold_set`, `legal_hold_lifted`, with the reason), [tenant exports](../reference/tenant-export.md) of either variant (`tenant_exported`, with the variant, before the archive is sent), exports of the [event register](../concepts/event-register.md#verify-and-export) (`event_register_exported`, with the requested range as `after.from` and `after.to`, `null` where it is open), generated webhook signing secrets (`webhook_endpoint_signing_secret_generated`, without the secret),
resumed webhook endpoints and redelivered webhook events. A side that a credential offer, a change, or the token request or renewal for a wallet's refresh token records on a webhook endpoint is a `webhook_endpoint_updated` entry with the changed field `sides`; a token request or renewal has no caller and names the system (`Refresh token`) ([sides recorded on the endpoint](../reference/webhooks.md#sides-recorded-on-the-endpoint)). Every change of an issued credential's status, requested or automatic,
is recorded as `credential_status_changed` and every bulk revocation as
`bulk_revocation_created` ([Reasons and requester](../issuance/revocation.md#reasons-and-requester)). Secrets are not recorded: the API keys of webhook endpoints and
attribute providers and the upstream client secrets of chained authorization
servers appear as `[REDACTED]`, and a changed secret is still listed among the
changed fields. A [secret reference](secret-references.md#what-eudiplo-shows)
in their place is no secret and is recorded as written, and so is the ID of a
[secret of the tenant](secrets.md#use-a-secret-in-a-field) (`secretRef`).

Changes through the management API to these objects are recorded with the ID
of the object in `after.id` (where it has one) and the names of the fields the
request sent as changed fields, never their values (no key material, secrets or
passwords) apart from the details the table names. The export of a key chain is
recorded with them, since it is the one request that can hand out a private key:

| Object | Actions |
| --- | --- |
| Key chains | `key_chain_created`, `key_chain_imported`, `key_chain_updated` (also for a certificate stored from the EUDI Hub, with `after.source: eudi_hub`), `key_chain_deleted`, `key_chain_rotated` (with `withdrawReplacedKey`), `key_chain_retired_key_withdrawn` (with `kid`), `key_chain_provider_moved` (the operator moved the tenant's key chains to another KMS provider: `before.kmsProvider`, `after.kmsProvider` and `after.keyChains`), `key_chain_exported` (an export of the key chain, by `GET /api/key-chain/{id}/export` or as its configuration document, with `after.privateKey`: whether the export contained private keys; the document is recorded as `config_resource_exported` as well, with the same request ID; an export that cannot be recorded is not answered) |
| Trust lists | `trust_list_created`, `trust_list_updated`, `trust_list_deleted` |
| API clients | `client_created`, `client_updated` (role changes included), `client_deleted`, `client_secret_rotated` (also when the `tenants:manage` operator rotates it, in the client's tenant; a root client has none, see below) |
| Users | `user_created`, `user_updated`, `user_deleted` |
| Session retention settings | `session_config_updated`, `session_config_reset`, both with the settings that changed as changed fields and the effective values of all settings before and after ([Data Retention](data-retention.md#change-the-settings)) |
| Sessions | `session_deleted` |
| Sealed refresh grants | `refresh_grant_revoked` with the grant ID as `after.id` and the session named in the request as `after.sessionId` ([revoke a single grant](../issuance/authorization-servers.md#refresh-tokens-that-carry-the-claims)) |
| Status lists | `status_list_created`, `status_list_updated`, `status_list_deleted`, `status_list_reconciled` (re-applied status changes from the event register, see [Database](database.md#reconcile-status-lists-after-a-restore)) |
| Status list publication target | `status_list_publication_updated`, `status_list_publication_removed` (the target before and after, its literal secret access key as `<redacted>`); by the system, `status_list_publication_failed` and `status_list_publication_recovered` for the first failed push of a list and the push that ends the failures ([status list publication](../issuance/revocation.md#publish-status-lists-outside-eudiplo)) |
| KMS provider configuration of the tenant | `kms_config_updated` (the names of its top-level fields, never credentials, and in `after.servers` for each provider with a server its ID and the stored `vaultUrl`, `baseUrl`, `auth.tokenUrl` and `tokenUrl`, without user information, query and fragment), `kms_config_reset` (also when the tenant had no configuration of its own) |
| Secrets of the tenant | `secret_created`, `secret_updated` (with `value` in `changedFields` when the stored value was replaced), `secret_deleted`; the entries hold the source, `uses`, `destinations` and `allowAnyDestination`, never a value |
| Caches | `cache_cleared` with `after.cache`: `all`, `trust_list`, `trust_list_sequence_numbers` or `status_list` |
| Uploaded files | `file_uploaded` with the storage key as `after.id`, never the content |

A registration certificate stored from the EUDI Hub is recorded like any other
change of its configuration, as `presentation_config_updated` or
`issuance_config_updated`.

Deleting a session, client or user the tenant does not have answers `204` and
writes no entry, and neither does deleting a session the client may not change
(of another type than its roles cover, or of a configuration outside its
limits). A cache clear by the `tenants:manage` operator, who has no tenant, is
in no tenant's audit log. The rotation of the secret of a root client, which has
no tenant, is written to the application log as a `warn` by `ClientController`,
with the client and who rotated it. Changes made by a configuration import are recorded
as the import, not per object: a bundle import as `config_bundle_imported`,
which lists each resource with its action, and a reattach as
`config_resource_reattached`. The startup import of the tenant folders in
`CONFIG_FOLDER` writes no entry.

### Access and authentication

Refused requests and failed authentication are recorded unless
`AUDIT_LOG_DENIALS=false`:

| Action | Recorded when | `after` |
| --- | --- | --- |
| `access_denied` | A management API request with a valid access token of the tenant is answered `401` or `403`: a role is missing, an offer or configuration change names a configuration outside the client's `allowedIssuanceConfigs` / `allowedPresentationConfigs`, a role may not be granted | `status`, `method`, `route` (the route pattern such as `/api/session/:id`, not the called URL), `reason` |
| `client_authentication_failed` | A client of the tenant sends a wrong secret to the token endpoint of the built-in authorization server (`POST /api/oauth2/token`) | `reason`; never the secret |

The actor is the client or user of the token, or the client that tried to
authenticate. Identical entries (same tenant, actor, status, method and route;
for failed authentication the same client) are recorded once a minute per
instance, with the reason of the first; the next one after the minute counts
the repeats left out in `after.suppressed`. These entries are on by default and
have their own budget under `AUDIT_LOG_MAX_ENTRIES_PER_TENANT` (see below). Requests that name no tenant cannot
go to a tenant's audit log: a missing, expired or invalid access token, a token
without a tenant, an unknown client ID or the root client. Their `401` or `403`
is written to the application log (`AllExceptionsFilter`) with method, path and
reason, as a `warn`: `LOG_LEVEL=error` leaves it out.

### Reads of sessions and evidence

With `AUDIT_LOG_READS=true`, reads of personal data and evidence through the
management API are recorded with the actor and the outcome
(`after.outcome` is `allowed`, `not_found` or `failed`, with `after.status` when
it did not succeed):

| Action | Request |
| --- | --- |
| `session_listed` | `GET /api/session` |
| `session_read` | `GET /api/session/{id}`, with presented credentials and claims (`after.sessionId`) |
| `session_logs_read` | `GET /api/session/{id}/logs` |
| `session_events_read` | `GET /api/session/{id}/events` (once per stream) |
| `session_credential_status_read` | `GET /api/session/{id}/credential-status` |
| `event_register_read` | `GET /api/events` (with `after.sessionId` when it was filtered by a session and found its events) |
| `event_register_verified` | `GET /api/events/verify`; `after.outcome` says whether the request succeeded, not whether the hash chain is intact |
| `audit_log_read` | `GET /api/admin/audit-logs` and `GET /api/admin/audit-logs/search`, without the filters or the search text |

A read refused with `403` is recorded as `access_denied` instead. A session the
client may not see (of another type than its roles cover, or of a configuration
outside its limits) answers `404` and is recorded as a read with outcome
`not_found`, so only with `AUDIT_LOG_READS=true`. Repeated reads with the same
actor, action, outcome and status, and for allowed reads the same `after.sessionId`, are
recorded once a minute per instance, like denials, with `after.suppressed`: an
open session page in the Web Client polls the session every few seconds. An event
stream refused with `429` at the
[limit of open streams](../presentation/receive-results.md#server-sent-events) is
usually not recorded, only written to the application log as a `warn`. Filters
do not make a read a different one, and the two audit log requests share an
action, so they count as the same read. Reads are off
by default because the Web Client reads a session each time it is opened, which
can add many entries; switch them on where access to evidence must be
traceable, and size `AUDIT_LOG_MAX_ENTRIES_PER_TENANT` for the volume.

An export of the event register (`GET /api/events/export`) is recorded as
`event_register_exported` whatever `AUDIT_LOG_READS` says, once per export and
before the file is sent. If the entry cannot be written, the export is refused.

The [publication history](../issuance/revocation.md#publication-history) of a
status list (`GET /api/status-lists/{listId}/publications`) also comes from the
event register, but reading it is not recorded: it names no session and no person.

```env
AUDIT_LOG_READS=true      # record reads of sessions, evidence, the event register and the audit log (default false)
AUDIT_LOG_DENIALS=true    # record refused requests and failed client authentication (default true)
```

Audit entries record no IP address of the caller.

### Reading and exporting the audit log

Read the audit log under **Administration → Activity Logs** in the web client,
or with role `audit:read` through the API:

| Endpoint | Returns |
| --- | --- |
| `GET /api/admin/audit-logs/search` | One page (`page`, `pageSize` up to 100) of the matching entries, newest first, with `total` |
| `GET /api/admin/audit-logs` | The newest matching entries as an array, at most `limit` (1–500, default 100) |
| `GET /api/admin/audit-logs/retention` | The retention limits below, so a client can tell pruned entries from a quiet period |

Both list endpoints take the same filters; all given filters must match. The
search endpoint rejects unknown parameters, the list endpoint ignores them:

| Parameter | Matches |
| --- | --- |
| `from`, `to` | Recorded at or after / at or before this time, ISO 8601 with offset |
| `actionType` | One of these actions, e.g. `oidc_client_deleted`; repeat the parameter for several |
| `objectType` | All actions on one kind of object, e.g. `oidc_client` (not its secrets, which are `oidc_client_secret`, nor its subject key, `oidc_client_subject_key`) |
| `actorType`, `actorId` | `user`, `client` or `system`; the id of the user or client |
| `q` | Text in the action (`credential_config_created` or `Credential Config Created`), in the actor's id or the client it used (`actorId`, `actorDisplay`), in a changed field's name, or in a value the entry records in `after`, such as a session ID. Ignores case; on SQLite only for ASCII letters |
| `requestId` | The `X-Request-Id` header of the call that caused the entry, to match it with your proxy or client logs. Recorded only when the caller or a reverse proxy sets the header |

```http
GET /api/admin/audit-logs/search?from=2026-11-17T14:00:00Z&to=2026-11-17T14:30:00Z&objectType=oidc_client
```

The web client keeps its filters in the URL, so a filtered view can be shared.

Deleting a tenant does not delete its entries. When a tenant is created later with
the same ID, the entries of the deleted one stay in the database (table
`tenant_action_log`, marked with `formerTenant`), but the lists and exports of
the new tenant leave them out. The limits below apply to them separately.
With Keycloak, `user_deleted` is also written when the account
[stays in Keycloak](keycloak.md#4-give-people-access) and only lost the tenant.
`tenant_deleted` records how many accounts were deleted or lost the
tenant (`after.removedUsers`, `after.removedClients`).

The audit log is kept forever unless the operator limits it. Tenants cannot
delete entries; a daily job at 03:00 applies these limits to every tenant:

```env
AUDIT_LOG_RETENTION_DAYS=365          # delete entries older than this, 0 = keep
AUDIT_LOG_MAX_ENTRIES_PER_TENANT=10000  # keep only the newest N per tenant in each group, 0 = all
```

`AUDIT_LOG_MAX_ENTRIES_PER_TENANT` applies to six groups, each on its own. The
entries of one group share a budget of N:

| Group | Entries |
| --- | --- |
| Access | Reads, `access_denied`, `client_authentication_failed`, `presentation_requested` |
| Exports of the register and the tenant | `event_register_exported`, `tenant_exported` |
| Exports of configuration | `config_resource_exported`, `config_bundle_exported` |
| Exports of key chains | `key_chain_exported` |
| Sessions, credentials and deliveries | `session_cancelled`, `session_deleted`, `credential_status_changed`, `bulk_revocation_created`, `refresh_grant_revoked`, `deferred_transaction_approved`, `deferred_transaction_rejected`, `webhook_event_redelivered`, `webhook_endpoint_resumed` |
| Changes | All other entries except `audit_log_pruned` |

A tenant keeps up to six times N entries, and up to N of the `audit_log_pruned`
entries described below: seven times N in total.

An entry can only be pushed out by newer entries of its own group. A caller that
causes many refused requests, reads or presentation requests, repeats an export,
or cancels sessions, changes credential statuses or redelivers webhook events in
a loop therefore cannot push the record of a change out of the log, and nothing
but further key chain exports pushes out the record of a key chain export.

Within a group, the oldest entries go first, whoever caused the newer ones:

- A client with `issuance:offer` that cancels many sessions can push out older
  status changes and approvals. The [event register](../concepts/event-register.md),
  to which this limit does not apply, still shows what was changed or decided, when,
  and the reason code, but not who did it or the comment: these are only in the audit
  log.
- The changes share one budget, and every action in it counts as one, a cleared
  cache (`cache_cleared`) as much as a changed configuration. A caller whose role
  allows such an action, for example `presentation:manage`, can push older changes
  out by repeating it often enough.

If either matters to you, limit the log by age only (`AUDIT_LOG_RETENTION_DAYS`) or
export it as described below.

Each run writes one `audit_log_pruned` entry from the `system` actor for each
tenant whose entries it deleted. `after.deletedEntries` is the number of deleted
entries, and `after` names the limits that deleted them: `retentionDays` with
`olderThan`, `maxEntriesPerTenant`, or both. With
`AUDIT_LOG_MAX_ENTRIES_PER_TENANT`, the newest N of these entries are kept,
apart from the six groups, so that the entry of a run never takes the place of
a change. Earlier `audit_log_pruned` entries are deleted like any other entry
but are not counted, and a run that deletes only those writes no new entry, so a
tenant without other activity does not get a new entry every night.

To keep the audit log outside EUDIPLO, for example in a SIEM, poll
`GET /api/admin/audit-logs/search` with `from` set to the time of the last
entry you read; entries are never changed after they are written. With
`AUDIT_LOG_READS=true` the polling is recorded too, as at most one successful
`audit_log_read` a minute per instance. These entries count towards
`AUDIT_LOG_MAX_ENTRIES_PER_TENANT` like all access entries, so a frequent poller
shortens how long other reads and denials are kept.

Use session logs to answer "what happened in this flow?" and the audit log for
"who changed the configuration or read a session, and when?".
