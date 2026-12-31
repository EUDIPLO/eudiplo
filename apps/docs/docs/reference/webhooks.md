---
title: Webhooks
description: Webhook payloads, configuration, authentication and delivery semantics.
---

# Webhooks

EUDIPLO sends a webhook when a presentation ends, when a wallet reports what it did with an issued credential, when an operator cancels a session and when credentials are revoked with their wallet unit. On request, it also reports when a wallet fetched a session, when a session expired, when the status of issued credentials changed and when a deferred transaction was created or changed. This page is the reference for these payloads, for where webhooks are configured, and for how they are delivered. Claim requests during issuance use a different contract, described in the [attribute provider API](attribute-provider-api.md).

## Overview

| Webhook                                     | Sent when                                                                                         | Configured by                                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [Presentation result](#presentation-webhook) | An OID4VP, Digital Credentials API or ISO 18013-7 presentation ends as `completed` or `failed`   | Inline `webhook` of `POST /api/verifier/offer`, otherwise `webhookEndpointId` of the presentation configuration |
| [Issuance notification](#notification-webhook) | The wallet calls the OID4VCI notification endpoint                                              | `webhookEndpointId` of `POST /api/issuer/offer`                                                         |
| [Cancellation](#cancellation-webhook)       | An operator cancelled a pending session                                                           | The session's webhook: inline `webhook` of the presentation request, otherwise the endpoint of the offer or presentation configuration |
| [Wallet unit revocation](#wallet-unit-revocation-webhook) | EUDIPLO revoked credentials because their wallet unit attestation was revoked | `webhookEndpointId` of the credential configuration, otherwise of the offer while the session exists |
| [Session status](webhook-events.md#session-status-webhook)   | A wallet fetched the session, or the session expired; only when the webhook [lists the event](webhook-events.md#choose-the-events) | The session's webhook, as for cancellation |
| [Credential status](webhook-events.md#credential-status-webhook) | The status of issued credentials changed, through the API, a bulk revocation or automatically; only when the webhook lists `credentials.status_changed` | `webhookEndpointId` of the credential configuration, otherwise the session's webhook while the session exists |
| [Deferred transaction](webhook-events.md#deferred-transaction-webhook) | A credential request was deferred (`deferred.pending`, with the `transaction_id`), or its transaction was completed, failed, approved, rejected or fetched; only when the webhook lists the `deferred.*` event | `webhookEndpointId` of the credential configuration, otherwise of the offer while the session exists |

Each webhook goes to the one URL configured for that flow. Every payload names its event in `type`, and a webhook can [choose the events](webhook-events.md#choose-the-events) it receives.

An example receiver for the [notification webhook](#notification-webhook), plus an endpoint that logs any webhook it receives, is in [EUDIPLO/examples](https://github.com/EUDIPLO/examples/tree/main/webhook).

## Configure a webhook

### Webhook endpoints

A webhook endpoint is a reusable, tenant-scoped target, managed under `/api/issuer/webhook-endpoints` by clients with the `issuance:manage` or `presentation:manage` role ([an endpoint in use needs the role of the side that uses it](#who-may-change-an-endpoint)). Configurations and offers reference it by `id`.

```json
{
    "id": "membership-results",
    "name": "Membership results",
    "url": "https://backend.example.com/eudiplo/webhook",
    "auth": {
        "type": "apiKey",
        "config": { "headerName": "x-api-key", "value": "replace-with-a-random-secret" }
    },
    "events": ["presentation.result", "session.fetched", "session.expired"]
}
```

| Field         | Required | Description                                       |
| ------------- | -------- | ------------------------------------------------- |
| `id`          | yes      | Identifier within the tenant; a create with an `id` in use answers `409`, change the endpoint with `PATCH` |
| `name`        | yes      | Display name                                      |
| `description` | no       | Free text                                         |
| `url`         | yes      | Target of the `POST` requests                     |
| `auth`        | yes      | `{ "type": "none" }` or the `apiKey` object above. `value` is the key, or `{ "secretRef": "<id>" }` to use a [secret of the tenant](../operate/secrets.md#use-a-secret-in-a-field) |
| `events`      | no       | The [events](webhook-events.md#choose-the-events) sent to this endpoint; without it, the default events. `null` in a `PATCH` goes back to the default |

With `apiKey`, EUDIPLO sends `value` in the header named `headerName`. To let your receiver check that a body comes from EUDIPLO unchanged, give the endpoint a [signing secret](#signatures); webhooks of a presentation request and claim requests are not signed, so use HTTPS and check the header. To keep the key out of the database, write `value` as `{ "secretRef": "<id>" }`, naming a [secret of the tenant](../operate/secrets.md#use-a-secret-in-a-field) whose source reads one of the [tenant's own variables](../operate/secret-references.md#a-tenants-variables), such as `EUDIPLO_ACME__SHOP_TOKEN`, or [Vault secrets](../operate/secret-references.md#vault); EUDIPLO reads it when the webhook is sent. The API key is sent to the endpoint's `url`, so it never names the tenant's own variables or Vault secrets directly: `${env:EUDIPLO_ACME__SHOP_TOKEN}`, and a whole `${EUDIPLO_ACME__SHOP_TOKEN}` in a file, are refused ([outbound fields](../operate/secret-references.md#outbound-fields)). A secret reference to an operator secret that a `bound` grant gives the tenant is read the same way. A webhook in a session request cannot use a reference.

The API never returns a literal `value`: webhook endpoint and attribute provider responses and session details show `<redacted>` instead. A secret reference and a `secretRef` are shown as written. Send `<redacted>` back in a `PATCH` to keep the stored key. It is rejected with `400` when no key is stored, also when the entry names a `secretRef` (send that back as written), and when the same `PATCH` changes `url`: send the key again then, so that it never goes to a new address without you supplying it.

### Who may change an endpoint

`issuance:manage` and `presentation:manage` both create webhook endpoints. Once an endpoint is in use, changing it, generating its signing secret, resuming it, deleting it and creating it again under the same `id` need the role of every side that uses it. Otherwise the answer is `403` with `errorCode: "REFERENCED_BY_OTHER_SIDE"` and the name of the missing role. `tenant:admin` includes both roles.

| Side | Role | The side uses the endpoint while |
| --- | --- | --- |
| Issuance | `issuance:manage` | a credential configuration names it, an offer has named it while it existed, or an issuance session or an event of one that names it is stored |
| Presentation | `presentation:manage` | a presentation configuration names it, a presentation session that names it is not finished, or an event of a presentation session for it is stored |

Events count until the end of their [retention](../operate/data-retention.md), whatever their delivery status, because they can be [redelivered](#event-api) to the endpoint's current `url`. A side also uses an endpoint that is [recorded for it](#sides-recorded-on-the-endpoint), whether or not anything names it at the moment.

An offer (`POST /api/issuer/offer`) that names an existing endpoint in `webhookEndpointId` marks its ID as used by issuance for good: wallets can redeem the offer, or renew with a refresh token that carries the endpoint ID (`token.refreshTokenClaims: "token"`), long after the session is gone. The mark also stays when the endpoint is deleted, so that nobody else creates it again for these wallets; use another `id` for an endpoint of the presentation side. If separate clients manage issuance and presentations, name in offers only endpoints that belong to issuance: for an endpoint that is not [recorded for the presentation side](#sides-recorded-on-the-endpoint) the role `issuance:offer` is enough to set the mark, nothing removes it, and after that a client with `presentation:manage` alone can no longer change the endpoint. An offer does not mark an ID without an endpoint. If you create the endpoint after the offer, it is marked when a wallet redeems the offer for a refresh token that carries the claims, unless it is recorded for the presentation side alone; a refresh token issued before the endpoint exists does not carry the ID, so its renewals send nothing to that endpoint unless a credential configuration names it. The mark is no part of the endpoint's configuration: responses, exports and imports leave it out.

:::caution Offers created before the upgrade

The upgrade to the release that introduced the mark sets it for every endpoint ID that stored issuance sessions and issuance events name, also of an endpoint that does not exist. It cannot see an endpoint whose offers left neither, so such an endpoint counts as unused, once no stored event or credential configuration names it either, until the next offer does or a wallet renews with a refresh token that carries its ID. If a client of the presentation side created or changed an endpoint under such an ID before the upgrade, the renewal sends its events there, so check the `url` of your endpoints. Create an offer with it, or name it in the `webhookEndpointId` of a credential configuration, to keep it with issuance.

:::

### Sides recorded on the endpoint

An endpoint also records the sides it is kept for in the read-only field `sides`, an array of `issuance` and `presentation` that is empty when no side is recorded. A recorded side counts like a use in the table above, and it stays until the endpoint is deleted:

- An endpoint created through the API by a caller with only one of the two manage roles is recorded for that side. So is an endpoint without a recorded side that such a caller changes (a `PATCH` that changes a field) or gives a new signing secret: whoever points it elsewhere answers for it from then on. A resume records no side. A caller with both roles, a configuration bundle and a tenant folder record no side; a tenant folder that replaces a stored endpoint keeps the sides recorded on it.
- A credential offer that names the endpoint records the issuance side, next to the mark on its ID, and an endpoint created under a marked ID is recorded for issuance. With a [refresh token that carries the claims](../issuance/authorization-servers.md#refresh-tokens-that-carry-the-claims), the token request that issues it and each renewal record the issuance side on an endpoint without a recorded side as well, and set the mark that an offer could not leave: one from before the upgrade, or one created before its endpoint.
- An offer names an endpoint that is recorded for the presentation side alone only when its caller also has `presentation:manage`; otherwise `POST /api/issuer/offer` answers the `403` above, stores no session and sets no mark. A refresh token issued while the offer's endpoint is such an endpoint does not carry its ID. A renewal whose refresh token names such an endpoint succeeds, but its session no longer names the endpoint, so its notification, cancellation and session status events are not sent there, and neither are its wallet unit revocation, credential status and deferred transaction events when the credential configuration names no endpoint ([Where webhooks are referenced](#where-webhooks-are-referenced)). Events that follow the `webhookEndpointId` of a credential configuration are not affected. An endpoint without a recorded side is open to every offer, also when a presentation configuration names it: the sides of a tenant can share one endpoint.

To keep offers and renewals away from an endpoint of the presentation side, create or change it with a client that has `presentation:manage` and not `issuance:manage`. A recorded side does not stop a configuration of the other side from naming the endpoint: a credential configuration can name one recorded for the presentation side, and a presentation configuration one recorded for the issuance side. Changing it then needs both roles.

In the Web Client, the endpoint's page shows the sides under **Recorded for**, with the role that changing the endpoint needs at least. **Edit**, **Delete**, **Resume deliveries** and the signing secret action are locked for a caller without the role of a recorded side, and a caller with only one manage role is told before a new signing secret records its side.

If the endpoint is changed by other requests three times in a row while a request records a side, that request answers `409` and can be sent again; a token request or renewal in the same situation succeeds without the endpoint.

The audit log records a side that an offer, a change, a token request or a renewal adds as `webhook_endpoint_updated` with the changed field `sides`, for the client or user that sent the request; a token request or renewal has no caller and is recorded for the system (`Refresh token`). No request removes a recorded side. Deleting the endpoint, [once no configuration names it](#delete-an-endpoint), and creating it again does, with the role of every side that uses it, and it also removes the signing secret and the pause of the endpoint; the new endpoint is recorded for a creator with only one manage role, and for issuance when an offer has named its ID. `sides` is no part of the endpoint's configuration: a request that carries it answers `400`, and a configuration bundle, a single exported document and the [tenant export](tenant-export.md) leave it out, so the endpoints of a tenant restored from them have no recorded side until one of the rules above records it.

### Delete an endpoint

`DELETE /api/issuer/webhook-endpoints/{id}` answers `409` with `errorCode: "WEBHOOK_ENDPOINT_IN_USE"` while a presentation or credential configuration of the tenant names the endpoint in `webhookEndpointId`, because its webhooks would no longer be sent. The response names the configurations in `message` and lists them in `references`:

```json
{
    "statusCode": 409,
    "timestamp": "2026-12-31T12:00:00.000Z",
    "path": "/api/issuer/webhook-endpoints/membership-results",
    "errorCode": "WEBHOOK_ENDPOINT_IN_USE",
    "message": "Webhook endpoint \"membership-results\" is still used by 1 presentation config (\"membership-check\"). Remove these references before deleting the webhook endpoint.",
    "references": [
        { "kind": "PresentationConfig", "id": "membership-check", "description": "Verify a membership name and ID" }
    ]
}
```

Remove the references, or point them to another endpoint, then delete the endpoint. Credential offers, sessions and stored events that name it do not block the delete; [Delivery](#delivery) says what happens to their events. A caller without the role of every side that uses the endpoint gets the `403` [above](#who-may-change-an-endpoint) instead. In the Web Client, deleting an endpoint from the list or its page shows the message of the `409`.

A [configuration bundle](../operate/configuration-as-code.md#plan-and-import) or a [config folder](../operate/configuration-as-code.md#provision-tenants-from-a-folder) imported in `replace` mode (`CONFIG_IMPORT_MODE=replace` at startup) deletes an endpoint that it created and no longer contains. Its plan is blocked with `WEBHOOK_ENDPOINT_IN_USE` while a configuration that survives the import names the endpoint: a stored configuration the import neither deletes nor rewrites, or a document of the import with its new content. A document that leaves out `webhookEndpointId` [keeps the stored value](config-bundle-format.md#import-modes-and-plan-actions); set it to `null` to remove the reference.

### Where webhooks are referenced

| Place                                   | Field               | Effect                                                                                                    |
| --------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------- |
| Presentation request (`POST /api/verifier/offer`) | `webhook`  | Inline object with `url`, `auth` and optional `includeRawTokensFor` and `events`; replaces the configuration's endpoint for this request |
| Presentation configuration              | `webhookEndpointId` | Default target for presentation results                                                                   |
| Credential offer (`POST /api/issuer/offer`) | `webhookEndpointId` | Target for the notifications of this issuance session and, without one on the credential configuration, for its wallet unit revocation, credential status and deferred transaction webhooks                                                 |
| Credential configuration                | `webhookEndpointId` | Target of the wallet unit revocation, credential status and deferred transaction webhooks; notifications only go to the endpoint named in the offer    |

A presentation request keeps the ID of the endpoint; its `events` decide when an event is stored, its URL and API key are read at each delivery attempt, so changes to the endpoint apply to running sessions, as for notification and cancellation webhooks. A `webhookEndpointId` that does not exist is logged as a warning and no webhook is sent; only the wallet unit revocation, credential status and deferred transaction webhooks then try the next target (the credential status and deferred transaction webhooks without a warning).

## Presentation webhook

EUDIPLO sends a `POST` per presentation after the session reached its final status, unless the webhook's `events` leave out `presentation.result`. The payload always contains `type`, `status`, `outcome` and `session`; `credentials` is only present when the presentation succeeded, `reference` only when the request set one.

**Completed:**

```json
{
    "type": "presentation.result",
    "status": "completed",
    "outcome": {
        "result": "success",
        "source": "verifier",
        "credentials": [
            {
                "id": "membership",
                "verified": true,
                "trust": {
                    "matchedIssuer": "Membership Demo",
                    "issuanceThumbprint": "3f…",
                    "matchMode": "ca"
                }
            }
        ]
    },
    "credentials": [
        {
            "id": "membership",
            "values": [
                {
                    "vct": "urn:example:membership:1",
                    "iss": "https://eudiplo.example.com/issuers/membership-demo",
                    "name": "Max",
                    "member_id": "M-001"
                }
            ]
        }
    ],
    "session": "0b6f3a8e-6d0c-4b8e-9a63-2f1c5d7e9a10",
    "reference": "order-4711"
}
```

**Failed** (here an issuer that is not on the trust list):

```json
{
    "type": "presentation.result",
    "status": "failed",
    "outcome": {
        "result": "failed",
        "source": "verifier",
        "error": "trust_chain_not_trusted",
        "message": "The credential issuer is not in the trusted list.",
        "credentials": [
            {
                "id": "membership",
                "format": "dc+sd-jwt",
                "verified": false,
                "error": "trust_chain_not_trusted",
                "message": "The credential issuer is not in the trusted list."
            }
        ]
    },
    "session": "0b6f3a8e-6d0c-4b8e-9a63-2f1c5d7e9a10"
}
```

| Field              | Description                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`             | Always `presentation.result`                                                                                                                      |
| `status`           | `completed` or `failed`                                                                                                                           |
| `outcome`          | Structured result with machine-readable `error` codes; see [Session outcome](session-outcome.md)                                                  |
| `credentials`      | Only on success. OID4VP: one entry per DCQL credential `id` with the disclosed claims of each presentation in `values` (`cnf` and `status` removed). ISO 18013-7: `id`, `format`, `docType` and `claims`. Only the requested claims if the configuration sets [`dropUnrequestedClaims`](../presentation/dcql.md#drop-claims-that-were-not-requested) |
| `session`          | Session ID, as returned by `POST /api/verifier/offer`                                                                                             |
| `reference`        | Your [reference](../concepts/sessions.md#your-own-reference) of the request; only present when set                                                |
| `transaction_data` | The transaction data of the request, if it had any                                                                                               |

A wallet that declines sends an OAuth error; the webhook then reports `failed` with `outcome.source` set to `wallet`, the wallet's error code (for example `access_denied`) as `outcome.error` and its `error_description`, if any, as `outcome.description`; see [wallet error responses](session-outcome.md#wallet-error-responses). Expired requests send no presentation webhook; a webhook that lists `session.expired` gets a [session status webhook](webhook-events.md#session-status-webhook) instead.

### Raw tokens

For every DCQL credential `id` listed in `includeRawTokensFor` of an inline `webhook`, the matching `credentials` entry also contains `rawToken` with the presented token as received, for example the SD-JWT VC with its key binding JWT. Webhook endpoints referenced by `webhookEndpointId` cannot request raw tokens, and failure payloads never contain them.

### Redirect override

Your webhook may answer with a JSON body containing `redirectUri`. EUDIPLO then sends the wallet to that URI instead of the configured redirect URI, on success with `response_code` and on failure with `error` parameters appended. For ISO 18013-7, failures never redirect. How to handle the redirect is described in [Receive results](../presentation/receive-results.md).

```json
{ "redirectUri": "https://shop.example.com/checkout/done?order=4711" }
```

The URI follows the same rules as the configured one: it is absolute, may contain `{sessionId}` and does not use the scheme `javascript:`, `data:`, `vbscript:`, `file:`, `blob:` or `about:`. With a URI that breaks them the presentation keeps its result, but the wallet gets no redirect at all, also not the configured one; EUDIPLO logs a warning, `The redirect is left out: ...`, and adds it to the [session log](../operate/logging.md#session-logs) if session logs are stored.

Other response fields are ignored. Only an answer to the first attempt can change the redirect, and only while the wallet waits for it: a result that is retried later, or that waits behind earlier events of its endpoint, is delivered without changing the redirect ([Delivery](#delivery)).

## Notification webhook

When the wallet calls the [notification endpoint](../issuance/notifications.md), EUDIPLO records the event on the session, sets the session status if it is the session's first event, and then forwards the event to the webhook endpoint named in the offer. Later events of the same session are forwarded as well but leave the status alone ([Issuance notifications](session-outcome.md#issuance-notifications)):

```json
{
    "type": "credential.notification",
    "notification": {
        "id": "550e8400-e29b-41d4-a716-446655440000",
        "event": "credential_accepted",
        "credentialConfigurationId": "membership"
    },
    "session": "a6318799-dff4-4b60-9d1d-58703611bd23",
    "reference": "order-4711"
}
```

| Field                                    | Description                                                                 |
| ---------------------------------------- | --------------------------------------------------------------------------- |
| `type`                                   | Always `credential.notification`                                            |
| `notification.id`                        | `notification_id` that EUDIPLO returned in the credential response          |
| `notification.event`                     | Sent by the wallet: `credential_accepted`, `credential_failure` or `credential_deleted` |
| `notification.eventDescription`          | The wallet's `event_description`; only present when the wallet sent one     |
| `notification.credentialConfigurationId` | Credential configuration of the notified credential                         |
| `session`                                | Issuance session ID, as returned by `POST /api/issuer/offer`                |
| `reference`                              | Your [reference](../concepts/sessions.md#your-own-reference) of the offer; only present when set |

The response body is ignored.

## Cancellation webhook

When an operator [cancels a pending session](../concepts/sessions.md#cancelling-an-offer), EUDIPLO informs the session's webhook: the webhook passed with the presentation request, otherwise the webhook endpoint of the offer or presentation configuration.

```json
{
    "type": "session.cancelled",
    "status": "cancelled",
    "session": "a6318799-dff4-4b60-9d1d-58703611bd23",
    "reference": "order-4711",
    "reason": "sent to wrong recipient"
}
```

| Field       | Description                                                  |
| ----------- | ------------------------------------------------------------ |
| `type`      | Always `session.cancelled`                                   |
| `status`    | Always `cancelled`                                           |
| `session`   | ID of the cancelled session                                  |
| `reference` | Your [reference](../concepts/sessions.md#your-own-reference), when one was set |
| `reason`    | The reason passed when cancelling, when one was given        |

The response body is ignored.

## Wallet unit revocation webhook

When the [wallet unit check](../trust/attestation.md#revoke-credentials-with-their-wallet-unit) revokes credentials because the wallet provider revoked their wallet unit attestation, EUDIPLO sends a webhook per issuance session and credential configuration with the credentials one run revoked; a run that works through many credentials, or a later run, can send further webhooks for the same session. It goes to the webhook endpoint of the credential configuration, otherwise to the webhook endpoint of the offer, as long as the session has not been deleted. An endpoint that no longer exists is logged as a warning and the next one is tried. Without any target, nothing is sent.

```json
{
    "type": "credentials.revoked",
    "status": "revoked",
    "reason": "wallet_unit_revoked",
    "session": "a6318799-dff4-4b60-9d1d-58703611bd23",
    "reference": "order-4711",
    "credentialConfigurationId": "pid",
    "statusEntries": [
        {
            "uri": "https://issuer.example/issuers/tenant-1/status-management/status-list/1b4c…",
            "idx": 42
        }
    ]
}
```

| Field                       | Description                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------- |
| `type`                      | Always `credentials.revoked`                                                                      |
| `status`                    | Always `revoked`                                                                                  |
| `reason`                    | Always `wallet_unit_revoked`                                                                      |
| `session`                   | Issuance session of the credentials                                                               |
| `reference`                 | Your [reference](../concepts/sessions.md#your-own-reference), when one was set and the session still exists |
| `credentialConfigurationId` | Credential configuration of the revoked credentials                                               |
| `statusEntries`             | The `status.status_list` entries of the revoked credentials, as in the credentials                |

The response body is ignored.

## Delivery

Every webhook of this page goes through an outbox: EUDIPLO stores the event, with its body, before it sends it, and sends it until your receiver answers with `2xx`. Claim requests to an [attribute provider](attribute-provider-api.md) are not events and are sent once.

- **Stored first.** The event is stored right after the change it reports was stored (the session status, the notification, the cancellation, the revocation, the credential status change, the deferred transaction): presentation results, notifications and deferred transaction events before the request that caused them is answered, the other events right after. Once stored, it survives a restart and is delivered by any instance. The change and the event are not written in one transaction, so a process that stops in the moment between the two loses the event. Events are stored only for webhooks that receive them by their [`events`](webhook-events.md#choose-the-events).
- **Event envelope.** Every body starts with `event_id`, `sequence` and `occurredAt`, followed by the fields of its webhook, `type` first ([Event envelope](#event-envelope)).
- **At least once.** A delivery counts when your receiver answers with `2xx`. Anything else (connection error, timeout, other status, a [redirect](#redirect-and-limits) to a blocked URL) is retried with the same `event_id`, so a receiver that processed an event but did not answer in time gets it again. Ignore an `event_id` you already processed. For a presentation requested with `POST /api/verifier/offer` or by an OpenID Connect sign-in, the [event register](../concepts/event-register.md#presentations) records that its result was delivered, a redelivery too, or that EUDIPLO gave up, without the claims and the URL.
- **Retries.** Retries back off exponentially: 10 seconds after the first failure, doubling up to one hour between attempts, with ±20% jitter, for `WEBHOOK_RETRY_WINDOW` (default 72 hours). Each instance looks for due events every `WEBHOOK_DELIVERY_INTERVAL` seconds (default 5); a new event is sent right away. Per tenant, an instance sends at most 8 webhooks at once and a run of the job takes at most 8 targets, tenants taking turns, so further events wait for the next run.
- **In order.** The events of one webhook endpoint are sent one after the other in `sequence` order: while an event is retried, the later ones of that endpoint wait. While later events wait behind it, an event whose attempt failed is retried at most one minute (±20%) after its last attempt, even when its backoff is longer, so the waiting events go out soon after the receiver is back. The webhook of a presentation request belongs to one session, so its events are ordered per session.
- **Deleted endpoints.** The waiting events of a deleted webhook endpoint fail at their next attempt (`the webhook endpoint no longer exists`) and are not retried; events held for a paused endpoint that was deleted fail when a new endpoint with the same ID sends its first event, and are deleted with their retention otherwise. Its signing secret and pause are deleted with it, so a new endpoint with the same ID starts unsigned.
- **Current URL.** Each attempt goes to the URL the endpoint has then, so correcting a wrong URL delivers the waiting events there; a redelivery sends an old event to the current URL too.
- **Paused endpoints.** When an event of a webhook endpoint is still not delivered at the end of the retry window, it is marked `failed` and the endpoint is paused: new events are stored and wait. [Resume](#pause-and-resume) the endpoint once your receiver works again; its waiting events and the failed ones you may redeliver are then sent in order. A request's webhook is not paused; its events are marked `failed`.
- **The presentation answer.** The wallet's request waits for the presentation webhook when no earlier event of the same webhook is waiting, because its answer can [change the redirect](#redirect-override). Answer quickly and do slow work afterwards. When the first attempt fails, or earlier events of the endpoint are still waiting, the wallet goes to the configured redirect URI and the result is delivered later. The session's result never depends on the webhook.
- **The other webhooks** are sent after the request that caused them was answered. Their delivery changes neither the session nor the wallet's answer; the recorded notifications stay in `notifications` of the session.
- **Retention.** Events are kept for `WEBHOOK_EVENT_RETENTION` (default 7 days), delivered or not and independent of the session retention, so you can read them with the [event API](#event-api) after an outage. Events of a session under [legal hold](../operate/data-retention.md#legal-hold) are kept until the hold is lifted. Otherwise, an event of a paused endpoint is deleted after that time without being delivered. Events hold the body of the webhook, including the presented credentials of a presentation result, encrypted at rest with the [encryption key](../operate/encryption-keys.md); deleting or anonymizing a session does not delete its events.

### Event envelope

```json
{
    "event_id": "5f0d3c1e-7a0b-4a8e-9b51-2c6f1f3e8d42",
    "sequence": 1287,
    "occurredAt": "2026-12-01T10:15:30.123Z",
    "type": "session.cancelled",
    "status": "cancelled",
    "session": "a6318799-dff4-4b60-9d1d-58703611bd23",
    "reference": "order-4711"
}
```

| Field        | Description |
| ------------ | ----------- |
| `event_id`   | Unique ID of the event; the same in every attempt and in the `webhook-id` header. Use it to drop duplicates. |
| `sequence`   | Position among all webhook events of the tenant: it grows by one per event, without gaps. A tenant with several webhooks spreads its sequence over them, so the numbers one endpoint receives can skip; the [event API](#event-api) lists them all. |
| `occurredAt` | When the event was stored (ISO 8601, UTC). |

The fields after them are the payload of the webhook, as described above. The examples above leave the envelope out.

### Signatures

A webhook endpoint with a signing secret signs every delivery as in [Standard Webhooks](https://www.standardwebhooks.com), with three headers:

| Header              | Value |
| ------------------- | ----- |
| `webhook-id`        | The `event_id` |
| `webhook-timestamp` | When this attempt was sent, in seconds since the epoch |
| `webhook-signature` | `v1,` and the base64 HMAC-SHA256 of `<webhook-id>.<webhook-timestamp>.<body>`, keyed with the base64-decoded part of the secret after `whsec_` |

`webhook-id` and `webhook-timestamp` are sent without a secret too. A receiver checks a delivery like this:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret: string, headers: Record<string, string>, rawBody: string): boolean {
    const id = headers["webhook-id"];
    const timestamp = Number(headers["webhook-timestamp"]);
    // Refuse old deliveries, so that a captured one cannot be replayed.
    if (Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
    const key = Buffer.from(secret.slice("whsec_".length), "base64");
    const expected = Buffer.from(
        "v1," + createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest("base64"),
    );
    return headers["webhook-signature"].split(" ").some((candidate) => {
        const given = Buffer.from(candidate);
        return given.length === expected.length && timingSafeEqual(given, expected);
    });
}
```

Check the signature over the raw body as received, before parsing it. Standard Webhooks libraries accept the secret as it is.

Generate the secret with `POST /api/issuer/webhook-endpoints/{id}/signing-secret` (`issuance:manage` or `presentation:manage`, see [Who may change an endpoint](#who-may-change-an-endpoint)). The answer holds it once as `signingSecret`; EUDIPLO stores it encrypted and never shows it again. Calling it again replaces the secret at once, so update your receiver right after. The secret is no part of the endpoint's configuration: exports and imports leave it out, and an endpoint without one, such as every endpoint created before this feature, sends unsigned deliveries. `GET /api/issuer/webhook-endpoints/{id}/delivery` shows whether deliveries are signed. The webhook of a presentation request has no secret and is never signed.

In the Web Client, the **Authentication** card of the endpoint (**Integrations → Webhook Endpoints**) says whether deliveries are signed. **Generate signing secret** (or **Rotate signing secret**) asks for confirmation and then shows the new secret once, with a copy button.

### Pause and resume

`GET /api/issuer/webhook-endpoints/{id}/delivery` (`issuance:read` or `presentation:read`) answers whether the endpoint is paused (`pausedAt`, `pauseReason`) and how many of its stored events are `pending`, `delivered` and `failed`. `POST /api/issuer/webhook-endpoints/{id}/resume` (`issuance:manage` or `presentation:manage`, see [Who may change an endpoint](#who-may-change-an-endpoint)) ends the pause and makes the endpoint's failed and waiting events pending again with a new retry window, resetting their attempts, last attempt and last error; they are sent in sequence order. It also requeues failed events of an endpoint that is not paused. A failed event is sent again only if the caller may [redeliver](#event-api) it; a client limited to some configurations (`allowedIssuanceConfigs`, `allowedPresentationConfigs`) leaves the others `failed`. The new retry window still ends at the event's retention, counted from when it was stored: an event older than `WEBHOOK_EVENT_RETENTION` is already deleted, unless its session is under legal hold ([Retention](#delivery)). The audit log records both the new signing secret and the resume.

In the Web Client, the list of webhook endpoints marks a paused endpoint with **Paused**. Its page shows since when and why in a banner, with the event counts and **Resume deliveries**. While the endpoint is not paused, the **Delivery** card shows the counts and offers **Retry failed events** when failed events are stored.

### Event API

`GET /api/webhook-events?after=<sequence>&limit=<n>` returns the tenant's webhook events with a `sequence` greater than `after`, in sequence order, at most `limit` (default 100, up to 500) per page:

```json
{
    "events": [
        {
            "event_id": "5f0d3c1e-7a0b-4a8e-9b51-2c6f1f3e8d42",
            "sequence": 1287,
            "type": "session.cancelled",
            "occurredAt": "2026-12-01T10:15:30.123Z",
            "session": "a6318799-dff4-4b60-9d1d-58703611bd23",
            "reference": "order-4711",
            "body": { "event_id": "5f0d3c1e-…", "sequence": 1287, "…": "the body the webhook receives" },
            "delivery": {
                "status": "delivered",
                "attempts": 3,
                "nextAttemptAt": null,
                "lastAttemptAt": "2026-12-01T10:16:10.512Z",
                "lastError": "the webhook answered with HTTP 503",
                "deliveredAt": "2026-12-01T10:16:10.512Z",
                "webhookEndpointId": "membership-results"
            }
        }
    ],
    "next": 1287,
    "hasMore": false
}
```

`body` is what the webhook receives and what its signature covers, except that the raw tokens of `includeRawTokensFor` are left out: only the receiver that asked for them gets them. Store the last `sequence` you processed and pass it as `after`; pass `next` to read the following page. `next` can be ahead of the last listed event when events you may not read were skipped. The API reads events as the session API reads sessions: `issuance:offer`, `presentation:request` or `sessions:read`, limited to the session types and configurations the client may read; a client that reads a session type only through `sessions:read` does not get its `session.fetched` events. Add `webhookEndpointId=<id>` for the events of one webhook endpoint and `status=pending|delivered|failed` for one delivery status, for example `?webhookEndpointId=membership-results&status=failed`; `next` then moves over the matching events only. `GET /api/webhook-events/{event_id}` returns one event.

`POST /api/webhook-events/{event_id}/redeliver` sends a stored event again, with the same `event_id` and `sequence`, ahead of the later waiting events of its webhook, and resets its attempts, last attempt and last error. On the first pending event of a webhook it is a retry now. It needs the roles that cancel sessions of the event's type and is recorded in the audit log. As for resume, the event is still deleted at the end of its retention, unless its session is under legal hold. An event of a paused endpoint waits until the endpoint is resumed.

In the Web Client, **View events** on the endpoint's page lists the events stored for that endpoint, oldest first, with their session, delivery state, attempts and last error, and a **Redeliver** button per event. A pending event also says why it has not gone out yet: when its next attempt is, that it waits for an earlier event, that it goes out on the next run of the delivery job (adding "unless an earlier event you cannot see is pending" when the endpoint has more pending events than the page lists), or that the endpoint is paused. It reads them with `webhookEndpointId`, and with `status` when a delivery state is chosen; **Load more** reads the next page. As with the API, it lists only events of sessions the caller may read, so the counts on the endpoint's page can be higher.

### Redirect and limits

- **Limits.** A delivery, redirects included, ends after 60 seconds, and EUDIPLO reads at most 5 MiB of the answer. A later or larger answer counts as a failed attempt.
- **Redirects.** EUDIPLO follows up to 5 redirects. Each target must pass the outbound URL policy below; `307` and `308` repeat the `POST`, other redirects continue with a `GET` without body. The API key header and the `webhook-*` headers are only sent to the origin of the webhook URL, not to a redirect target on another origin.
- **Outbound URL policy.** Webhook URLs must use HTTPS and resolve to public addresses unless `OUTBOUND_URL_ALLOW_HTTP`, `OUTBOUND_URL_ALLOW_PRIVATE_NETWORK` or [`OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS`](../operate/outbound-requests.md#services-in-your-network) allow otherwise. With `OUTBOUND_URL_ALLOWED_HOSTS` set, the host must also be on that list; see [environment variables](environment-variables.md#webhook). A blocked URL counts as a failed attempt.
