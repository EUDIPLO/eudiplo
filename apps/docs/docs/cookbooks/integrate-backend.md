---
title: "Cookbook: Integrate EUDIPLO into Your Backend"
sidebar_label: Integrate into your backend
---

Your backend takes over from the Web Client: it gets a token, creates presentation requests and credential offers, and receives the results by webhook. You make every call once with `curl`, then with `@eudiplo/sdk-core`.

## What you will build

A least-privilege API client `membership-backend`, a small webhook receiver, and the calls that verify and issue the membership credential from the first recipe. You also handle the same-device redirect and failed sessions, and, as a variant, verify from a web page through the browser's Digital Credentials API.

```mermaid
sequenceDiagram
    participant B as Your backend
    participant E as EUDIPLO
    participant W as Wallet
    B->>E: POST /api/oauth2/token
    B->>E: POST /api/verifier/offer
    E-->>B: uri, crossDeviceUri, session
    B->>W: QR code or link
    W->>E: Presentation
    E->>B: Webhook with status and outcome
    W-->>B: Same device only: redirect with response_code
```

## Before you start

- **Starts from:** [Issue and verify](index.md). You need tenant `membership-demo` with `membership` and `membership-check`, the wallet with the membership credential, and the secret of `membership-demo-admin` from [chapter 2](first-credential.md).
- `curl`, `jq` and Node.js 22 or later. To show QR codes in the terminal, install `qrencode`, or use any other QR tool that runs locally.
- A token of `membership-demo-admin` for the setup calls. `read -rs` waits for you to paste the secret without showing it:

```bash
export EUDIPLO=http://localhost:3000
read -rs ADMIN_SECRET
ADMIN_TOKEN=$(curl -s -X POST "$EUDIPLO/api/oauth2/token" \
  -d grant_type=client_credentials -d client_id=membership-demo-admin \
  --data-urlencode client_secret="$ADMIN_SECRET" | jq -r .access_token)
```

The token endpoint accepts the client credentials in the form body or as HTTP Basic authentication, with the ID and secret form-encoded first as RFC 6749, Section 2.3.1, requires (`curl -u` does not encode them). Tokens are valid for 24 hours (`expires_in: 86400`); request a new one before then.

## Step 1: Create a least-privilege API client

The backend only creates offers and requests, so it gets only `issuance:offer` and `presentation:request`, limited to the two configurations of this recipe. Leaving out an allow-list (or sending `null`) allows every configuration of that kind; an empty list (`[]`) allows none. A backend that also revokes or suspends credentials needs `credentials:status` as well:

```bash
curl -s -X POST "$EUDIPLO/api/client" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{
    "clientId": "membership-backend",
    "description": "Backend integration from the cookbook",
    "roles": ["issuance:offer", "presentation:request"],
    "allowedIssuanceConfigs": ["membership"],
    "allowedPresentationConfigs": ["membership-check"]
  }' | jq
```

The response contains `clientSecret`, shown only this once. Store it in your secret manager and in the shell:

```bash
read -rs BACKEND_SECRET
TOKEN=$(curl -s -X POST "$EUDIPLO/api/oauth2/token" \
  -d grant_type=client_credentials -d client_id=membership-backend \
  --data-urlencode client_secret="$BACKEND_SECRET" | jq -r .access_token)
```

**Checkpoint:** the allow-list works. A request for another configuration is refused:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$EUDIPLO/api/verifier/offer" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{ "response_type": "uri", "requestId": "something-else" }'
```

It prints `403`. All roles are described in the [roles reference](../reference/roles.md).

## Step 2: Run a webhook receiver

Save as `webhook-receiver.mjs`:

```js
import { createServer } from 'node:http';

createServer((req, res) => {
  if (req.headers['x-api-key'] !== process.env.WEBHOOK_API_KEY) {
    res.writeHead(401).end();
    return;
  }
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const event = JSON.parse(body);
    if (event.notification) {
      console.log('issuance', event.session, event.notification.event);
    } else if (event.status === 'completed') {
      console.log('verified', event.session, JSON.stringify(event.credentials));
    } else {
      console.log('failed', event.session, event.outcome?.error, event.outcome?.message);
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
}).listen(8787, '0.0.0.0');
```

Start it with `WEBHOOK_API_KEY=change-me node webhook-receiver.mjs`.

EUDIPLO only calls public HTTPS URLs by default. For this local exercise, allow HTTP and private addresses: append these lines to `.eudiplo.env` in the cookbook directory, then run `eudiplo up --instance cookbook`. Never set them in production.

```env
OUTBOUND_URL_ALLOW_HTTP=true
OUTBOUND_URL_ALLOW_PRIVATE_NETWORK=true
```

Register the receiver and attach it to `membership-check`. Inside the container, `host.docker.internal` reaches your computer with Docker Desktop; use `host.containers.internal` with Podman, or your computer's LAN IP address with Docker Engine on Linux.

```bash
curl -s -X POST "$EUDIPLO/api/issuer/webhook-endpoints" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{
    "id": "membership-backend",
    "name": "Membership backend",
    "url": "http://host.docker.internal:8787/eudiplo",
    "auth": { "type": "apiKey", "config": { "headerName": "x-api-key", "value": "change-me" } }
  }' | jq

curl -s -X PATCH "$EUDIPLO/api/verifier/config/membership-check" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{ "webhookEndpointId": "membership-backend" }' | jq .webhookEndpointId
```

**Checkpoint:** the second call prints `"membership-backend"`. The full payloads are in [Webhooks](../reference/webhooks.md).

## Step 3: Request a presentation

```bash
curl -s -X POST "$EUDIPLO/api/verifier/offer" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{ "response_type": "uri", "requestId": "membership-check" }' | tee request.json | jq
qrencode -t ansiutf8 "$(jq -r .crossDeviceUri request.json)"
SESSION=$(jq -r .session request.json)
```

The response has `uri` (same device, with redirect), `crossDeviceUri` (QR code on another screen) and `session`. Scan the QR code with the wallet and approve.

**Checkpoint:** the receiver prints `verified`, the session ID and the claims `"name":"Max"` and `"member_id":"M-001"`.

Webhooks are retried until your receiver answers with `2xx`, with the same `event_id`, so ignore an `event_id` you already processed ([Delivery](../reference/webhooks.md#delivery)); missed events can be read from `GET /api/webhook-events`. Read the result from the session at any time, or stream status changes with [server-sent events](../presentation/receive-results.md#server-sent-events); the stream ends after a final status, or when the access token expires:

```bash
curl -s "$EUDIPLO/api/session/$SESSION" -H "Authorization: Bearer $TOKEN" \
  | jq '{status, failureCode, outcome}'
curl -N "$EUDIPLO/api/session/$SESSION/events" -H "Authorization: Bearer $TOKEN"
```

## Step 4: Issue a credential

```bash
curl -s -X POST "$EUDIPLO/api/issuer/offer" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "response_type": "uri",
    "flow": "pre_authorized_code",
    "credentialConfigurationIds": ["membership"],
    "credentialClaims": {
      "membership": { "type": "inline", "claims": { "name": "Max", "member_id": "M-001" } }
    },
    "webhookEndpointId": "membership-backend",
    "offerLifetimeSeconds": 600
  }' | tee offer.json | jq
qrencode -t ansiutf8 "$(jq -r .uri offer.json)"
```

EUDIPLO validates the claims against the credential configuration and returns `uri` and `session`. Scan the QR code with the wallet and accept the credential. Without `offerLifetimeSeconds` or a lifetime in the issuer settings, an offer does not expire.

**Checkpoint:** the session status is `fetched` once the wallet has the credential. If the wallet sends a notification, the receiver prints `issuance <session> credential_accepted` and the status becomes `completed`.

## Step 5: Check the same-device redirect

When the wallet runs on the device that started the flow, send the user back to your application. `{sessionId}` is replaced with the session ID:

```bash
curl -s -X POST "$EUDIPLO/api/verifier/offer" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "response_type": "uri",
    "requestId": "membership-check",
    "redirectUri": "https://app.example.com/membership/done?session={sessionId}"
  }' | tee same-device.json | jq
qrencode -t ansiutf8 "$(jq -r .uri same-device.json)"
```

Scan this `uri` (not `crossDeviceUri`) and approve. The wallet then opens `https://app.example.com/membership/done?session=<id>&response_code=<code>` in the phone's browser. The page does not need to exist for this test; read the parameters from the address bar.

Before your application trusts the result in that browser, it must compare `response_code` with the session's `responseCode`:

```bash
curl -s "$EUDIPLO/api/session/<id>" -H "Authorization: Bearer $TOKEN" | jq '{status, responseCode}'
```

**Checkpoint:** `status` is `completed` and `responseCode` equals the `response_code` from the address bar. Only then does that browser session belong to the person who presented the credential. A webhook can also return `{"redirectUri": "..."}` to send the user to a different page.

## Step 6: Handle failed and expired sessions

1. Create another presentation request and **decline** it in the wallet.
2. The receiver prints `failed <session> access_denied Wallet error: access_denied` (some wallets add a description after the code). The session has `status: failed` and `failureCode: access_denied`, and a same-device redirect carries `error=access_denied` instead of `response_code`.
3. Create one more request and let it sit for more than 300 seconds. When the wallet tries it, it gets "The session has expired".

Failure webhooks never contain credentials. A periodic cleanup job writes the `expired` status later and sends no webhook unless the endpoint lists `session.expired` in its [`events`](../reference/webhook-events.md#choose-the-events), so treat a session whose `expiresAt` has passed as expired. Failure codes are listed in [Session outcome](../reference/session-outcome.md#failure-codes).

**Checkpoint:** your backend marks both sessions as unsuccessful and never reads claims from them.

## Step 7: Do the same with the SDK

```bash
npm install @eudiplo/sdk-core
```

Save as `verify.mjs` and run it with `EUDIPLO=$EUDIPLO BACKEND_SECRET=$BACKEND_SECRET node verify.mjs`:

```js
import { EudiploClient } from '@eudiplo/sdk-core';

const client = new EudiploClient({
  baseUrl: process.env.EUDIPLO,
  clientId: 'membership-backend',
  clientSecret: process.env.BACKEND_SECRET,
});

const request = await client.createPresentationRequest({ configId: 'membership-check' });
console.log('Show as QR code:', request.crossDeviceUri);

try {
  const session = await client.waitForSession(request.sessionId);
  console.log(JSON.stringify(session.credentials));
} catch {
  const session = await client.getSession(request.sessionId);
  console.log('not verified:', session.status, session.failureCode ?? session.errorReason);
}

const offer = await client.createIssuanceOffer({
  credentialConfigurationIds: ['membership'],
  claims: { membership: { name: 'Max', member_id: 'M-001' } },
});
console.log('Offer:', offer.uri, offer.sessionId);
```

The client fetches and renews its token. `waitForSession` polls the session every second for up to five minutes and throws on `failed`, `expired` or `cancelled`. For issuance it waits for `completed`, which needs a wallet notification, so check for `fetched` with `getSession` instead. The SDK has no options for `webhookEndpointId` or `offerLifetimeSeconds`; use the REST call for those.

**Checkpoint:** the script prints the verified claims after you approve, and `not verified: failed access_denied` after you decline.

## Variant: verify in the browser with the Digital Credentials API

Instead of a QR code or app switch, a web page on the phone calls `navigator.credentials.get()`, and the wallet on the same phone answers through the browser. Your backend creates the request for the page's origin, the page posts the wallet's encrypted answer to EUDIPLO, and your backend receives the result by webhook as before.

You need:

- An Android phone with Chrome 141 or later, the first version with the Digital Credentials API on by default. Safari supports only the ISO 18013-7 protocol, which requests mDOCs, not the SD-JWT VC membership credential ([ISO 18013-7 Annex C](../presentation/requests.md#iso-18013-7-annex-c)).
- A wallet that supports the DC API, such as Paradym or Multipaz ([Wallet compatibility](../reference/wallet-compatibility.md#feature-matrix)), holding the membership credential. If you used another wallet in chapter 2, issue the credential into this one first.
- A second HTTPS tunnel, to port `8788`, with the tunnel tool from [chapter 1](foundation.md) or another one. The browser offers the DC API only on HTTPS pages (or `localhost`, which on the phone is the phone itself). Below, `https://YOUR-PAGE-HOST` stands for its forwarding URL.

### Allow only your page's origin

The wallet refuses a request on any page other than the origin signed into it (`expected_origins`). Your backend names that origin in every request; `allowedOrigins` makes EUDIPLO refuse requests for any other origin, so a leaked client secret cannot sign requests for someone else's page:

```bash
export PAGE_ORIGIN=https://YOUR-PAGE-HOST
curl -s -X PATCH "$EUDIPLO/api/verifier/config/membership-check" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d "{ \"allowedOrigins\": [\"$PAGE_ORIGIN\"] }" | jq .allowedOrigins
```

Write the origin in lower case without path or trailing slash ([validation rules](../reference/presentation-configuration.md#validation-rules)). The Web Client's **Use DC-API instead of QR-Code** now works for this configuration only if you add its origin as well ([Allowed origins](../presentation/configure-verification.md#allowed-origins-digital-credentials-api)).

**Checkpoint:** a request for another origin is refused with `400` "Presentation config "membership-check" does not allow the origin https://evil.example; add it to allowedOrigins":

```bash
curl -s -X POST "$EUDIPLO/api/verifier/offer" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{ "response_type": "dc-api", "requestId": "membership-check", "expected_origin": "https://evil.example" }' | jq .message
```

### Serve the page and the request

Save as `dc-api-demo.mjs`. The server creates the request with `response_type: "dc-api"` and its own configured origin, never the browser's `Origin` header, then reads the signed request object from the session and hands only that to the page:

```js
import { createServer } from 'node:http';

const { EUDIPLO, BACKEND_SECRET, PAGE_ORIGIN } = process.env;

async function eudiplo(path, init = {}) {
  const auth = await fetch(`${EUDIPLO}/api/oauth2/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: 'membership-backend',
      client_secret: BACKEND_SECRET,
    }),
  }).then((r) => r.json());
  const headers = { Authorization: `Bearer ${auth.access_token}`, 'Content-Type': 'application/json' };
  return fetch(`${EUDIPLO}${path}`, { ...init, headers }).then((r) => r.json());
}

const page = `<!doctype html>
<meta name="viewport" content="width=device-width">
<button id="go">Show membership</button>
<pre id="out"></pre>
<script>
const out = document.getElementById('out');
document.getElementById('go').onclick = async () => {
  if (!('DigitalCredential' in window)) {
    out.textContent = 'This browser has no Digital Credentials API';
    return;
  }
  try {
    const { requestObject } = await fetch('/start', { method: 'POST' }).then((r) => r.json());
    const credential = await navigator.credentials.get({
      mediation: 'required',
      digital: { requests: [{ protocol: 'openid4vp-v1-signed', data: { request: requestObject } }] },
    });
    const payload = requestObject.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { response_uri } = JSON.parse(atob(payload));
    const answer = await fetch(response_uri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credential.data),
    });
    out.textContent = answer.status + ' ' + (await answer.text());
  } catch (error) {
    out.textContent = String(error);
  }
};
</script>`;

createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  } else if (req.method === 'POST' && req.url === '/start') {
    const offer = await eudiplo('/api/verifier/offer', {
      method: 'POST',
      body: JSON.stringify({ response_type: 'dc-api', requestId: 'membership-check', expected_origin: PAGE_ORIGIN }),
    });
    if (!offer.session) {
      console.log('request refused', offer.message);
      res.writeHead(502).end();
      return;
    }
    const session = await eudiplo(`/api/session/${offer.session}`);
    console.log('started', offer.session);
    res.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ requestObject: session.requestObject }));
  } else {
    res.writeHead(404).end();
  }
}).listen(8788);
```

Start it with `EUDIPLO=$EUDIPLO BACKEND_SECRET=$BACKEND_SECRET PAGE_ORIGIN=$PAGE_ORIGIN node dc-api-demo.mjs`, and keep the webhook receiver from step 2 running.

The session ID stays on your server; the page only gets the request object. Its `response_uri` is `https://YOUR-HTTPS-HOST/presentations/<walletNonce>/oid4vp`, which EUDIPLO accepts from any origin. EUDIPLO decrypts and verifies the answer there and replies `200` with `{}`, or `400` if verification fails ([what the browser receives](../reference/session-outcome.md#what-the-wallet-or-browser-receives)). That reply only tells the page that the answer arrived; your backend decides on the webhook or the session, as in step 3. In production, allow `/start` only for your signed-in users or rate-limit it, since every call creates a session, and reuse the access token until it expires. The request options and the SDK helpers are described in [Digital Credentials API](../presentation/requests.md#digital-credentials-api).

### Present from the phone

1. Open `https://YOUR-PAGE-HOST` in Chrome on the phone and tap **Show membership**.
2. Android shows the credentials that match the request. Choose the membership credential and approve in the wallet.

**Checkpoint:** the page shows `200 {}`, the demo server printed `started <session>`, and the webhook receiver prints `verified` with the same session ID and the claims `"name":"Max"` and `"member_id":"M-001"`. The session has `useDcApi: true` and never reaches `fetched`: the browser passes the request object to the wallet instead of the wallet fetching it.

## Troubleshooting

| Symptom                                       | Cause                                                                 | Fix                                                                                                         |
| --------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `403` "Client is not authorized to use ..."   | The configuration is not in the client's allow-list                    | Add it to `allowedIssuanceConfigs` or `allowedPresentationConfigs`, or use the listed one.                  |
| `400` that names an unrecognized key          | Request bodies are strict; a field name is misspelled                  | Compare with the examples and the [API reference](../reference/api.md).                                     |
| Creating the webhook endpoint fails           | The outbound URL policy rejects the URL, or the host does not resolve in the container | Set the two `OUTBOUND_URL_*` variables, run `eudiplo up --instance cookbook`, and check the host name. |
| `409` "Webhook endpoint 'membership-backend' already exists" | An earlier run stored the endpoint | Change it with `PATCH /api/issuer/webhook-endpoints/membership-backend`, sending the new `url` and the API key again ([Webhooks](../reference/webhooks.md)). |
| The receiver logs nothing                     | Webhook not attached, or the receiver is not reachable from the container | Check `webhookEndpointId` of `membership-check` and the backend log.                                   |
| No `response_code` in the redirect            | The wallet declined, or you scanned `crossDeviceUri`, which has no redirect | Use `uri` for same-device flows; handle the `error` parameter.                                         |
| DC API: the page says it has no Digital Credentials API | The browser lacks the API, or the page is not served over HTTPS | Open the `https://` tunnel URL in Chrome 141 or later on Android. |
| DC API: the demo server logs `request refused` | `PAGE_ORIGIN` differs from `allowedOrigins`, for example after the tunnel URL changed | Set both to the tunnel's current origin, exactly as the browser shows it. |
| DC API: Android finds no matching credential, or the wallet does not open | The wallet does not support the DC API or does not hold the membership credential | Use Paradym or Multipaz and issue the credential into it. |
| DC API: the wallet refuses the request | The page was opened at another origin than `PAGE_ORIGIN`, which the request signs as `expected_origins` | Open the page at exactly `PAGE_ORIGIN`, or restart the demo server with the origin you use (and add it to `allowedOrigins`). |
| DC API: the page shows `NotAllowedError` and no webhook arrives | The user closed the picker; the page posted nothing, so the session stays open until it expires | Treat it like a declined request; create a new one for the next try. |

General problems are covered in [Troubleshooting](../troubleshooting.md).

## Next steps

- [Receive results](../presentation/receive-results.md): webhooks, server-sent events and polling in detail.
- [Webhooks](../reference/webhooks.md): every payload field.
- [Credential offers](../issuance/credential-offers.md) and [Presentation requests](../presentation/requests.md): all request options, including the Digital Credentials API.
