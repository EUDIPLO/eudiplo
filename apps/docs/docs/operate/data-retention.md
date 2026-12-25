---
title: Data Retention
description: How long EUDIPLO keeps session claims, evidence, logs and issuance records, and how a legal hold suspends deletion.
---

# Data Retention

Sessions hold personal data, and some of it is also evidence you may have to
keep. EUDIPLO therefore keeps each kind of session data for its own period,
keeps the record of issued credentials that carry a status, and lets you put
sessions under legal hold.

## Retention categories

A maintenance job runs every `SESSION_TIDY_UP_INTERVAL` seconds (at least `60`, default
`3600`). It marks open sessions whose lifetime has passed as `expired`, then
applies these periods, counted from the creation of the session (session logs:
from the time of each entry):

| Category | What it covers | Global default | Tenant setting (`/api/session-config`) |
| --- | --- | --- | --- |
| Claims | `credentialPayload`, `auth_queries`, `offer`, `requestObject`, `responseEncryptionPrivateJwk`, `externalSubject` (the subject at an external authorization server), `refresh_token`, `subjectBindings` (the digests of a [subject-binding check](../issuance/attribute-provider.md#check-that-the-claims-belong-to-the-presented-person)), the session's [authorizations at authentic sources](../issuance/authentic-sources.md#authorization-step) (tokens and claims about the person, deleted) and the claims from the upstream provider that the [chained authorization server](../issuance/authorization-servers.md#chained) keeps for the session (`upstreamIdTokenClaims`, `upstreamAccessTokenClaims`; cleared, the authorization session and its refresh token stay) | `SESSION_TTL` (`86400`) | `ttlSeconds` |
| Evidence | `credentials`: the presented credentials and their verification results; a [subject-binding](../issuance/attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) check of a deferred completion after this period finds no presented credential | `SESSION_EVIDENCE_RETENTION`, unset = the TTL | `evidenceRetentionSeconds` |
| Session logs | [Stored session log entries](logging.md#session-logs) | `SESSION_LOG_RETENTION` (counted from each entry), unset = until the session is deleted | `logRetentionSeconds` |
| Issuance records | Issuance sessions whose credentials carry a status | `SESSION_KEEP_ISSUANCE_RECORDS` (`true`) | `keepIssuanceRecords` |
| Audit log | The tenant [audit log](logging.md#audit-log) | `AUDIT_LOG_RETENTION_DAYS`, `AUDIT_LOG_MAX_ENTRIES_PER_TENANT` | none: only the operator sets it |
| Webhook events | Bodies of [webhook events](../reference/webhooks.md#delivery), presented credentials included | `WEBHOOK_EVENT_RETENTION` (7 days); events of a session under legal hold are kept | none |
| Credential status changes | Who changed the status of an issued credential, when and why ([Revocation](../issuance/revocation.md#reasons-and-requester)) | kept without limit | none |
| Deferred transactions | The claims waiting for [approval](../issuance/deferred-issuance.md#recorded-decisions) (encrypted, removed once the transaction is decided), the approvers and the rejection text; the session's `createdBy` (who created the offer) stays with the session | deleted 24 hours after the transaction was created | none |
| Event register | The hash-chained [event register](../concepts/event-register.md#retention) of issuance steps and [presentations](../concepts/event-register.md#presentations), without claim values | kept without limit: deleting events would break the hash chain. With `EVENT_REGISTER_REFERENCE=false`, new events leave out the session's `reference` ([personal data](../concepts/event-register.md#personal-data)) | none |

The chained server clears the upstream claims of an authorization whose issuance session was already deleted once its own authorization session is older than the claim period. No credential request reaches them in the meantime: it fails without a session.

With `token.refreshTokenClaims: "session"` (the default), a refresh token stops working with the claims of its session: the built-in server's is cleared with them, and the chained and OID4VP servers refuse a refresh with `invalid_grant` once the claims are due for removal and drop the token. After the session is deleted, they still accept the refresh, and the credential request fails. Credential requests with tokens of an [external authorization server](../issuance/authorization-servers.md#external) are refused once `externalSubject` is cleared, because EUDIPLO can no longer tell whose offer it is.

A refresh token of an authorization server with `token.refreshTokenClaims: "token"` carries the claims itself, encrypted, so refreshing works after the claims of the session are cleared ([Refresh tokens that carry the claims](../issuance/authorization-servers.md#refresh-tokens-that-carry-the-claims)). The new session of each refresh follows these periods, except for its claims: they are removed a minute after the access token of that refresh has expired, checked every minute, unless a legal hold names the session. The built-in server keeps a `refresh_grant` row per such token, with no personal data (tenant, expiry, the hash of the token ID), and deletes it every `SESSION_TIDY_UP_INTERVAL` once the token has expired. Issuance sessions and status entries of such a grant keep its ID (`refreshGrantId`, no personal data) as long as they are kept, so that revoking their credentials stops the grant also after the sessions are deleted. Deleting a session does not stop its grant; use `POST /api/session/{id}/revoke-refresh` for that.

`SESSION_CLEANUP_MODE` (tenant: `cleanupMode`) decides what happens to the
session itself:

- `full` (default): a session is deleted once both its claims and its evidence
  period have passed, with its log entries. Until then, the category that is
  due is cleared. With `evidenceRetentionSeconds` longer than `ttlSeconds`, a
  session therefore loses its claims after the TTL and is deleted when its
  evidence period ends.
- `anonymize`: no session is deleted. Claims and evidence are cleared when
  their period has passed. Status, timestamps, protocol metadata, `outcome`,
  the plaintext `reference`, `createdBy` (the user or client that created the
  offer; for a presentation the client that requested it, never the user),
  `cancelReason`, `credentialConfigurationIds`,
  `requestedConfigurationIds`,
  `credentialConfigVersions` (the [version](../issuance/credential-configuration.md#versions)
  of each credential configuration), `issuancePolicies` (the [issuance policy](../issuance/issuance-policies.md)
  ID, version and OID per credential configuration), `lastIssuanceError` and
  `credentialLifetimes` (the [credential lifetime](../issuance/credential-offers.md#credential-lifetime)
  the offer set) are kept.

The variables are listed in the [environment reference](../reference/environment-variables.md#session).

## Issuance records

While `keepIssuanceRecords` is on (the default), an issuance session that
allocated a status list entry for one of its credentials is an issuance record:

- `DELETE /api/session/{id}` answers `409 Conflict` and changes nothing. The
  session list and detail name the reason in `deletionProtection`
  (`issuance_record`), and the Web Client offers no Delete for such sessions.
- The maintenance job never deletes it, also in `full` mode. It clears claims
  and evidence when their periods pass, and keeps the status, timestamps,
  `reference`, `credentialConfigurationIds`,
  `requestedConfigurationIds`, `credentialConfigVersions`,
  `issuancePolicies`, `credentialLifetimes`, `lastIssuanceError` and `outcome`.
- Its status list entries are never removed by a retention step, so its
  credentials can still be revoked, suspended or reinstated with
  `POST /api/session/revoke` and the Web Client.

Turning `keepIssuanceRecords` off lets the retention rules and the API delete
such sessions again. Their status list entries stay either way; without the
session, its credentials can only be changed through
`POST /api/session/revoke` with the session ID. Deleting a tenant deletes its
sessions, issuance records included.

## Legal hold

A legal hold suspends every retention step for the sessions it names: they are
neither deleted nor anonymized, their log entries are kept, and
`DELETE /api/session/{id}` answers `409 Conflict` (`deletionProtection`:
`legal_hold`). A hold names one session, or a `reference`: then it covers every
session of the tenant with that reference, also sessions created later.

```bash
# Set a hold (role tenant:admin)
curl -X POST https://eudiplo.example/api/legal-hold \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{ "reference": "order-4711", "reason": "case 2026-114" }'

# List holds (roles tenant:admin or audit:read)
curl https://eudiplo.example/api/legal-hold -H "Authorization: Bearer $TOKEN"

# Lift a hold (role tenant:admin)
curl -X DELETE https://eudiplo.example/api/legal-hold/<id> -H "Authorization: Bearer $TOKEN"
```

Name exactly one of `sessionId` and `reference`; a `sessionId` must be a session
of the tenant. The `reason` (up to 500 characters) is stored in plaintext with
the hold and in the audit log: never put personal data into it. Setting and
lifting a hold are recorded in the audit log as `legal_hold_set` and
`legal_hold_lifted`. Once a hold is lifted, the next run of the maintenance job
applies the retention periods again, by creation time, so a session that is
overdue by then is cleared or deleted right away.

The [tenant export](../reference/tenant-export.md) includes the legal holds and
exports sessions as they are stored: a session whose claims were already removed
is exported without them. Exporting deletes no data and changes no retention; it only adds a
`tenant_exported` entry to the audit log.

## Change the settings

A tenant changes its settings with `PUT /api/session-config` (roles
`issuance:manage` or `presentation:manage`), or under
**Sessions → Session Settings** in the Web Client. The settings apply to the
sessions of both sides, so a change that removes data sooner needs
`tenant:admin`: a `ttlSeconds`, `evidenceRetentionSeconds` or
`logRetentionSeconds` shorter than the one in effect, or `cleanupMode` `full`
instead of `anonymize`. The setting in effect is the tenant's value or else
the global default, so removing a longer tenant value with `null` or with
`DELETE /api/session-config` counts as well, and so does a
`logRetentionSeconds` where logs were kept until their session is deleted. Without `tenant:admin` such a
request answers `403` with code `RETENTION_SHORTENED` and the `settings`
concerned; longer periods and `anonymize` stay with the two manage roles.
For a user without `tenant:admin` the Web Client says so on the page, shows the
value in effect next to a global default, does not offer Full Delete where
sessions are anonymized, and does not send a period shorter than the one in
effect. It does not know the global default of a setting the tenant stores, so
a cleared field and **Reset to Defaults** are sent, and the refusal names the
settings concerned.
Changing `keepIssuanceRecords`, and `DELETE /api/session-config` while it is
stored, needs `tenant:admin` too. Every change is recorded in the audit log
(`session_config_updated`, `session_config_reset`) with the stored settings
before and after it. This example needs `tenant:admin`: it stores
`keepIssuanceRecords`, which counts as changing it where none is stored (that
refusal carries no code), and with the default settings its `ttlSeconds` and
`logRetentionSeconds` are shorter:

```json
{
  "ttlSeconds": 3600,
  "cleanupMode": "full",
  "evidenceRetentionSeconds": 31536000,
  "logRetentionSeconds": 2592000,
  "keepIssuanceRecords": true
}
```

Periods are whole numbers of seconds, at least 60 and at most 100 years
(3,153,600,000); the same bounds apply to the variables. Fields left out of the
request keep their stored value; `null` removes the override of
`ttlSeconds`, `evidenceRetentionSeconds`, `logRetentionSeconds` or
`keepIssuanceRecords`, so the global default applies again. A stored
`cleanupMode` cannot be removed on its own: `DELETE /api/session-config`
restores the global defaults for every field. The settings belong to the
tenant, so for a file-managed tenant both requests return `409 Conflict`
([Configuration as Code](configuration-as-code.md#configuration-model)); set
them in the tenant's `info.json` under `sessionConfig` instead.

`GET /api/session/stats` reports the effective values of every category under
`retention`.
