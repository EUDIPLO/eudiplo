---
title: Webhooks
description: Webhook payloads, configuration, authentication and delivery semantics.
---

# Webhooks

EUDIPLO sends a webhook when a presentation ends, when a wallet reports what it did with an issued credential, when an operator cancels a session and when credentials are revoked with their wallet unit. On request, it also reports when a wallet fetched a session, when a session expired and when the status of issued credentials changed. This page is the reference for these payloads, for where webhooks are configured, and for how they are delivered. Claim requests during issuance use a different contract, described in the [attribute provider API](attribute-provider-api.md).

## Overview

| Webhook                                     | Sent when                                                                                         | Configured by                                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [Presentation result](#presentation-webhook) | An OID4VP, Digital Credentials API or ISO 18013-7 presentation ends as `completed` or `failed`   | Inline `webhook` of `POST /api/verifier/offer`, otherwise `webhookEndpointId` of the presentation configuration |
| [Issuance notification](#notification-webhook) | The wallet calls the OID4VCI notification endpoint                                              | `webhookEndpointId` of `POST /api/issuer/offer`                                                         |
| [Cancellation](#cancellation-webhook)       | An operator cancelled a pending session                                                           | The session's webhook: inline `webhook` of the presentation request, otherwise the endpoint of the offer or presentation configuration |
| [Wallet unit revocation](#wallet-unit-revocation-webhook) | EUDIPLO revoked credentials because their wallet unit attestation was revoked | `webhookEndpointId` of the credential configuration, otherwise of the offer while the session exists |
| [Session status](webhook-events.md#session-status-webhook)   | A wallet fetched the session, or the session expired; only when the webhook [lists the event](webhook-events.md#choose-the-events) | The session's webhook, as for cancellation |
| [Credential status](webhook-events.md#credential-status-webhook) | The status of issued credentials changed, through the API, a bulk revocation or automatically; only when the webhook lists `credentials.status_changed` | `webhookEndpointId` of the credential configuration, otherwise the session's webhook while the session exists |

Each webhook goes to the one URL configured for that flow. Every payload names its event in `type`, and a webhook can [choose the events](webhook-events.md#choose-the-events) it receives.

An example receiver for the [notification webhook](#notification-webhook), plus an endpoint that logs any webhook it receives, is in [EUDIPLO/examples](https://github.com/EUDIPLO/examples/tree/main/webhook).

## Configure a webhook

### Webhook endpoints

A webhook endpoint is a reusable, tenant-scoped target, managed under `/api/issuer/webhook-endpoints` by clients with the `issuance:manage` or `presentation:manage` role. Configurations and offers reference it by `id`.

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
| `auth`        | yes      | `{ "type": "none" }` or the `apiKey` object above |
| `events`      | no       | The [events](webhook-events.md#choose-the-events) sent to this endpoint; without it, the default events. `null` in a `PATCH` goes back to the default |

With `apiKey`, EUDIPLO sends `value` in the header named `headerName`. Webhook requests are not signed, so use HTTPS and check the header. In a tenant folder, write `value` as a secret reference such as `${env:ACME__SHOP_TOKEN}` or `${vault:kv/eudiplo/acme/shop#token}`, which the operator's secret policy grants to the tenant and EUDIPLO reads when the webhook is sent ([Secret references](../operate/secret-references.md)); a `${VAR}` placeholder resolves only if `templates.tenant` of the policy lists the variable, which opens it to every tenant ([variables a file can use](config-bundle-format.md#variables-a-file-can-use)). A webhook in a session request cannot use a reference.

The API never returns a literal `value`: webhook endpoint and attribute provider responses and session details show `<redacted>` instead. A secret reference is shown as written. Send `<redacted>` back in a `PATCH` to keep the stored key. It is rejected with `400` when no key is stored, and when the same `PATCH` changes `url`: send the key again then, so that it never goes to a new address without you supplying it.

### Where webhooks are referenced

| Place                                   | Field               | Effect                                                                                                    |
| --------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------- |
| Presentation request (`POST /api/verifier/offer`) | `webhook`  | Inline object with `url`, `auth` and optional `includeRawTokensFor` and `events`; replaces the configuration's endpoint for this request |
| Presentation configuration              | `webhookEndpointId` | Default target for presentation results                                                                   |
| Credential offer (`POST /api/issuer/offer`) | `webhookEndpointId` | Target for the notifications of this issuance session and, without one on the credential configuration, for its wallet unit revocation and credential status webhooks                                                 |
| Credential configuration                | `webhookEndpointId` | Target of the wallet unit revocation and credential status webhooks; notifications only go to the endpoint named in the offer    |

A presentation request keeps the ID of the endpoint; its URL, API key and events are read when a webhook is sent, so changes to the endpoint apply to running sessions, as for notification and cancellation webhooks. A `webhookEndpointId` that does not exist is logged as a warning and no webhook is sent; only the wallet unit revocation and credential status webhooks then try the next target (the credential status webhook without a warning).

## Presentation webhook

EUDIPLO sends one `POST` per presentation after the session reached its final status, unless the webhook's `events` leave out `presentation.result`. The payload always contains `type`, `status`, `outcome` and `session`; `credentials` is only present when the presentation succeeded, `reference` only when the request set one.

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
| `credentials`      | Only on success. OID4VP: one entry per DCQL credential `id` with the disclosed claims of each presentation in `values` (`cnf` and `status` removed). ISO 18013-7: `id`, `format`, `docType` and `claims` |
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

Other response fields are ignored.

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

- **One attempt.** Each webhook starts with a single `POST` with a JSON body. EUDIPLO does not retry.
- **Synchronous, except status webhooks.** The wallet's request waits for your webhook, because a presentation webhook can change the redirect. Answer quickly and do slow work afterwards. [Session status webhooks](webhook-events.md#session-status-webhook) are sent after the wallet's request was answered.
- **Limits.** A delivery, redirects included, ends after 60 seconds, and EUDIPLO reads at most 5 MiB of the answer. A later or larger answer counts as a failed delivery.
- **Redirects.** EUDIPLO follows up to 5 redirects. Each target must pass the outbound URL policy below; `307` and `308` repeat the `POST`, other redirects continue with a `GET` without body. The API key header is only sent to the origin of the webhook URL, not to a redirect target on another origin.
- **Presentation failures are best effort.** The session status is final before the webhook is sent. A failed delivery (connection error, non-2xx status, blocked URL) is logged and changes neither the session nor the wallet's result. Use [polling or the event stream](../presentation/receive-results.md) as a fallback.
- **Cancellation webhooks are best effort.** The session is cancelled before the webhook is sent; a failed delivery is only logged.
- **Session status webhooks are best effort.** The status is stored before the webhook is sent; a failed delivery is only logged, and a status change is not reported when EUDIPLO stops before it was sent. Per tenant and instance, at most 8 of them are sent at a time and at most 500 more wait; further ones are dropped and logged. So the session cleanup does not send one request per expired session at once, and a slow receiver of one tenant does not hold up the webhooks of others. They can arrive after a later webhook of the same session, for example `session.fetched` after `presentation.result`: order them by `updatedAt` and treat a final status as final.
- **Credential status webhooks are best effort.** The status change is stored and in the audit log before the webhook is sent; a failed delivery is only logged. Per tenant and instance at most 8 are sent at a time and 500 more wait; further ones are dropped and logged. A bulk revocation waits for each delivery before it continues, an API call does not ([details](webhook-events.md#credential-status-webhook)).
- **Wallet unit revocation webhooks are best effort.** The credentials are revoked before the webhook is sent; a failed delivery is only logged and not repeated.
- **Notification failures are best effort.** EUDIPLO records the event and, for the session's first event, the session status before it sends the webhook. A failed delivery is logged and changes neither the session nor the answer to the wallet. The recorded events stay in `notifications` of the session.
- **Outbound URL policy.** Webhook URLs must use HTTPS and resolve to public addresses unless `OUTBOUND_URL_ALLOW_HTTP` or `OUTBOUND_URL_ALLOW_PRIVATE_NETWORK` allow otherwise. With `OUTBOUND_URL_ALLOWED_HOSTS` set, the host must also be on that list; see [environment variables](environment-variables.md#webhook). A blocked URL counts as a failed delivery.
