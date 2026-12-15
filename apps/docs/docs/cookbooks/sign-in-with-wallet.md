---
title: "Cookbook: Sign in with a Wallet"
sidebar_label: Sign in with a wallet
---

Keycloak can use EUDIPLO as an external identity provider: the user chooses **Membership wallet** on the Keycloak login page, presents the membership credential, and Keycloak signs them in. Every application behind Keycloak gets wallet sign-in without code of its own. Without Keycloak, any OpenID Connect client works the same way: the [variant](#variant-sign-in-to-your-own-app-without-keycloak) at the end connects a small Node.js app directly.

## What you will build

An OpenID Connect client `Keycloak` in the tenant `membership-demo` that verifies sign-ins with the presentation configuration `membership-check`, and an identity provider `membership-wallet` in a Keycloak realm that uses it. `member_id` identifies the user, so the same member always lands in the same Keycloak account.

```mermaid
sequenceDiagram
    participant B as Browser
    participant K as Keycloak
    participant E as EUDIPLO
    participant W as Wallet
    B->>K: Login page, "Membership wallet"
    K->>E: Authorization request (PKCE)
    E->>B: Sign-in page with QR code
    W->>E: Presentation of the membership credential
    E->>K: Authorization code (browser redirect)
    K->>E: Token request (client secret)
    E-->>K: ID token with sub, name, member_id
    K->>B: Signed in
```

## Before you start

- **Starts from:** [chapter 3, Verify the membership credential](first-presentation.md). `membership-check` verifies `name` and `member_id`, and the wallet holds the membership credential.
- A Keycloak 26 realm you administer, reachable from the user's browser, and able to reach EUDIPLO's public URL. In the examples Keycloak runs at `https://YOUR-KEYCLOAK-HOST` with the realm `demo`.
- A token of the client `membership-demo-admin` from [chapter 2](first-credential.md), which has `presentation:manage`; [Integrate into your backend](integrate-backend.md#before-you-start) shows the token request.

## Step 1: Register Keycloak as a client

Keycloak's broker endpoint receives the authorization code. Its URL is `https://YOUR-KEYCLOAK-HOST/realms/demo/broker/membership-wallet/endpoint`, where `membership-wallet` is the identity provider alias you use in step 2.

```bash
curl -X POST "https://YOUR-HTTPS-HOST/api/verifier/oidc-clients" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "name": "Keycloak",
    "redirectUris": ["https://YOUR-KEYCLOAK-HOST/realms/demo/broker/membership-wallet/endpoint"],
    "profile": "basic",
    "scopes": [{ "scope": "membership", "presentationConfigId": "membership-check" }],
    "subject": { "credentialId": "membership", "claim": "member_id" },
    "claimsFrom": "membership"
  }'
```

- `profile: basic`: Keycloak's identity provider sends the authorization request through the browser and does not push it first.
- `subject`: `sub` becomes a hash of `member_id` and of the issuer, so Keycloak recognizes a returning member. `membership-check` names `membership-issuers` under `trusted_authorities`, which `subject` requires.
- `claimsFrom`: `name` and `member_id` also appear at the top level of the ID token, where Keycloak's mappers read them.

**Checkpoint:** the response contains `id` (the client ID), `clientSecret` and `issuer`. Store the secret now; it is not shown again. `https://YOUR-HTTPS-HOST/verifiers/membership-demo/oidc/.well-known/openid-configuration` now returns the discovery document.

## Step 2: Add the identity provider in Keycloak

In the Keycloak admin console, open the realm `demo`, then **Identity providers → OpenID Connect v1.0**, and enter:

| Field | Value |
| --- | --- |
| Alias | `membership-wallet` |
| Display name | `Membership wallet` |
| Discovery endpoint | `https://YOUR-HTTPS-HOST/verifiers/membership-demo/oidc/.well-known/openid-configuration` |
| Client authentication | Client secret sent as basic auth |
| Client ID / Client Secret | `id` and `clientSecret` from step 1 |

Save, then on the provider's **Settings** tab set:

| Field | Value |
| --- | --- |
| Use PKCE | On, method `S256` |
| Validate signatures / Use JWKS URL | On |
| Disable user info | On: everything is in the ID token |
| Scopes | `openid membership` |
| Sync mode | Force |

While the provider is added, Keycloak shows these settings read-only, so set them after the first save. Keycloak preselects the PKCE method `plain`, which EUDIPLO refuses.

Leave **Logout URL** empty: EUDIPLO keeps no session to end.

**Checkpoint:** the discovery endpoint filled in the authorization, token and JWKS URLs and the issuer `https://YOUR-HTTPS-HOST/verifiers/membership-demo/oidc`.

## Step 3: Map the claims to the Keycloak account

On the provider's **Mappers** tab, add:

| Name | Mapper type | Settings |
| --- | --- | --- |
| `username` | Username Template Importer | Template `${ALIAS}.${CLAIM.member_id}` |
| `first name` | Attribute Importer | Claim `name`, User attribute `firstName` |
| `member id` | Attribute Importer | Claim `member_id`, User attribute `member_id` |

A user attribute other than the built-in ones must exist in **Realm settings → User profile** before the mapper can write it; add `member_id` there.

The membership credential carries no email address and no last name, which Keycloak's default user profile requires. Its first login flow then asks for them once (**Review profile**). Either let members enter them there, or make **email** and **lastName** optional in **Realm settings → User profile**.

**Checkpoint:** three mappers are listed.

## Step 4: Sign in

Open the account console of the realm, `https://YOUR-KEYCLOAK-HOST/realms/demo/account`, and choose **Membership wallet** on the login page. EUDIPLO shows the sign-in page: scan the QR code with the wallet, or open the wallet on the same device, and share the credential.

**Checkpoint:** the account console shows you signed in, with the first name from the credential. In the admin console, **Users** lists `membership-wallet.m-001` (Keycloak lowercases usernames), and its **Identity provider links** tab shows `membership-wallet` with a user ID that is a hash, not `M-001`.

Sign out and sign in again with the wallet. Keycloak signs you in to the same account and does not ask for the profile again.

To skip the Keycloak login page, send users straight to the wallet with `kc_idp_hint=membership-wallet` on your application's authorization request.

## Variant: sign in with the German PID

The German PID (`urn:eudi:pid:de:1`) carries no identifier such as a personal number, so `subject` combines several claims instead. [Stable subject and top-level claims](../presentation/openid-connect.md#stable-subject-and-top-level-claims) explains what such a combination can and cannot tell apart, and [Identity, identifier and the subject](../presentation/openid-connect.md#identity-identifier-and-the-subject) when to let Keycloak link accounts instead. The variant adds a second identity provider `pid-wallet` next to `membership-wallet`.

1. Create a presentation configuration `pid` with a credential query `pid` for `urn:eudi:pid:de:1` and the trust list of the PID provider, as in [Present a PID instead](issue-after-pid.md#step-6-present-a-pid-instead), with these claims:

   ```json
   "claims": [
     { "path": ["given_name"] },
     { "path": ["family_name"] },
     { "path": ["birth_family_name"] },
     { "path": ["birthdate"] },
     { "path": ["place_of_birth"] }
   ]
   ```

   A PID without one of them cannot answer the query. If your users' PIDs lack `birth_family_name`, leave it out here and use `family_name` in the next step.

2. Register a client as in [step 1](#step-1-register-keycloak-as-a-client), with the redirect URI `https://YOUR-KEYCLOAK-HOST/realms/demo/broker/pid-wallet/endpoint`, `"scopes": [{ "scope": "pid", "presentationConfigId": "pid" }]` and:

   ```json
   "subject": {
     "credentialId": "pid",
     "claims": ["given_name", "birth_family_name", "birthdate", "place_of_birth.locality"]
   },
   "claimsFrom": "pid"
   ```

   **Checkpoint:** the response shows `subject.claims` with the four paths. A path the configuration does not request is refused with `400`.

3. In Keycloak, add an identity provider `pid-wallet` as in [step 2](#step-2-add-the-identity-provider-in-keycloak), with the new client's `id` and `clientSecret` and **Scopes** `openid pid`. Add these mappers:

   | Name | Mapper type | Settings |
   | --- | --- | --- |
   | `username` | Username Template Importer | Template `${ALIAS}.${CLAIM.sub}` |
   | `first name` | Attribute Importer | Claim `given_name`, User attribute `firstName` |
   | `last name` | Attribute Importer | Claim `family_name`, User attribute `lastName` |

   The username comes from `sub`, so no personal data ends up in it. The PID has no email address: make **email** optional in **Realm settings → User profile**.

   The names come from a verified PID, so users should not overwrite them. In **Realm settings → User profile**, edit **firstName** and **lastName**: under **Permission**, clear **User** under **Who can edit** so that only **Admin** stays ticked, keep **User** under **Who can view**, and turn **Required field** off, or users without a name in their account would be asked for a field they cannot fill in. The mappers still write both names at every sign-in, because the sync mode is **Force**. The setting applies to every user of the realm, also to those who sign in with a password. Members who entered their last name in **Review profile** in [step 3](#step-3-map-the-claims-to-the-keycloak-account) can no longer do so, so make **lastName** optional for them instead.

   **Checkpoint:** choose **pid-wallet** on the login page and sign in twice. **Users** lists one user `pid-wallet.<hash>` with your first and last name. In the account console, the two names cannot be edited.

## Variant: sign in to your own app without Keycloak

EUDIPLO needs no identity broker: a Node.js app with the OpenID Connect library [openid-client](https://github.com/panva/openid-client) (version 6) registers as a client itself, redirects the user to EUDIPLO and shows the claims of the ID token. Of this recipe only [Before you start](#before-you-start) applies, with Node.js 22 or later instead of Keycloak.

### Variant step 1: Register the app

The app runs on your machine at `http://localhost:3001`; HTTP is accepted only for `localhost`, `127.0.0.1` and `[::1]`. Register it with the token from [Before you start](#before-you-start):

```bash
curl -X POST "https://YOUR-HTTPS-HOST/api/verifier/oidc-clients" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "name": "Membership portal",
    "redirectUris": ["http://localhost:3001/callback"],
    "scopes": [{ "scope": "membership", "presentationConfigId": "membership-check" }],
    "claimsFrom": "membership"
  }'
```

Unlike Keycloak, openid-client pushes its authorization request, so the client keeps the default profile `secure`. A client that also uses `membership-check` for Keycloak is no obstacle; several clients can share a configuration.

**Checkpoint:** the response contains `id`, `clientSecret` and `issuer` `https://YOUR-HTTPS-HOST/verifiers/membership-demo/oidc`, with `profile` `secure`.

### Variant step 2: Write the app

In an empty folder, run `npm install openid-client` and save this as `app.mjs`:

```js
import { createServer } from "node:http";
import * as client from "openid-client";

const ISSUER = new URL("https://YOUR-HTTPS-HOST/verifiers/membership-demo/oidc");
const REDIRECT_URI = "http://localhost:3001/callback";

// Reads the discovery document: endpoints, JWKS and the ID token algorithm.
const config = await client.discovery(
  ISSUER,
  process.env.CLIENT_ID,
  undefined,
  client.ClientSecretBasic(process.env.CLIENT_SECRET),
);

// Sign-ins in progress, by state. Kept in memory: enough for a demo.
const pending = new Map();
const escape = (text) => String(text).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const html = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(body);
};

createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost:3001");
  if (url.pathname === "/login") {
    const state = client.randomState();
    const nonce = client.randomNonce();
    const verifier = client.randomPKCECodeVerifier();
    pending.set(state, { verifier, nonce });
    const authorizationUrl = await client.buildAuthorizationUrlWithPAR(config, {
      redirect_uri: REDIRECT_URI,
      scope: "openid membership",
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
      state,
      nonce,
    });
    // The cookie ties the callback to the browser that started the sign-in.
    res.writeHead(303, {
      Location: authorizationUrl.href,
      "Set-Cookie": `state=${state}; HttpOnly; SameSite=Lax; Path=/callback`,
    });
    res.end();
  } else if (url.pathname === "/callback") {
    const state = /(?:^|;\s*)state=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    const checks = pending.get(state);
    pending.delete(state);
    if (!checks) return html(res, 400, "No sign-in in progress. <a href=\"/login\">Start again</a>");
    try {
      const tokens = await client.authorizationCodeGrant(config, url, {
        pkceCodeVerifier: checks.verifier,
        expectedState: state,
        expectedNonce: checks.nonce,
        idTokenExpected: true,
      });
      const claims = tokens.claims();
      html(res, 200, `<h1>Welcome, ${escape(claims.name)}</h1>
        <p>Member ID: ${escape(claims.member_id)}</p>
        <pre>${escape(JSON.stringify(claims, null, 2))}</pre>`);
    } catch (error) {
      // EUDIPLO's reason, for example access_denied with its description.
      html(res, 400, `Sign-in failed: ${escape(error.error_description ?? error.message)}`);
    }
  } else {
    html(res, 200, '<a href="/login">Sign in with your membership wallet</a>');
  }
}).listen(3001);
```

- `buildAuthorizationUrlWithPAR` pushes the request with the client secret and returns the URL with `client_id` and `request_uri` that the browser opens.
- `authorizationCodeGrant` checks `state` and `iss` in the callback, redeems the code with the PKCE verifier and verifies the ID token's signature, issuer, audience and nonce with the keys from `jwks_uri`.
- `name` and `member_id` sit at the top level because of `claimsFrom`; without it, read them from `claims.credentials[0].values[0]`.

Start it with the values from the previous step:

```bash
CLIENT_ID=<id> CLIENT_SECRET=<clientSecret> node app.mjs
```

**Checkpoint:** the app starts without an error, which means it read the discovery document.

### Variant step 3: Sign in to the app

Open `http://localhost:3001` and choose **Sign in with your membership wallet**. EUDIPLO shows the same sign-in page as in step 4: scan the QR code, or open the wallet on the same device, and share the credential.

**Checkpoint:** the app shows "Welcome" with the name and member ID from the credential, and the ID token's claims: `iss` is the issuer from the registration, `acr` says whether the wallet was on the same device, and `credentials` holds the verified claims.

Sign in again: `sub` changes, because EUDIPLO keeps no account of the user. Identify the member by `member_id`, or add `subject` to the client as in [step 1](#step-1-register-keycloak-as-a-client) for a `sub` that stays the same.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| EUDIPLO shows "The application must push its authorization request first" | The client has the `secure` profile | `PATCH` the client with `"profile": "basic"` |
| EUDIPLO's page says the `redirect_uri` is not registered | Alias or realm in the redirect URI differ from Keycloak's | Copy the **Redirect URI** shown on the provider's settings page into `redirectUris` |
| Keycloak returns to its login page with `invalid_scope` | Keycloak sent more scopes than `openid` and one other | Set **Scopes** to exactly `openid membership` |
| Keycloak's **Use PKCE** switch cannot be changed | The provider has not been saved yet | Save it, then change the switch on the **Settings** tab |
| Keycloak returns to its login page; its log shows `invalid_request` with "Missing required parameter: code_challenge" or "Only code_challenge_method 'S256' is supported" | **Use PKCE** is off, or **PKCE method** is `plain` | Turn **Use PKCE** on with the method `S256` |
| Registering the client fails with "does not request the subject claim" or "only in some of its claim_sets" | The presentation configuration does not request a claim of `subject.claims`, or not in every claim set | Add the claim to the credential query's `claims`, and to every set in `claim_sets` |
| Keycloak logs "Invalid token signature" or an algorithm mismatch | The ID token is signed with ES256, ES384 or ES512, as discovery says | Keep **Validate signatures** with **Use JWKS URL**; don't set a fixed RS256 key |
| Every sign-in creates a new Keycloak user | The client has no `subject` | `PATCH` the client with `subject` as in step 1 |
| Keycloak fails after the sign-in with a userinfo error | **Disable user info** is off | Turn it on: EUDIPLO has no userinfo endpoint |
| The sign-in ends with `access_denied` naming `member_id` | The presentation lacks the subject claim | Request `member_id` in `membership-check` |
| Own app: `discovery` fails with "only requests to HTTPS are allowed" | EUDIPLO runs on plain HTTP, which openid-client refuses | Use EUDIPLO's HTTPS URL. For a local test only, pass `{ execute: [client.allowInsecureRequests] }` as the fifth argument of `discovery` |
| Own app: `discovery` fails with 404 | The tenant in the issuer URL is wrong, or it has no client | Copy `issuer` from the registration response |
| Own app: the callback says "No sign-in in progress" | The browser sent no `state` cookie, or the app restarted and lost its pending sign-ins | Start at `http://localhost:3001`, not `127.0.0.1`, and sign in again |
| Own app: "Sign-in failed" with `access_denied` | The presentation failed or the sign-in expired after 15 minutes | The page shows EUDIPLO's `error_description`; [Errors](../presentation/openid-connect.md#errors) lists the causes |

## Next steps

- [Sign-in with OpenID Connect](../presentation/openid-connect.md): every client setting, `acr` and same-device sign-in.
- [Keycloak SSO](../operate/keycloak.md): use Keycloak for EUDIPLO's own management login.
- [Accept only trusted issuers](trusted-issuers.md): what happens when a credential comes from another issuer.

An end-to-end test runs the same client and identity provider settings against Keycloak 26, with a PID instead of the membership credential (`apps/backend/test/presentation/oidc-provider.e2e-spec.ts`).
