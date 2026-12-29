---
title: Webhook events
description: Which events a webhook receives, the type of each payload, and the session status webhook.
---

# Webhook events

Every webhook payload names its event in `type`. A [webhook endpoint](webhooks.md#webhook-endpoints) or the inline `webhook` of a presentation request can list the events it wants in `events`; without it, it receives the events EUDIPLO sent before webhooks could choose. Payloads, delivery and the outbound URL policy are described in [Webhooks](webhooks.md).

## Choose the events

`events` of a webhook endpoint or of an inline presentation request `webhook` lists the events it receives. The `type` of each payload is one of them:

| Event                     | Payload                                                       | Default |
| ------------------------- | ------------------------------------------------------------- | ------- |
| `presentation.result`     | [Presentation webhook](webhooks.md#presentation-webhook)                 | yes     |
| `credential.notification` | [Notification webhook](webhooks.md#notification-webhook)                 | yes     |
| `session.cancelled`       | [Cancellation webhook](webhooks.md#cancellation-webhook)                 | yes     |
| `credentials.revoked`     | [Wallet unit revocation webhook](webhooks.md#wallet-unit-revocation-webhook) | yes     |
| `session.fetched`         | [Session status webhook](#session-status-webhook)             | no      |
| `session.expired`         | [Session status webhook](#session-status-webhook)             | no      |
| `credentials.status_changed` | [Credential status webhook](#credential-status-webhook)    | no      |
| `deferred.pending`        | [Deferred transaction webhook](#deferred-transaction-webhook) | no      |
| `deferred.completed`      | [Deferred transaction webhook](#deferred-transaction-webhook) | no      |
| `deferred.failed`         | [Deferred transaction webhook](#deferred-transaction-webhook) | no      |
| `deferred.approved`       | [Deferred transaction webhook](#deferred-transaction-webhook) | no      |
| `deferred.rejected`       | [Deferred transaction webhook](#deferred-transaction-webhook) | no      |
| `deferred.delivered`      | [Deferred transaction webhook](#deferred-transaction-webhook) | no      |

A webhook without `events` receives the default events, the ones EUDIPLO sent before webhooks could choose. A list replaces the default, so list every event you want, for example `["presentation.result", "session.fetched"]`; it needs at least one event and names each event once. In a configuration file, `"events": null` goes back to the default events; a file without `events` keeps the stored ones ([plan actions](config-bundle-format.md#import-modes-and-plan-actions)). Events that the flow never produces are ignored, for example `credential.notification` on a presentation request. An event the webhook does not list is dropped without a log line.

The [wallet unit revocation webhook](webhooks.md#wallet-unit-revocation-webhook) goes to the endpoint of the credential configuration when it has one. If that endpoint leaves out `credentials.revoked`, nothing is sent; the endpoint of the offer is only tried when the credential configuration names no endpoint, or one that no longer exists.

Leaving out `presentation.result` means that EUDIPLO does not send the presentation result, so no webhook answer can [override the redirect](webhooks.md#redirect-override): the wallet goes to the configured redirect URI. Claim requests to an [attribute provider](attribute-provider-api.md) or a claims webhook do not depend on `events` and carry no `type`.

## Session status webhook

A webhook that lists `session.fetched` or `session.expired` in its `events` is told about these status changes of its session, so that your backend can follow a session without the [event stream](../presentation/receive-results.md). It goes to the session's webhook, as the cancellation webhook does.

```json
{
    "type": "session.fetched",
    "status": "fetched",
    "session": "0b6f3a8e-6d0c-4b8e-9a63-2f1c5d7e9a10",
    "reference": "order-4711",
    "updatedAt": "2026-12-01T10:15:30.123Z"
}
```

| Field       | Description                                                                         |
| ----------- | ----------------------------------------------------------------------------------- |
| `type`      | `session.fetched` or `session.expired`                                              |
| `status`    | The new status: `fetched` or `expired`                                              |
| `session`   | Session ID                                                                          |
| `reference` | Your [reference](../concepts/sessions.md#your-own-reference), when one was set      |
| `updatedAt` | When the status changed (ISO 8601)                                                  |

The body starts with the [event envelope](webhooks.md#event-envelope) (`event_id`, `sequence`, `occurredAt`), left out above.

- **`fetched`**: in a presentation, the wallet fetched the request; in an issuance, the wallet received its credentials and has not sent a [notification](webhooks.md#notification-webhook) yet. Presentations through the Digital Credentials API and ISO 18013-7 have no `fetched` step ([Presentation](../concepts/presentation.md)), so they never send it.
- **`expired`**: the session cleanup, which runs every `SESSION_TIDY_UP_INTERVAL` seconds, found the session unfinished after its expiry. The webhook therefore arrives up to that interval after the session expired.

Final statuses are not reported here: `completed` and `failed` come with the presentation result or the notification, `cancelled` with the cancellation webhook. The response body is ignored.

## Credential status webhook

A webhook that lists `credentials.status_changed` is told about every change of the status of issued credentials: through `POST /api/session/revoke`, [by reference or in bulk](../issuance/revocation.md#revoke-by-reference), and the changes EUDIPLO makes itself ([causes](../issuance/revocation.md#reasons-and-requester)). Use it to inform the holder. One webhook is sent per session and credential type; bulk revocations and disclosure-policy changes work one status list at a time and send one per session, credential type and list. Each one goes through the [outbox](webhooks.md#delivery): it is stored and retried until your receiver answers with `2xx`, and none is dropped; a bulk revocation waits until each event is stored before it continues. It goes to the webhook endpoint of the credential configuration when it has one that exists, otherwise to the session's webhook while the session exists, as the cancellation webhook does.

```json
{
    "type": "credentials.status_changed",
    "session": "a6318799-dff4-4b60-9d1d-58703611bd23",
    "reference": "order-4711",
    "credentialConfigurationId": "membership",
    "status": 1,
    "previousStatus": [0, 2],
    "reason": "attribute_invalid",
    "cause": "api",
    "statusEntries": [
        {
            "uri": "https://eudiplo.example.com/issuers/membership-demo/status-management/status-list/3f1c…",
            "idx": 42
        },
        {
            "uri": "https://eudiplo.example.com/issuers/membership-demo/status-management/status-list/3f1c…",
            "idx": 4711
        }
    ],
    "changedAt": "2026-12-01T10:15:30.123Z",
    "publishedAt": "2026-12-01T10:15:30.456Z"
}
```

| Field                       | Description                                                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `type`                      | Always `credentials.status_changed`                                                                                                                          |
| `session`                   | Issuance session the credentials were issued in; it may be deleted already                                                                                   |
| `reference`                 | Your [reference](../concepts/sessions.md#your-own-reference) of the offer, when one was set and recorded                                                     |
| `credentialConfigurationId` | Credential type                                                                                                                                              |
| `status`                    | The new status: `0` valid, `1` revoked, `2` suspended                                                                                                        |
| `previousStatus`            | The status each entry had before, in the order of `statusEntries`                                                                                            |
| `reason`                    | The requested [reason code](../issuance/revocation.md#reasons-and-requester) (absent when none was given), or the fixed code of an automatic change; for `reconcile`, the reason of the re-applied change |
| `cause`                     | `api`, `bulk_revocation`, `active_credentials`, `wallet_unit_revoked`, `disclosure_policy_changed` or `reconcile` |
| `statusEntries`             | The changed status list entries (`uri`, `idx`), as in the credentials                                                                                        |
| `changedAt`                 | When the status was changed (ISO 8601)                                                                                                                       |
| `publishedAt`               | When the status lists holding the change were signed again; absent without `immediateUpdate`, when the lists are signed on the first fetch after their `ttl`; always set for `reconcile`, unless the list could not be signed |
| `bulkRevocationId`          | The bulk revocation job, for cause `bulk_revocation`                                                                                                         |

The comment and the requester are not sent; they are in the audit log and in `GET /api/session/{id}/credential-status`. The webhook is sent after the change was stored, and a failed delivery is only logged. A credential revoked with its wallet unit also gets the [wallet unit revocation webhook](webhooks.md#wallet-unit-revocation-webhook) (`credentials.revoked`), which webhooks receive by default. The response body is ignored.

## Deferred transaction webhook

A webhook that lists the `deferred.*` events is told about the [deferred transactions](../issuance/deferred-issuance.md) of its credential configurations: `deferred.pending` when the wallet's credential request is deferred and the wallet receives a `transaction_id`, and the other events when the transaction changes. Use `deferred.pending` to learn the `transaction_id` that your backend completes, fails, approves or rejects, instead of looking it up with `GET /api/issuer/deferred`. It goes to the webhook endpoint of the credential configuration when it has one that exists, otherwise to the webhook endpoint of the offer while the session exists, as the credential status webhook does. The webhook of a presentation request never receives these events.

```json
{
    "type": "deferred.pending",
    "status": "pending",
    "transaction_id": "8a1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
    "session": "a6318799-dff4-4b60-9d1d-58703611bd23",
    "reference": "order-4711",
    "credentialConfigurationId": "membership",
    "cause": "claims_source",
    "interval": 5,
    "expiresAt": "2026-12-02T10:15:30.123Z",
    "changedAt": "2026-12-01T10:15:30.123Z"
}
```

| Event                | Sent when                                                                                                   | `status` after it |
| -------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------- |
| `deferred.pending`   | The credential request was deferred and the transaction created                                             | `pending`         |
| `deferred.completed` | The credential was issued, by `complete` or by the approval that completes the required number; it waits for the wallet | `ready`           |
| `deferred.failed`    | The transaction was failed through `fail`, by a rejecting [subject-binding check](../issuance/attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) of the completion, because the status maintenance period of its attestations ended, or because the [`valid_until`](../issuance/deferred-issuance.md) of its claims passed before it was issued, or because its deferral could not be encrypted for the wallet | `failed`          |
| `deferred.approved`  | A person with `issuance:approve` approved the dataset; the approval that issues comes after `deferred.completed` (or `deferred.failed`), as in the event register | `pending`; after the approval that issues, `ready` (or `failed`) |
| `deferred.rejected`  | A person with `issuance:approve` rejected the transaction                                                   | `rejected`        |
| `deferred.delivered` | The wallet fetched the credential                                                                           | `retrieved`       |

| Field                       | Description                                                                                                                       |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `type`                      | One of the events above                                                                                                           |
| `status`                    | The transaction's status after the change, as in [Transaction states](../issuance/deferred-issuance.md#transaction-states) |
| `transaction_id`            | The OpenID4VCI `transaction_id` the wallet received; the `{transactionId}` of the `/api/issuer/deferred` requests                  |
| `session`                   | Issuance session of the transaction                                                                                               |
| `reference`                 | Your [reference](../concepts/sessions.md#your-own-reference) of the offer, when one was set and the session still exists           |
| `credentialConfigurationId` | Credential configuration of the deferred credential                                                                               |
| `cause`                     | `deferred.pending` only: why the credential was deferred. `claims_source`: the attribute provider or the offer's claims webhook answered `deferred`; `subject_binding`: the subject-binding check held the claims for review; `approval`: the credential configuration requires [approval](../issuance/deferred-issuance.md#approve-before-issuance). Only one cause is named: `subject_binding` before `claims_source`; a request the claims source deferred names `claims_source` also when the configuration requires approval, since its completion then waits for approval |
| `interval`                  | `deferred.pending` only: the polling interval the wallet received, in seconds                                                     |
| `expiresAt`                 | `deferred.pending` only: when the transaction expires (ISO 8601)                                                                  |
| `reason`                    | `deferred.failed`: why it failed, for `fail` the text as you sent it. The wallet receives it as `error_description`, with [characters OID4VCI does not allow](../issuance/deferred-issuance.md#3-complete-or-fail-the-transaction) replaced; `deferred.rejected`: the [rejection reason code](../issuance/deferred-issuance.md#reject) |
| `approvalsGiven`, `approvalsRequired` | `deferred.approved` only: the approvals given so far, this one included, and the approvals the transaction needs        |
| `changedAt`                 | When the transaction changed (ISO 8601)                                                                                           |

The body starts with the [event envelope](webhooks.md#event-envelope) (`event_id`, `sequence`, `occurredAt`), left out above. It carries no claim values, no dataset digest and no approver; the free text of a rejection is not sent either. Each event is stored in the [outbox](webhooks.md#delivery) before the request that caused it is answered: `deferred.pending` before the wallet receives its `transaction_id`, `deferred.delivered` before the wallet receives the credential, the others before the `complete`, `fail`, `approve` or `reject` request is answered. A transaction that expires sends no event. The response body is ignored.
