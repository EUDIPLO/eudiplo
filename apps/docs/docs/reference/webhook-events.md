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
