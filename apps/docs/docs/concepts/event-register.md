---
title: Event Register
description: The append-only, hash-chained record of every issuance step per tenant, how it is protected and how to export and verify it.
---

# Event Register

The event register is the durable evidence of what happened in each issuance. Every tenant has one register: an append-only list of events, each linked to the one before it by a hash. It records the steps of the OID4VCI flow, the signing of each credential and later status changes, with the identifiers and digests an auditor needs, but without claim values or secrets.

Sessions and their logs are not that record. A session holds the current state of a flow, not its history, and it is deleted or anonymized by the [session cleanup](sessions.md#session-cleanup) or by `DELETE /api/session/{id}`. The [audit log](../operate/logging.md#audit-log) records management actions, not the issuance flow. The register stays when the session goes.

## What is recorded

One event per step, in the order the steps happen. A completed pre-authorized issuance produces:

```text
offer.created → token.issued → credential.requested → credential.prepared
→ credential.signed → credential.delivered → notification.received
```

A request refused at the token or credential endpoint ends with `issuance.rejected` and the error the wallet received; a failed check also has its own event, such as `wallet_attestation.checked` or `key_attestation.checked` with `outcome: "failure"`. Authorization code flows add `authorization.completed` (and `presentation.verified` when the authorization asks for a presentation), deferred issuance adds `deferred.pending`, `deferred.completed` or `deferred.failed`, and `deferred.delivered`. Revoking or suspending a credential adds `credential.status_changed`, and every status list token the issuer publishes adds `status_list.published` with the token's digest and the status changes it includes ([publication history](../issuance/revocation.md#publication-history)). The [reference](../reference/event-register.md#event-types) lists every type and its details.

Each event names its tenant, its session, its type and outcome, the reason of a failure, and structured details. Events recorded where the session is at hand also carry the session's `reference` (the one given when the offer was created); the others, such as status changes and steps of the chained or presentation-based authorization servers, have `null` and are found by `sessionId`. Events not tied to a session, such as `status_list.published`, have no `sessionId` either; find them by `type`, and a list's publications with `GET /api/status-lists/{listId}/publications`.

- **Before signing**, `credential.prepared` holds a digest of the payload to sign and of the credential configuration as it was applied, and the status list entry (`uri`, `index`) of the credential. The payload digest is keyed (HMAC-SHA-256 under a key derived from the instance's encryption key), because claims such as a birth date could otherwise be guessed and tested against it; with the instance's key, the operator can recompute it from the payload as signed.
- **The signing call** is `credential.signed`: the key chain, its KMS provider, the algorithm and, when it succeeded, the digest of the signed credential. A failed signature is recorded with `outcome: "failure"`, and the status entry of that attempt is released ([When signing fails](../operate/kms.md#when-signing-fails)).
- **Delivery** in `credential.delivered` lists the digests of the credentials the wallet received, so each can be matched to its signature and status entry.

Claim values never enter the register; where content matters, only its digest does (`sha-256:` or, for the payload and the subject-binding digests, `hmac-sha-256:`, followed by the hex digest of the RFC 8785 JSON). Tokens, codes, nonces, keys and attestations are left out; a wallet attestation is named by its issuer only.

## How it is protected

- **Sequence.** Events of a tenant are numbered 1, 2, 3 … without gaps. A missing number, also before the first stored event, shows that events were removed.
- **Hash chain.** Each event's `hash` is the SHA-256 of all its other fields, including `prevHash`, the hash of the event before it; the first event links to 64 zeros. Changing, inserting or removing an event breaks every link after it.
- **No change or delete.** The API and the backend only append. There is no endpoint, job or configuration that changes or deletes an event, and no database relation to the session, so deleting a session does not touch its events.
- **No step without its evidence.** The evidence of a step that has not yet taken effect is stored before it does: the offer before it is returned, the credential request before nonces are consumed, the payload digest before signing. If the register cannot be written then, the step fails. Once a step has taken effect and cannot be undone (a code redeemed, a credential signed or delivered, a status changed), its event is recorded best effort: a failed write is logged and does not turn the step into an error the wallet could not recover from. Failure events are recorded the same way and never replace the original error.
- **Bounded by wallets.** A wallet can provoke failures at will, for example by repeating a bad token request. At most 20 failure events are kept per session; further ones are logged instead. Token requests for an offer that is already redeemed or expired are not recorded, nor are failures that belong to no issuance session.
- **Concurrent instances.** Several backend instances append to the same register. The unique sequence per tenant decides between them; the loser retries on the new head, so the chain never forks.

The hash of an event is not keyed or signed. Anyone who can write to the database can delete the newest events or rewrite an event and recompute every later hash, and the stored chain still verifies. Tamper evidence against such a writer comes from a `headHash` kept outside the database, in one of two ways:

- **Signed checkpoints.** EUDIPLO signs the head of every register at a fixed interval and stores it in a write-once S3 bucket ([setup](../operate/event-checkpoints.md)). A register that no longer holds an event a checkpoint attests was changed. This is off until a bucket is configured. Events after the last checkpoint are not protected until the next one, and events before the first one are attested as they were found then.
- **Exports.** Keep exports (or at least their manifests) as independent copies, and check that each export links to the one before it.

## Verify and export

Callers with the `audit:read` role can list, verify and export the register through `GET /api/events`, `/api/events/verify` and `/api/events/export`. The export is JSON Lines with a manifest and can be checked without EUDIPLO, with `eudiplo events verify` or a few lines of code in any language; the [format reference](../reference/event-register.md#export-format) describes the endpoints, the file and the [checks](../reference/event-register.md#verify-without-eudiplo). Exporting at regular intervals and keeping each export's `headHash` lets you show later that the register has not been rewritten since: the next export's first event must link to it. With checkpoints, `eudiplo events verify --checkpoints` compares an export with them ([checks](../reference/event-register.md#check-an-export-against-checkpoints)).

## Retention

Events are kept beyond the lifetime of sessions and credentials: the [session cleanup](sessions.md#session-cleanup) does not reach them, and a session's ID, `reference` and failure reasons stay in the register after the session is deleted or anonymized. This release does not prune the register; its size grows with the number of issuance steps (a few hundred bytes per event). Plan database capacity accordingly and keep exports for the period your obligations require.

The register is also what [reconciles the status lists after a database restore](../operate/database.md#reconcile-status-lists-after-a-restore): its status changes are re-applied to lists a backup brought back to an older state. Keep it out of that restore, and export it before restoring.

Deleting a tenant does not delete its events either. A tenant created again with the same ID continues the old chain, and its `audit:read` callers can read the old events. Export the register, or the whole tenant with the [tenant export](../reference/tenant-export.md), before deleting a tenant, and do not reuse the ID of a deleted tenant for another organization.
