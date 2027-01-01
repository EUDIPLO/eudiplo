---
title: Receive Results
---

After you [create a presentation request](requests.md), the result arrives in the session whose ID the request returned. Your backend can be called by a webhook, follow a stream of status events, or poll the session; same-device flows also return the user's browser to you. States, failure codes and the `outcome` structure are listed in the [session outcome reference](../reference/session-outcome.md).

| Method                                          | Use when                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| [Webhook](#webhook)                             | Your backend should be told about every completed or failed presentation. |
| [Server-Sent Events](#server-sent-events)       | A page or service waits for one session, for example next to a QR code.  |
| [Polling](#polling)                             | You cannot receive webhooks or keep a stream open.                       |
| [Same-device redirect](#same-device-redirect)   | The wallet runs on the same device and should return the user to your page. |

## Webhook

EUDIPLO calls a webhook when a presentation reaches `completed` or `failed`. It uses the inline `webhook` of the request if present, otherwise the webhook endpoint referenced by the configuration's `webhookEndpointId` ([Configure Verification](configure-verification.md#send-results-to-your-backend)). Expiry only triggers a webhook that lists `session.expired` in its [`events`](../reference/webhook-events.md#choose-the-events), which can also ask to be told when the wallet fetched the request (`session.fetched`).

The body always contains `type` (`presentation.result`), `status`, `outcome` and `session`, plus `transaction_data` if the request used it. Only a completed presentation also carries `credentials`, the disclosed claims per DCQL credential query ID:

```json
{
    "type": "presentation.result",
    "status": "completed",
    "outcome": { "result": "success", "source": "verifier", "credentials": [{ "id": "membership", "verified": true, "trust": { "matchedIssuer": "Membership Demo", "matchMode": "ca" } }] },
    "credentials": [{ "id": "membership", "values": [{ "name": "Max", "member_id": "M-001" }] }],
    "session": "3f0c1d9e-4c1b-4f63-9a59-2f4f0b6a2c11"
}
```

A failed presentation, for example because the user declined, sends `"status": "failed"` with the reason in `outcome` and no credentials. The complete payload is described in [Webhooks](../reference/webhooks.md).

- **Raw tokens:** list credential query IDs in `includeRawTokensFor` of an inline request `webhook` to also receive the presented token (for example the SD-JWT) as `rawToken`. Webhook endpoints have no such option.
- **Redirect override:** answer with `{ "redirectUri": "https://shop.example.com/done" }` to send the user there instead of the configured `redirectUri`. This works for completed and, for OpenID4VP, failed presentations.
- **Delivery:** EUDIPLO stores the result and retries it until your receiver answers with `2xx`, with the same `event_id` ([Delivery](../reference/webhooks.md#delivery)). A failed delivery does not change the session. After an outage, read missed results from the [event API](../reference/webhooks.md#event-api) or by [polling](#polling). Webhook URLs must pass the [outbound URL policy](../reference/webhooks.md).

## Server-Sent Events

Subscribe from your backend to `GET /api/session/{id}/events` with the access token in the `Authorization` header. The stream is authorized like `GET /api/session/{id}`, so presentation sessions need `presentation:request` (or `sessions:read`, which reads sessions without creating requests). Tokens in the URL are not accepted, which keeps management tokens out of access logs. The browser's `EventSource` cannot send headers: read the stream in your backend and pass the status on to your page, and never hand the management token to the browser.

```bash
curl -N "$EUDIPLO/api/session/$SESSION/events" -H "Authorization: Bearer $TOKEN"
```

With [`@eudiplo/sdk-core`](../reference/api.md#eudiplosdk-core), `subscribeToSession()` reads the stream with `fetch` and the client's token:

```javascript
const subscription = await client.subscribeToSession(sessionId, {
    onStatusChange: ({ status }) => {
        if (["completed", "failed", "expired", "cancelled"].includes(status)) {
            // Read the result with GET /api/session/{id} and tell your page.
        }
    },
});
```

- The first event carries the current status, so a late subscriber does not miss a result.
- Each event has the form `{ "id": "<session id>", "status": "fetched", "updatedAt": "<ISO timestamp>" }`; every status is sent once.
- The stream ends after `completed`, `failed`, `expired` or `cancelled`. Changes processed by another replica arrive within a few seconds.
- The stream also ends, without a final status, when the session is deleted, when the access token expires, and within 30 seconds after the token is no longer accepted or no longer covers the session, for example because the client was deleted ([when that happens](../operate/tenants-and-access.md#revoke-access)). To keep following the session, request a new token and read the session with `GET /api/session/{id}`. If that answers `404`, stop; otherwise open the stream again: it starts with the current status.
- One API client, or one signed-in user, can keep 250 streams open at a time and a tenant 500, counted per backend instance. A further subscription is answered with `429` until a stream ends. Close streams you no longer need, and follow more sessions at once with [webhooks](#webhook) or [polling](#polling).
- A missing or invalid token returns `401`, a token without a session role `403`, an unknown session, one of the other type than the client's roles cover or one of a configuration outside the [client's limits](../operate/tenants-and-access.md#api-clients-with-least-privilege) `404`. When looking up the session takes longer, the stream may already have started with `200`; instead of the `404`, it then sends an event of type `error` and ends.

## Polling

Read the session with `GET /api/session/{id}`. The caller needs the `presentation:request` role, or `sessions:read` to read results without creating requests; a client with only issuance roles gets `404` for presentation sessions, as does a client [limited to other presentation configurations](../operate/tenants-and-access.md#api-clients-with-least-privilege). With `sessions:read` but without `presentation:request`, the session answers `404` until the wallet answered and then comes without `responseCode`, so polling and the [same-device check](#same-device-redirect) need `presentation:request`. Poll every one or two seconds until `status` is `completed`, `failed`, `expired` or `cancelled`:

```json
{
    "id": "3f0c1d9e-4c1b-4f63-9a59-2f4f0b6a2c11",
    "status": "completed",
    "requestId": "membership-check",
    "expiresAt": "2026-10-03T10:05:00.000Z",
    "consumedAt": "2026-10-03T10:01:12.000Z",
    "responseCode": "6b1f0d0e-1c4e-4a54-8f7e-0b8f1c2d3e4f",
    "credentials": [{ "id": "membership", "values": [{ "name": "Max", "member_id": "M-001" }] }],
    "outcome": { "result": "success", "source": "verifier", "credentials": [{ "id": "membership", "verified": true, "trust": { "matchedIssuer": "Membership Demo", "matchMode": "ca" } }] }
}
```

The response contains further session fields; the result fields are explained in the [session outcome reference](../reference/session-outcome.md). A request that runs out its lifetime is rejected immediately, but its status changes to `expired` only when the session maintenance job runs (`SESSION_TIDY_UP_INTERVAL`, default one hour). Stop waiting once `expiresAt` has passed.

## Same-device redirect

When the request has a `redirectUri`, the wallet sends the user's browser back to it after the presentation. EUDIPLO replaces `{sessionId}` and appends a one-time `response_code`:

```text
https://shop.example.com/verified?session=3f0c1d9e-4c1b-4f63-9a59-2f4f0b6a2c11&response_code=6b1f0d0e-1c4e-4a54-8f7e-0b8f1c2d3e4f
```

The `redirectUri` is an absolute URI: a web address, or an app scheme such as `com.example.shop://done` when an app started the request. The schemes `javascript:`, `data:`, `vbscript:`, `file:`, `blob:` and `about:` are refused. `{sessionId}` is also replaced in its encoded form, `%7BsessionId%7D`. EUDIPLO does not decode the URI: encoded characters stay encoded, and a `%` that encodes nothing becomes `%25`. A `#` fragment stays at the end, after the added parameters. The rest is written as a browser writes it, for example `https://shop.example.com` as `https://shop.example.com/` and the host in lower case, so compare the parts of the address, not its text. In an OpenID4VP request, an empty string means no redirect, also when the configuration has one; an [ISO 18013-7 request](requests.md#iso-18013-7-annex-c) always uses the configured one. A `redirectUri` that breaks these rules and is already stored, or that a webhook answers, does not change the result of the presentation: the wallet gets no redirect, EUDIPLO logs the warning `The redirect is left out: ...`, and the Web Client marks the configuration.

Before you accept the result for this browser:

1. Read the session with `GET /api/session/{id}` from your backend.
2. Check that `status` is `completed` and that `responseCode` equals the `response_code` from the URL.
3. Only then attach the verified claims to the browser's session.

The check proves that this browser received the redirect, so an attacker cannot make a victim complete a session the attacker started ([OID4VP §13.3](../concepts/sessions.md#session-binding-oid4vp-133)). EUDIPLO has no lookup by response code; always start from the session ID you stored when you created the request.

If the presentation fails, the redirect carries `error` and `error_description` instead of a `response_code`. A declined request uses the wallet's error code, such as `access_denied`; a failed verification uses `invalid_request`. ISO 18013-7 requests redirect only after success.

Requests are single-use, and sessions are deleted or anonymized after the tenant's retention time; see [Sessions](../concepts/sessions.md).
