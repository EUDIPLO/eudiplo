---
title: Receive wallet notifications
sidebar_label: Notifications
---

Find out whether the wallet stored, rejected or deleted a credential. Wallets report this to the OID4VCI notification endpoint; EUDIPLO records the event on the issuance session, updates the session status and forwards the event to a webhook endpoint of your choice.

**Prerequisites:** a [webhook endpoint](../reference/webhooks.md) created under `/api/issuer/webhook-endpoints` (web client: **Integrations → Webhook Endpoints**).

## 1. Keep the endpoint enabled

The notification endpoint is enabled by default. EUDIPLO publishes it as `notification_endpoint` in the credential issuer metadata:

```text
POST /issuers/{tenant}/vci/notification
```

Set `notificationEndpointEnabled: false` in the [issuance configuration](issuance-configuration.md) to remove it from the metadata; requests then answer `404`.

## 2. Reference the webhook endpoint in the offer

Set `webhookEndpointId` when you [create the offer](credential-offers.md):

```json
{
    "response_type": "uri",
    "flow": "pre_authorized_code",
    "credentialConfigurationIds": ["membership"],
    "webhookEndpointId": "issuance-events"
}
```

Create the endpoint before the offer. The offer records the issuance side on the endpoint, so changing it needs `issuance:manage` from then on. An offer that names an endpoint recorded for the presentation side alone, such as one a client with only `presentation:manage` created or changed, answers `403` unless its caller has `presentation:manage` as well; see [sides recorded on the endpoint](../reference/webhooks.md#sides-recorded-on-the-endpoint).

Only the offer's `webhookEndpointId` is used. The field of the same name on a credential configuration is stored but ignored for notifications. Without a webhook endpoint, EUDIPLO still records the events on the session.

## 3. Handle the events

Each credential response contains a `notification_id`. The wallet sends it back with one event:

```json
{ "notification_id": "550e8400-e29b-41d4-a716-446655440000", "event": "credential_accepted" }
```

| `event` | Meaning | Session status after the first event |
| --- | --- | --- |
| `credential_accepted` | The wallet stored the credential. | `completed` |
| `credential_failure` | The wallet could not process it. | `failed` |
| `credential_deleted` | A user action stopped the issuance, for example the user rejected the credential. | `failed` |

For `credential_failure` and `credential_deleted`, the event becomes the session's `failureCode`, and `outcome.description` keeps the wallet's `event_description`; see [Session Outcome](../reference/session-outcome.md#issuance-notifications). The Web Client shows both on the session page.

The first event of a session decides its status and result. Later events, for another credential of the same offer or a repeated notification, are stored on their notification and posted to the webhook, but do not change the finished session.

EUDIPLO records the event and, for the first event, the session status, then posts the event to the webhook endpoint. The payload and the authentication options are described in [Webhooks](../reference/webhooks.md). The event is stored and retried until your receiver answers with `2xx` ([Delivery](../reference/webhooks.md#delivery)); its delivery changes neither the session status nor the answer to the wallet. Use the `event_id` or the notification ID to detect duplicates.

You can also read the recorded events from `notifications` of `GET /api/session/{id}`, for example to catch up after a failed delivery.

## Endpoint behavior

- The request must carry the access token of the issuance, with DPoP when the issuance configuration sets `dPopRequired`. The endpoint works with tokens of every authorization server type: built-in, external, chained and OID4VP.
- The body must contain `notification_id` and `event`. The wallet may add `event_description`, a text of printable ASCII characters without `"` and `\` (OID4VCI `%x20-21 / %x23-5B / %x5D-7E`); EUDIPLO stores it with the event as `eventDescription` and forwards it in the webhook. Other parameters are ignored. A body that breaks these rules answers `400`. A body that is not a JSON object or array answers `400` with `{"error": "invalid_notification_request"}` and the parser's message in `error_description` (OID4VCI 1.0 Section 11.3).
- A successful request answers `201` with an empty body.
- Since 9.0, a `notification_id` that was not issued for the token's session answers `400` with `{"error": "invalid_notification_id"}`. A missing or invalid access token answers `401` with `invalid_token`, a refused DPoP proof with `invalid_dpop_proof`. With a valid token, a request without `notification_id`, with an unknown `event` or with characters in `event_description` that OpenID4VCI does not allow answers `400` with `{"error": "invalid_notification_request"}`.

Attribute providers are not notification targets; they supply claims during issuance. See [Attribute providers](attribute-provider.md).
