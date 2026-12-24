---
title: Event Register
description: The append-only, hash-chained record of every issuance step and presentation per tenant, how it is protected and how to export and verify it.
---

# Event Register

The event register is the durable evidence of what happened in each issuance and presentation. Every tenant has one register: an append-only list of events, each linked to the one before it by a hash. It records the steps of the OID4VCI flow, the signing of each credential, later status changes and [presentations](#presentations), with the identifiers and digests an auditor needs, but without claim values or secrets.

Sessions and their logs are not that record. A session holds the current state of a flow, not its history, and it is deleted or anonymized by the [session cleanup](sessions.md#session-cleanup) or by `DELETE /api/session/{id}`. The [audit log](../operate/logging.md#audit-log) records management actions, not the issuance or presentation flow. The register stays when the session goes.

## What is recorded

One event per step, in the order the steps happen. A completed pre-authorized issuance produces:

```text
offer.created → token.issued → credential.requested → credential.prepared
→ credential.signed → credential.delivered → notification.received
```

A request refused at the token or credential endpoint ends with `issuance.rejected` and the error code the wallet received; a failed check also has its own event, such as `wallet_attestation.checked` or `key_attestation.checked` with `outcome: "failure"`. Authorization code flows add `authorization.completed` (and `presentation.verified` when the authorization asks for a presentation), deferred issuance adds `deferred.pending`, `deferred.completed` or `deferred.failed`, and `deferred.delivered`. Revoking or suspending a credential adds `credential.status_changed`, and every status list token the issuer publishes adds `status_list.published` with the token's digest and the status changes it includes ([publication history](../issuance/revocation.md#publication-history)). The [reference](../reference/event-register.md#event-types) lists every type and its details.

Each event names its tenant, its session, its type and outcome, a general reason of a failure, and structured details. Events recorded where the session is at hand also carry the session's `reference` (the one given when the offer was created), unless [the operator leaves it out](#personal-data); the others, such as status changes and steps of the chained or presentation-based authorization servers, have `null` and are found by `sessionId`. Events not tied to a session, such as `status_list.published`, have no `sessionId` either; find them by `type`, and a list's publications with `GET /api/status-lists/{listId}/publications`.

- **Before signing**, `credential.prepared` holds a digest of the payload to sign and of the credential configuration as it was applied, and the status list entry (`uri`, `index`) of the credential. The payload digest is keyed (HMAC-SHA-256 under a key derived from the instance's encryption key), because claims such as a birth date could otherwise be guessed and tested against it; with the instance's key, the operator can recompute it from the payload as signed.
- **The signing call** is `credential.signed`: the key chain, its KMS provider, the algorithm and, when it succeeded, the digest of the signed credential. A failed signature is recorded with `outcome: "failure"`, and the status entry of that attempt is released ([When signing fails](../operate/kms.md#when-signing-fails)).
- **Delivery** in `credential.delivered` lists the digests of the credentials the wallet received, so each can be matched to its signature and status entry.

Claim values never enter the register; where content matters, only its digest does (`sha-256:` or, where claims could be guessed, the keyed `hmac-sha-256:`, followed by the hex digest). Tokens, codes, nonces, keys and attestations are left out; an accepted wallet attestation is named by its issuer only, a refused one not at all.

### Presentations

For each presentation requested with `POST /api/verifier/offer`, the register answers which data was asked for, on whose behalf, and whether it was received and passed on:

```text
presentation.requested → presentation.accepted → presentation.result_delivered
```

- **Requested.** `presentation.requested` names the presentation configuration, the credential queries with their types and claim paths, and the API client that made the request. For a request by a user it names only the client they used, such as the web client; the user is in the [audit log](../operate/logging.md#audit-log), as `presentation_requested` with the `sessionId`, whose entries can be pruned. A keyed digest of the configuration shows whether it changed before the presentation arrived.
- **Received.** `presentation.accepted` says that the verifier accepted the presentation and which checks the configuration left out. If the wallet answers with an error or the verifier refuses the presentation, `presentation.rejected` holds the error code instead.
- **Passed on.** `presentation.result_delivered` says that a webhook accepted the result with the presented claims, or that EUDIPLO gave up. It names the webhook endpoint; for a webhook given in the request it says only that. Without this event, the result was not delivered to a webhook so far: there is no webhook that receives results, the delivery is [still waiting](../reference/webhooks.md#delivery), or the webhook event was deleted after `WEBHOOK_EVENT_RETENTION` while its endpoint was paused. Your system can also read the claims from the session: that is not in the register, but in the audit log with [`AUDIT_LOG_READS=true`](../operate/logging.md#reads-of-sessions-and-evidence).

The events record what was requested, not what the wallet disclosed, and never a claim value, a value a claim must have, transaction data or a text of the wallet. Their `reference` is always `null`; find them by `sessionId`.

Of an [OpenID Connect sign-in](../operate/oidc-provider.md), which anyone can start, neither the request nor a refusal is recorded, only the accepted presentation, with the client the person signs in to, and, with a webhook, the delivery of its result. A presentation that the authorization of an issuance requires has a single `presentation.verified` on the issuance session. A request that expires or is cancelled adds no further event, and neither does a response EUDIPLO cannot assign or that leaves the session open.

## Personal data

Events are never deleted, so new events do not repeat the text of requests and errors:

- **Reason.** The `reason` of a failure is a fixed text, or one EUDIPLO composes from the tenant's configuration, such as the claim paths of a subject-binding rule. The message of the underlying error can quote what a wallet, a claim source or an API call sent, so it stays out. Find it in the server log, or by `sessionId` in the [session log](../operate/logging.md#session-logs) while the session exists; [what each `reason` leaves out](../reference/event-register.md#reasons) lists where. Only `status_list.pushed`, which concerns no person, keeps the error of the publication target.
- **Digests.** Digests of content that could be guessed, such as claims, are keyed with a key derived from the instance's encryption key.
- **Reference.** By default, an event keeps the session's `reference`, which your system chose. If your references can be linked to a person, set `EVENT_REGISTER_REFERENCE=false`: new events then have `reference: null`. To find the events of a reference, [search the sessions](sessions.md#search) for it and list the events by `sessionId`; this works until the session is deleted. The setting applies to the whole instance, and the chain verifies across a change of it.
- **People.** Of a user who requests a presentation, the register keeps only that it was a user and which client they used, never who.

The `sessionId`, `transactionId` and status list index of an event stay. They lead to a person only through data kept elsewhere, such as the session or your own records.

Events recorded earlier do not change, because changing one breaks the hash chain. Those of releases before this protection can hold error messages, an unkeyed dataset digest and references. The setting affects only the register: the session, the status entries of its credentials, legal holds, bulk revocations and stored webhook events keep their own copy of the reference, and so do the [audit log](../operate/logging.md#audit-log) entries of status changes, legal holds and bulk revocations.

## How it is protected

- **Sequence.** Events of a tenant are numbered 1, 2, 3 … without gaps. A missing number, also before the first stored event, shows that events were removed.
- **Hash chain.** Each event's `hash` is the SHA-256 of all its other fields, including `prevHash`, the hash of the event before it; the first event links to 64 zeros. Changing, inserting or removing an event breaks every link after it.
- **No change or delete.** The API and the backend only append. There is no endpoint, job or configuration that changes or deletes an event, and no database relation to the session, so deleting a session does not touch its events.
- **No step without its evidence.** The evidence of a step that has not yet taken effect is stored before it does: the offer and the presentation request before they are returned, the credential request before nonces are consumed, the payload digest before signing. If the register cannot be written then, the step fails. Once a step has taken effect and cannot be undone (a code redeemed, a credential signed or delivered, a status changed, a presentation accepted), its event is recorded best effort: a failed write is logged and does not turn the step into an error the wallet could not recover from. Failure events are recorded the same way and never replace the original error.
- **Bounded by wallets.** A wallet can provoke failures at will, for example by repeating a bad token request. At most 20 failure events are kept per session; further ones are logged instead. Token requests refused because the offer is already redeemed or expired are not recorded, nor are failures that belong to no session. A presentation request ends once, so it adds at most one `presentation.accepted` or `presentation.rejected`.
- **Concurrent instances.** Several backend instances append to the same register. The unique sequence per tenant decides between them; the loser retries on the new head, so the chain never forks.

The hash of an event is not keyed or signed. Anyone who can write to the database can delete the newest events or rewrite an event and recompute every later hash, and the stored chain still verifies. Tamper evidence against such a writer comes from a `headHash` kept outside the database, in one of two ways:

- **Signed checkpoints.** EUDIPLO signs the head of every register at a fixed interval and stores it in a write-once S3 bucket ([setup](../operate/event-checkpoints.md)). A register that no longer holds an event a checkpoint attests was changed. This is off until a bucket is configured. Events after the last checkpoint are not protected until the next one, and events before the first one are attested as they were found then.
- **Exports.** Keep exports (or at least their manifests) as independent copies, and check that each export links to the one before it.

## Verify and export

Callers with the `audit:read` role can list, verify and export the register through `GET /api/events`, `/api/events/verify` and `/api/events/export`. The export is JSON Lines with a manifest and can be checked without EUDIPLO, with `eudiplo events verify` or a few lines of code in any language; the [format reference](../reference/event-register.md#export-format) describes the endpoints, the file and the [checks](../reference/event-register.md#verify-without-eudiplo). Exporting at regular intervals and keeping each export's `headHash` lets you show later that the register has not been rewritten since: the next export's first event must link to it. Every export through `/api/events/export` is recorded in the [audit log](../operate/logging.md#reads-of-sessions-and-evidence) as `event_register_exported`, a [tenant export](../reference/tenant-export.md), which contains the register too, as `tenant_exported`; lists and checks are recorded with `AUDIT_LOG_READS=true`. With checkpoints, `eudiplo events verify --checkpoints` compares an export with them ([checks](../reference/event-register.md#check-an-export-against-checkpoints)).

## Retention

Events are kept beyond the lifetime of sessions and credentials: the [session cleanup](sessions.md#session-cleanup) does not reach them, and a session's ID, its `reference` (unless [left out](#personal-data)) and general failure reasons stay in the register after the session is deleted or anonymized. This release does not prune the register; its size grows with the number of issuance steps and presentations (two to three events per presentation, a few hundred bytes per event, up to about 16 KB for a request of many claims). Plan database capacity accordingly and keep exports for the period your obligations require.

The register is also what [reconciles the status lists after a database restore](../operate/database.md#reconcile-status-lists-after-a-restore): its status changes are re-applied to lists a backup brought back to an older state. Keep it out of that restore, and export it before restoring.

Deleting a tenant does not delete its events either. A tenant created again with the same ID continues the old chain, and its `audit:read` callers can read the old events. Export the register, or the whole tenant with the [tenant export](../reference/tenant-export.md), before deleting a tenant, and do not reuse the ID of a deleted tenant for another organization.
