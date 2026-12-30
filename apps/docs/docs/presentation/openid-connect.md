---
title: Sign-in with OpenID Connect
---

import SchemaReference from '@site/src/components/SchemaReference';

# Sign-in with OpenID Connect

EUDIPLO can act as an OpenID Provider, so an application that already speaks OpenID Connect can verify a credential from the user's wallet. The application redirects the user to EUDIPLO, the user presents a credential, and the application receives an ID token with the verified claims. Any OpenID Connect client library works; the application needs no wallet-specific code.

For a complete setup with Keycloak as identity broker, or with your own Node.js app and openid-client, see the cookbook [Sign in with a wallet](../cookbooks/sign-in-with-wallet.md). This is the opposite direction of [Other OIDC providers](../operate/oidc-provider.md), where EUDIPLO trusts an external provider for its own management API.

## Before you start

- A [presentation configuration](configure-verification.md) that requests what the user presents. It must not define [transaction data](transaction-data.md): an authorization request cannot supply it.
- A token with the `presentation:manage` role.
- The application's redirect URIs. HTTPS is required; HTTP only for `localhost`, `127.0.0.1` and `[::1]`.

## 1. Register the client

In the Web Client, open **Credential Verification → OIDC Clients** and choose **Create OIDC client**. After **Create**, the page shows the client ID, issuer and secret once; copy them. The client's page also adds, expires and deletes secrets. Or use the API:

```bash
curl -X POST "$EUDIPLO/api/verifier/oidc-clients" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "name": "Customer Portal",
    "redirectUris": ["https://portal.example.com/auth/callback"],
    "scopes": [{ "scope": "pid", "presentationConfigId": "pid" }]
  }'
```

The response holds the `id` (your `client_id`), the `clientSecret` and the `issuer`. The secret is returned only now and stored as a hash; it cannot be read back.

<SchemaReference name="oidc-client" mode="table" />

- **Scopes**: each scope selects one presentation configuration. A client can assign a configuration once; several clients can use the same configuration. `openid` is reserved.
- **Profile**: `secure` (the default) requires a pushed authorization request ([RFC 9126](https://www.rfc-editor.org/rfc/rfc9126)); the authorization endpoint then reads only `client_id` and `request_uri`. `basic` also accepts the parameters at the authorization endpoint directly, for libraries that cannot push a request, such as Auth.js. Without the push, anyone who knows the client ID can start sign-ins for it, so use `secure` where your library allows it.
- **Same device only**: `requireSameDevice: true` accepts only sign-ins where the wallet returns the holder to the browser that started them; see [Same device and cross device](#same-device-and-cross-device).
- Change a client with `PATCH /api/verifier/oidc-clients/{id}`; `scopes` are replaced as a whole. `DELETE` removes it.

## 2. Configure your application

Point the OpenID Connect library at the issuer; it reads `<issuer>/.well-known/openid-configuration`:

```text
https://eudiplo.example.com/verifiers/<tenantId>/oidc
```

The discovery document exists once the tenant has a client. Configure the library with:

| Setting | Value |
| --- | --- |
| Client authentication | `client_secret_basic` or `client_secret_post` |
| Scope | `openid` and exactly one scope of the client, for example `openid pid` |
| PKCE | `S256`, always required |
| Response type | `code` |
| ID token algorithm | The one in `id_token_signing_alg_values_supported`, ES256 unless the key chain uses another curve. RS256 is not offered: a library that expects RS256 instead of reading this list, such as openid-client 5, needs `id_token_signed_response_alg` set to the offered algorithm |

Every request must ask for `openid` and exactly one other scope. Many libraries request `openid profile email` by default, which EUDIPLO refuses with `invalid_scope`; set the scope explicitly. `prompt=none` fails with `login_required`, since every sign-in is a new presentation.

## 3. Read the ID token

The ID token is signed by the tenant's [authorization server key chain](../trust/keys-and-certificates.md#authorization-server-key-chain) with its algorithm (ES256, ES384 or ES512); verify it with the keys from `jwks_uri`. The verified claims arrive under `credentials`, in the same shape as the [presentation webhook](../reference/webhooks.md):

```json
{
  "iss": "https://eudiplo.example.com/verifiers/root/oidc",
  "sub": "3f0c1d9e-4c1b-4f63-9a59-2f4f0b6a2c11",
  "aud": "<client_id>",
  "auth_time": 1760000000,
  "nonce": "<your nonce>",
  "acr": "urn:eudiplo:acr:oidc:same-device",
  "credentials": [{ "id": "pid", "values": [{ "given_name": "Ada", "birthdate": "1815-12-10" }] }]
}
```

- `sub` is the ID of the presentation session and new for every sign-in: EUDIPLO keeps no account of the user. Never use it as a key; identify the user by a claim in `credentials`, or set `subject` on the client (below).
- There is no userinfo endpoint, refresh token or logout. The access token is opaque and accepted nowhere.
- The sign-in is an ordinary presentation session of the tenant: it appears in the session list, triggers the configuration's webhook and follows the tenant's retention. A webhook that answers with a `redirectUri` replaces the sign-in's callback, so a same-device sign-in can no longer finish; leave it out for configurations used here.

### Several credentials in one sign-in

When the presentation configuration asks for more than one credential, for example a PID and an e-mail credential, the ID token carries the claims of all of them under `credentials`. EUDIPLO checks each credential on its own ([Verification pipeline](../concepts/presentation.md#verification-pipeline)): its issuer signature, its issuer's trust (unless the configuration sets `allowUntrustedIssuers`) and its key binding against its own holder key. It does not check that the credentials belong to the same holder. A wallet working with a second person could answer with the PID of one and the e-mail credential of the other, and both end up in one ID token.

EUDIPLO does not compare the holder keys of the credentials. Wallets usually bind each credential to its own key, so that a key cannot be used to track the holder from one relying party to the next; OpenID4VCI 1.0 asks for this between the copies of a batch ([Section 3.3.2](https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html#section-3.3.2)). A check for one shared key would fail for such wallets. Where it matters that the claims describe one person, take them from one credential. A [subject binding](../issuance/attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) at issuance makes sure the second credential was issued to the person of a presented PID, but it does not tie the two credentials together at sign-in.

### Stable subject and top-level claims

Identity brokers such as Keycloak recognize a returning user by `sub` and map claims from the top level of the ID token. Two client fields support this:

- `subject`: `{ "credentialId": "pid", "claim": "personal_administrative_number" }` makes `sub` a hash of that claim, the same for every sign-in of the user with this client and different for each client. `claim` is a dot-separated path to a string or number; if the claim is missing, empty or of another type, the sign-in fails with `access_denied`. Choose a claim that does not change for the person. The query must have a `trusted_authorities` entry with at least one value in every scope's presentation configuration, so nobody can present a self-issued credential with another person's value.

  A credential without such an identifier, such as the German PID (`urn:eudi:pid:de:1`), can identify a person by several claims together: set `claims` instead of `claim`, for example `{ "credentialId": "pid", "claims": ["given_name", "family_name", "birthdate", "place_of_birth.locality"] }`. `sub` is then a hash of all values in this order (2 to 10 paths, none twice); if one of them is missing, the sign-in fails as above. Such a combination is weaker than an identifier: two people with the same values share a `sub`, and a person whose name changes gets a new one. A birth name instead of the current name, where the credential has one, avoids the second. Changing the list or its order changes every `sub` of the client, as does switching between `claim` and `claims`.

  When a client with `claims` is saved, every scope's presentation configuration must request them: a claim of the query must name the path or an object above it (`address` covers `address.locality`; for an mdoc, the data element in any namespace), and with `claim_sets` every set must contain one. Otherwise the client is refused with `400` "does not request the subject claim" or "requests the subject claim … only in some of its claim_sets". A query without `claims` passes, since it requests only what the credential always discloses. A single `claim` is not checked this way; if the configuration sets [`dropUnrequestedClaims`](dcql.md#drop-claims-that-were-not-requested) and its query does not request the claim, every sign-in fails. Paths cannot reach into arrays.

  In the Web Client, enter the paths in **Claims**, separated by commas: one path is saved as `claim`, several as `claims`.

  `sub` is an HMAC of tenant, client, issuer and the value or values, keyed with the client's own subject key: 32 random bytes that EUDIPLO creates when the client first gets a `subject`, stores [encrypted](../operate/encryption-keys.md) and never returns (the client shows only `subjectKeyCreatedAt`). Without the key nobody can compute a user's `sub` at another client or tell the values from it, and two issuers that hand out the same value never share a `sub`. Whoever holds the key and knows a person's claims can compute their `sub`, so it is a pseudonym and, under the GDPR, still personal data. The issuer is the thumbprint of the trust list certificate the credential matched (for a listed CA, all issuers under it count as one issuer), or under OpenID Federation the issuer's entity ID; a presentation whose issuer is not known fails with `access_denied`. When an issuer's certificate in the trust list is replaced, its users' `sub` values change, and a broker such as Keycloak sees them as new users. When a trust list names both an issuer's signing certificate and a CA above it, the matched certificate, and with it `sub`, can depend on the certificates sent with the credential ([How a trust list is used](../trust/trust-lists.md#how-a-trust-list-is-used)): use a list that names only one of them.

  The key stays when `subject` changes or is removed, so adding it back gives the users their old `sub`. It changes only when you [rotate it](#rotate-the-subject-key). Clients that had a `subject` before 11.3 used one key derived from `MASTER_SECRET` for all clients; from 11.3 on, each keeps that key as its own, dated with the client's creation, so no `sub` changes, and from then on `MASTER_SECRET` no longer affects them. This needs `MASTER_SECRET` to be set when 11.3 first starts; without it such a client gets a new random key, and its users a new `sub`.
- `claimsFrom`: `"pid"` also copies the claims of the first presented credential of that query to the top level, so `given_name` sits next to `iss`. Nested claims such as `address` keep their structure; a query that was not presented adds nothing. The token's own claims (`iss`, `sub`, `aud`, `exp`, `iat`, `nonce`, `acr` and so on) and technical claims such as `vct` and `cnf` are never replaced.

```json
{
  "sub": "Xq3m…pairwise hash…",
  "given_name": "Ada",
  "family_name": "Lovelace",
  "credentials": [{ "id": "pid", "values": [{ "given_name": "Ada", "family_name": "Lovelace" }] }]
}
```

Set them when you create the client or with `PATCH /api/verifier/oidc-clients/{id}`; `null` removes them.

### Identity, identifier and the subject

A credential describes a person's identity: names, birthdate, place of birth. An identifier is something a system assigns to recognize that person, and it means something only inside that system: a personal number, a customer number, an account ID. `sub` is such an identifier, local to one OpenID Provider and one client (OpenID Connect Core 1.0, Section 8).

A `subject` with a single identifying `claim` turns an identifier the issuer already assigned into a pairwise `sub`. A `subject` with several `claims` does something different: it derives a matching key from identity attributes. That key is not an identifier. It changes when the attributes change (a new name after marriage), two people with the same values share it, and it depends on the claims you chose and on the issuer. Several Member States, Germany among them, leave a personal number out of their PID on purpose; EUDIPLO does not add one back.

Where accounts matter, let the system that owns them decide who a returning user is. An identity broker such as Keycloak can keep `sub` new for every sign-in (no `subject`) and link accounts in its first-login flow, with a confirmation by the user or an administrator, from the verified claims in the ID token. A `subject` with several `claims` suits a login where a wrong or lost match is cheap to fix: a demo, a club, a service with account recovery.

## Same device and cross device

The sign-in page shows a QR code for a wallet on another device and a button for a wallet on the same device; a sign-in that requires the same device (below) shows only the button. Only the browser that started the sign-in can finish it. `acr` says which flow happened:

| `acr` | Meaning |
| --- | --- |
| `urn:eudiplo:acr:oidc:same-device` | The wallet returned the holder to the browser that started the sign-in. |
| `urn:eudiplo:acr:oidc:cross-device` | The wallet presented on another device, or returned the holder to a different browser. Only the starting browser proved itself. |

A cross-device sign-in can be phished: an attacker starts a sign-in, shows its QR code to someone else, and that person's credential lands in the attacker's session. Where the sign-in grants anything that matters, require same-device sign-ins in one of these ways, and EUDIPLO refuses a cross-device presentation with `access_denied`:

- Set `requireSameDevice: true` on the client (in the Web Client, **Same device only**). This holds for every request of the client, with either profile, and from the moment it is saved also for sign-ins already under way.
- Send `acr_values=urn:eudiplo:acr:oidc:same-device` in the pushed request. With the `basic` profile the browser carries the parameters and can drop `acr_values`, so use the client setting there, or check `acr` in the ID token.

A sign-in that requires the same device shows no QR code, only the button for a wallet on this device. It waits for the wallet's redirect: a wallet that does not redirect back cannot finish it. Without the requirement, scan the QR code instead.

## Errors

If the presentation fails, the sign-in expires (15 minutes), a sign-in that requires the same device finished on another device, a subject claim is missing, or the client was deleted meanwhile, the browser returns to your `redirect_uri` with `error=access_denied`, a short `error_description` for your logs, and your `state`.

An invalid request (unknown scope, missing PKCE or a `code_challenge` that is not a 43-character S256 hash, `prompt=none`, a `state` over 1024 characters) is answered where it was sent: with the `secure` profile in the pushed request's response (HTTP 400 with `error` and `error_description`); with `basic` at your `redirect_uri` with the matching OAuth error, except an over-long `state`, which cannot be returned and shows an error page. A scope whose presentation configuration no longer has the subject's credential query, or no `trusted_authorities` entry with a value for it, is refused the same way with `invalid_scope`.

The user sees an error page instead of a redirect for an unknown client, an unregistered `redirect_uri`, and an expired (after 5 minutes) or already used `request_uri`. If EUDIPLO cannot create the presentation request, the browser returns with `error=server_error`.

## Rotate the client secret

A client holds up to two secrets and accepts either. In the Web Client, use **Add secret** on the client's page, then delete the old secret there; with the API:

1. `POST /api/verifier/oidc-clients/{id}/secrets` returns a new `clientSecret`.
2. Switch your application to it.
3. `DELETE /api/verifier/oidc-clients/{id}/secrets/{secretId}` removes the old one. `lastUsedAt` on each secret, accurate to five minutes, shows when it was last used. To stop accepting a secret at a set time instead, `PATCH` it with `expiresAt`.

The last secret of a client cannot be deleted; add the new one first.

## Rotate the subject key

`POST /api/verifier/oidc-clients/{id}/subject-key` gives the client a new random subject key and returns the client with the new `subjectKeyCreatedAt`; in the Web Client, use **Rotate subject key** on the client's page. From the next sign-in every user of this client gets a new `sub`, so a broker such as Keycloak sees them all as new users and no longer finds their accounts, unless it links them by other means. Other clients are not affected. The old key cannot be restored, and a client without `subject` answers `409`.

Rotate the key when it may have been disclosed, for example through a database backup together with the encryption key. There is no transition period in which both keys count: a `sub` derived from attributes can only change all at once. Plan the rotation with the relying party, for example by having its users link their new account at the next sign-in. Changing `MASTER_SECRET` no longer resets `sub`; rotating the key is the way to do it now.

While replicas of 11.2 and 11.3 run side by side during an upgrade, an 11.2 replica derives every client's `sub` from `MASTER_SECRET`, so a client created or rotated on 11.3 gets another `sub` there until the rollout is complete. After a downgrade to 11.2, such clients give their users a new `sub` again; clients whose key was carried over from `MASTER_SECRET` keep theirs.
