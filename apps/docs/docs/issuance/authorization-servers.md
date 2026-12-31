---
title: Authorization servers
---

Configure how wallets obtain the access token they present at the credential endpoint. Authorization servers are entries of `authorizationServers` in the [issuance configuration](issuance-configuration.md); an offer selects one by `id`.

## Choose a type

| | `built-in` | `external` | `chained` | `oid4vp` |
| --- | --- | --- | --- | --- |
| User authentication | None (optionally [interactive authorization](interactive-authorization.md)) | Your OAuth 2.0 server | Login at an upstream OpenID provider, brokered by EUDIPLO | Presentation of a credential the wallet already holds |
| Access token issued by | EUDIPLO | Your server | EUDIPLO | EUDIPLO |
| Flows | Pre-authorized code; authorization code, also wallet-initiated | Authorization code offer | Authorization code offer; [wallet-initiated](#wallet-initiated-requests) if allowed | Authorization code offer; [wallet-initiated](#wallet-initiated-requests) if allowed |
| Claim source | Any ([Claims](claims.md)) | Offer claims or attribute provider (required) | Any; identity is the upstream user | Any; presented claims are passed on |
| Refresh tokens, DPoP, wallet attestation | EUDIPLO | Your server | EUDIPLO | EUDIPLO |
| Issuer URL | `/issuers/{tenant}` | Your `issuer` | `/issuers/{tenant}/chained-as` | `/issuers/{tenant}/authorization-servers/{id}` |

Typical choices: `built-in` when your backend already knows the user and creates pre-authorized offers; `chained` to issue after a login at your identity provider ([cookbook](../cookbooks/issue-after-login.md)); `oid4vp` to issue after a PID presentation ([cookbook](../cookbooks/issue-after-pid.md)); `external` when your OAuth server already issues JWT access tokens and can carry the offer's `issuer_state`.

## Configure entries

```json
{
    "authorizationServers": [
        { "type": "built-in", "id": "issuer-built-in" },
        {
            "type": "oid4vp",
            "id": "pid-login",
            "presentationConfigId": "pid",
            "requireDPoP": true
        }
    ]
}
```

- Every entry needs a unique `id`; `built-in` and `chained-as` are reserved. `label` is shown in the web client; `enabled: false` disables an entry.
- At least one entry is required, at most one `built-in`. Only the first enabled `chained` entry is used; an offer that names another one is refused with `400`. A new tenant starts with `{ "type": "built-in", "id": "issuer-built-in" }`.
- EUDIPLO publishes the issuer URLs of all enabled entries, in order, as `authorization_servers` in the credential issuer metadata.
- An offer selects an entry with `authorization_server`; without it, the first enabled entry is used, for pre-authorized offers the built-in server. If an offered credential configuration [names its authorization servers](credential-configuration.md#limit-the-authorization-servers), the first enabled entry that every offered configuration allows is used, and an offer for which none fits is refused with `400`. When the metadata lists more than one server, the offer tells the wallet which one to use, also for pre-authorized codes; with a single server the offer leaves `authorization_server` out, as OpenID4VCI 1.0 requires. Only the built-in server redeems pre-authorized codes, so a pre-authorized offer that names another entry, or that is created without an enabled built-in server, is refused with `400`. An offer is redeemed only at the server it was created for: every other server that EUDIPLO hosts for the tenant refuses its `issuer_state` with `invalid_request`, and tokens of another external server are not accepted for it. No server accepts the `issuer_state` of a pre-authorized offer. Renaming or removing an entry, or listing another `chained` entry first, therefore invalidates its open offers. An entry that a credential configuration [names](credential-configuration.md#limit-the-authorization-servers) cannot be renamed or removed until that configuration no longer names it. While the built-in server is disabled or missing, its PAR, interactive authorization and token endpoints refuse every request, refresh tokens included.

Entries of the types `built-in`, `chained` and `oid4vp` accept:

| Field | Default | Description |
| --- | --- | --- |
| `token.lifetimeSeconds` | `300` (built-in), `3600` (chained, OID4VP) | Access token lifetime, minimum 60. |
| `token.signingKeyId` | The tenant's [authorization server key chain](../trust/keys-and-certificates.md#authorization-server-key-chain) | Key chain with usage type `authorizationServer` that signs the entry's access tokens and is published in its JWKS. Saving a configuration that names a key chain of another usage type answers `400`. |
| `token.refreshTokenEnabled` | `true` | See [Refresh tokens](#refresh-tokens). |
| `token.refreshTokenExpiresInSeconds` | `2592000` (30 days) | Minimum 60. |
| `token.refreshTokenClaims` | `session` | Where a refresh gets the claims: `session` from the issuance session, `token` from the refresh token. `token` needs refresh tokens: saving it with `refreshTokenEnabled: false` answers `400`. See [Refresh tokens that carry the claims](#refresh-tokens-that-carry-the-claims); to choose a mode, see [Claims of a refreshed batch](claims.md#claims-of-a-refreshed-batch). |
| `requireDPoP` | `false` | See [DPoP](#dpop). |
| `walletInitiatedRedirectUris` | none | `chained` and `oid4vp` only: redirect URIs of wallets that may start without an offer. See [Wallet-initiated requests](#wallet-initiated-requests). The built-in server accepts them from any redirect URI, except for configurations with `iaeActions`. |
| `walletAttestationRequired`, `walletProviderTrustLists`, `walletAttestationStatusCheckMode` | Issuance configuration values | Wallet attestation at PAR and token endpoints; see [Wallet and key attestation](../trust/attestation.md). |

## Built-in

EUDIPLO's own authorization server at `/issuers/{tenant}/authorize/*` (`par`, `authorize`, `token`, `interactive`), with metadata at `/.well-known/oauth-authorization-server/issuers/{tenant}`. It redeems pre-authorized codes and issues authorization codes without a login step. Wallets may also start an authorization code flow without an offer; they then select credentials with `authorization_details` or by [`scope`](../concepts/issuance.md#requests-by-scope); a request that names no configuration is refused with `invalid_scope`. Configurations with `iaeActions` are authorized only at `interactive`; `par` refuses them with `invalid_request` ([Interactive authorization](interactive-authorization.md)). The access token's `sub` is the issuance session ID. While the built-in server is enabled, any wallet that reaches the issuer URL can therefore get every enabled configuration that has no `iaeActions`, that no issuance policy limits and that does not [name other authorization servers](credential-configuration.md#limit-the-authorization-servers), with claims from its static defaults or its attribute provider; offers do not prevent this. To keep a configuration out of this flow, [name the authorization servers that may authorize it](credential-configuration.md#limit-the-authorization-servers) (`authorizationServers`) without the built-in one, give it `iaeActions`, require a presentation with an [issuance policy](issuance-policies.md) (`requiredPresentationConfigId`), let its attribute provider answer without claims for sessions it did not expect, or issue it only through a server that authenticates the user.

## External

Use your own OAuth 2.0 authorization server. EUDIPLO validates its access tokens and maps them to the offer's issuance session.

```json
{
    "type": "external",
    "id": "corporate-idp",
    "issuer": "https://auth.example.com/realms/corp",
    "sessionBinding": { "method": "access_token_claim", "claim": "issuer_state" }
}
```

Requirements for your server:

1. It publishes OAuth authorization server or OpenID Connect discovery metadata for `issuer`, including `jwks_uri`.
2. It issues JWT access tokens (`typ: at+jwt`) with `iss`, `sub`, `aud`, `exp`, `iat` and `jti`. `aud` must contain `{PUBLIC_URL}/issuers/{tenant}`.
3. It copies the offer's `issuer_state` unchanged into the top-level access token claim named in `sessionBinding.claim`. Since 10.0 the `issuer_state` is a random value of the offer, not the EUDIPLO session ID, and EUDIPLO does not accept the session ID in that claim. Without `sessionBinding`, EUDIPLO refuses every token of the server. The Web Client calls this setting **Session binding claim** and fills in `issuer_state` for a new external server.
4. Its metadata, `jwks_uri` and any `introspection_endpoint` are HTTPS URLs on public addresses, as the [outbound URL policy](../concepts/security-model.md#https-and-tls) requires. For a server on a private address, list it in [`OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS`](../operate/outbound-requests.md#services-in-your-network); for one on HTTP, set `OUTBOUND_URL_ALLOW_HTTP`.

Every token must point to the session of an offer that was created for this authorization server; EUDIPLO never creates a session from an external token. The first credential request for a configuration the token is authorized for redeems the offer: EUDIPLO binds the token's `iss` and `sub` to the session. This needs an `active` session whose offer has not [expired](credential-offers.md#lifetime-and-expiry). Afterwards:

- Only tokens with the same `iss` and `sub` are accepted for the session. Tokens of anyone else answer `credential_request_denied`, also if they carry the right `issuer_state`.
- That user can request further credentials, for example another configuration of the offer, the next batch, or a new batch with a refreshed token, also after the offer's expiry and after the wallet's [notification](notifications.md) finished the session. This ends when your server issues no more tokens, or when [data retention](../operate/data-retention.md) removes the claims of the session, 24 hours after its creation by default (`SESSION_TTL`). [Revoking](revocation.md) credentials does not end it: revoke the user's tokens at your server as well.
- The offer counts as redeemed and can no longer be [cancelled](../concepts/sessions.md#cancelling-an-offer), even if that first request failed later, for example because the attribute provider did not answer.

The claims must come from the offer or an attribute provider, see [Claims](claims.md#external-authorization-servers-need-a-dynamic-source). External entries do not accept `token`, `requireDPoP` or wallet attestation settings; your server handles those.

A token gets only the credential configurations it is authorized for:

- With `authorization_details`, those the token names. Your server decides which ones it grants; EUDIPLO does not compare them with the offer.
- Without `authorization_details`, or with an empty list, those the offer names. EUDIPLO does not evaluate the token's `scope`.

A request for the `credential_configuration_id` of another configuration answers `invalid_credential_request`.

An offer selects the external server by its `id` in `authorization_server`, or by default if it is the first enabled entry that the offered configurations [allow](credential-configuration.md#limit-the-authorization-servers). If several enabled entries have the same `issuer`, EUDIPLO uses the first, also for its `sessionBinding`.

## Chained

EUDIPLO acts as the authorization server towards the wallet and delegates the login to an upstream OpenID provider, such as Keycloak. The upstream provider needs no EUDIPLO-specific changes.

```json
{
    "type": "chained",
    "id": "keycloak-login",
    "upstream": {
        "issuer": "https://keycloak.example.com/realms/eudiplo",
        "clientId": "eudiplo-chained-as",
        "clientSecret": "change-me",
        "scopes": ["openid", "profile", "email"]
    },
    "requireDPoP": true
}
```

- Register `{PUBLIC_URL}/issuers/{tenant}/chained-as/callback` as redirect URI of the upstream client.
- EUDIPLO uses OpenID Connect discovery, the authorization code flow with PKCE (`S256`), and sends `client_id` and `client_secret` in the token request body. Omit `clientSecret` for a public client. `scopes` defaults to `["openid"]`. `clientSecret` can also name a [secret of the tenant](../operate/secrets.md#use-a-secret-in-a-field) as `{ "secretRef": "<id>" }`, which is how it uses the tenant's own variables and Vault secrets, or be a [secret reference](../operate/secret-references.md) to an operator secret that a `bound` grant gives the tenant ([outbound fields](../operate/secret-references.md#outbound-fields)); both are read when the code is exchanged. The API returns a literal `clientSecret` as `<redacted>` (a reference as written); sending `<redacted>` back keeps the stored secret of the server with the same `id`, unless `upstream.issuer` changes, which needs the secret again.
- EUDIPLO fetches the discovery document and the signing keys (`jwks_uri`) and calls the token endpoint under the [outbound URL policy](../concepts/security-model.md#https-and-tls): all three need HTTPS on a public address unless `OUTBOUND_URL_ALLOW_HTTP` is set or [`OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS`](../operate/outbound-requests.md#services-in-your-network) lists the server, and the token endpoint must answer without a redirect. Each of these requests, and those for the metadata, keys and token introspection of an external authorization server, must finish within 10 seconds, body included; a redirect from the introspection endpoint fails the check.
- Attribute providers receive the upstream user as `identity`: `iss` and `sub` of the upstream ID token and the ID token claims merged over the upstream access token claims, both only from [verified tokens](#checks-of-the-upstream-sign-in). EUDIPLO keeps these claims, encrypted, at most until the claims of the session are removed ([Data Retention](../operate/data-retention.md#retention-categories)), or until they are sealed into a refresh token.
- If several people log in with the same offer, the first one whose wallet redeems its code gets the credentials, with their own `identity`.
- EUDIPLO's access token contains `issuer_state`, `client_id`, `upstream_iss`, `upstream_sub` and `authorization_server_id`, `authorization_server_upstream` and `authorization_server_upstream_client` (the `id` of the entry whose upstream login the token comes from, and its `upstream.issuer` and `upstream.clientId` at that login, all kept by a refresh); its `sub` is the wallet's `client_id`. Its `issuer_state` claim holds the EUDIPLO session ID, not the `issuer_state` of the offer.
- Endpoints: `/issuers/{tenant}/chained-as/{par,authorize,callback,token}`, metadata at `/.well-known/oauth-authorization-server/issuers/{tenant}/chained-as`, keys at `/.well-known/jwks.json/issuers/{tenant}/chained-as`.

### Checks of the upstream sign-in

EUDIPLO uses the upstream sign-in only if all of this holds (OpenID Connect Core 1.0, Section 3.1.3.7, and OpenID Connect Discovery 1.0, Section 4.3):

- `issuer` in the discovery document and `iss` in the ID token are identical to `upstream.issuer`, a trailing slash included. The provider must therefore serve the document under the issuer it names: for Microsoft Entra ID, use the issuer of one directory, `https://login.microsoftonline.com/<directory ID>/v2.0`, not `common` or `organizations`.
- The token response has an ID token, so `scopes` must include `openid`.
- The ID token is signed with a key at the document's `jwks_uri`, using an RSA, ECDSA or EdDSA algorithm (`RS*`, `PS*`, `ES*`, `EdDSA`). `none` and algorithms keyed with the client secret, such as `HS256`, are not accepted, nor are encrypted ID tokens. If several of the published keys fit the algorithm, the ID token must name the `kid` of one of them.
- `aud` contains `upstream.clientId`, and `azp`, if present, equals it. An ID token with several audiences needs `azp`.
- `exp` has not passed, with the clock tolerance `CRYPTO_TOLERANCE`; `iat` and `sub` are present.
- `nonce` is the one EUDIPLO sent for this sign-in.

Otherwise the authorization ends: the wallet is redirected with `server_error`, and the reason is in the server log and, when it is enabled, in the [session log](../reference/session-outcome.md#session-logs) (`Sign-in at the upstream provider failed: …`).

The claims of the upstream access token are added only if it is a JWT that passes the same check of signature, issuer and `exp`, names the `sub` of the ID token, and carries no `azp` or `client_id` of another client. Otherwise the sign-in continues with the ID token claims alone. For a JWT, the same logs then say why; an opaque token adds nothing. Keycloak's access tokens pass. Microsoft Entra ID issues access tokens for Microsoft Graph that only Graph can verify, so configure the claims you need for the ID token.

EUDIPLO keeps the signing keys for up to 10 minutes and fetches them again when a token names an unknown key, at most every 30 seconds. If the provider gives every key its own `kid`, sign-ins continue after a key rotation without a change in EUDIPLO. Without that, a new key that replaces the old one can cause refused sign-ins for up to 10 minutes. If the provider publishes several keys for the token's algorithm that the `kid` does not tell apart, sign-ins are refused for as long as it does.

### Start a chained flow

Start chained flows from an authorization code offer; the wallet must send the offer's `issuer_state` in its pushed authorization request, unless the entry allows [wallet-initiated requests](#wallet-initiated-requests).

## OID4VP

The wallet authorizes by presenting a credential, for example a PID, that matches a [presentation configuration](../presentation/configure-verification.md).

```json
{ "type": "oid4vp", "id": "pid-login", "presentationConfigId": "pid", "requireDPoP": true }
```

1. The wallet sends a pushed authorization request to `/issuers/{tenant}/authorization-servers/{id}/par` and opens `…/authorize`. This returns a page with an **Open wallet** link to the presentation request.
2. After a successful presentation, the wallet opens `…/vp-callback` with the presentation's `response_code`. EUDIPLO redirects with an authorization code and issues tokens at `…/token`. The token request redeems the offer and stores the verified claims of this presentation on the issuance session. If the presentation failed or expired, the callback redirects with an error instead. Since 10.0, a callback without the matching `response_code` while the presentation is still open or has completed answers HTTP `400` and leaves the authorization pending: its `cas` parameter is the presentation session ID, which `GET /api/session` lists.
3. Attribute providers receive the presented claims in `credentials`, see the [Attribute provider API](../reference/attribute-provider-api.md).

Metadata is at `/.well-known/oauth-authorization-server/issuers/{tenant}/authorization-servers/{id}`. Like chained flows, OID4VP flows start from an authorization code offer unless the entry allows [wallet-initiated requests](#wallet-initiated-requests). `immediateWalletRedirect` is accepted but has no effect.

The VP-backed chained server (`chained-as-vp`) was removed in 9.0; use the `oid4vp` type. See the [upgrade guide](../upgrade/8.x-to-9.0.md).

## Wallet-initiated requests

By default, the `chained` and `oid4vp` servers refuse a pushed authorization request without `issuer_state` with `invalid_request`: only a credential offer starts a flow. List the redirect URIs of the wallets that may start without an offer in `walletInitiatedRedirectUris`:

```json
{
    "type": "oid4vp",
    "id": "pid-login",
    "presentationConfigId": "pid",
    "walletInitiatedRedirectUris": ["https://wallet.example/callback"]
}
```

Each entry is an absolute URI without a fragment (at most 100). The `redirect_uri` of the request must equal one of them exactly; any other is refused with `invalid_request`. This is required because anyone can push such a request: without the list, an attacker could send a user an authorization link with an address of their own and receive the credential of that user. List only addresses that lead to a wallet you trust. Requests that redeem an offer are not limited by the list.

The pushed authorization request then creates the issuance session, and the flow continues as with an offer. The wallet selects credentials with `authorization_details` or by [`scope`](../concepts/issuance.md#requests-by-scope); a request that names no configuration is refused with `invalid_scope`. There are no offer claims, so the claims come from the [attribute provider](attribute-provider.md), which receives the upstream identity or the presented claims, from [claim sources](authentic-sources.md) or from static defaults.

A request belongs to the server that accepted it: the `request_uri`, the authorization code and the refresh token are refused at every other chained or OID4VP server of the tenant, so each server's list only opens that server. Such an issuance has no [notification webhook](../reference/webhooks.md), because the offer names the webhook endpoint; follow it with the [session API](../concepts/sessions.md) instead.

:::caution[Who can get credentials]
Every user of these wallets who passes the server's login or presentation can then get every enabled configuration that no issuance policy limits and that does not [name other authorization servers](credential-configuration.md#limit-the-authorization-servers). Set `authorizationServers` on the configurations that only another server may authorize, let the attribute provider decide who may get which credential, or limit configurations with an [issuance policy](issuance-policies.md).
:::

## Refresh tokens

The built-in, chained and OID4VP servers share one policy (9.0). Which `refreshTokenClaims` mode fits your credentials is explained in [Claims of a refreshed batch](claims.md#claims-of-a-refreshed-batch).

- Refresh tokens are enabled by default and valid for 30 days (`token.refreshTokenEnabled`, `token.refreshTokenExpiresInSeconds`).
- A refresh token never lives unbounded. Tokens stored without an expiry by older versions expire 30 days (or the configured lifetime) after their session was created.
- Refreshing keeps the original expiry. Chained and OID4VP servers rotate the refresh token; the built-in server keeps the original one.
- With `refreshTokenEnabled: false`, the token endpoint answers `unsupported_grant_type` and the metadata omits the `refresh_token` grant.

With `refreshTokenClaims: "session"` (the default), refresh only helps within the session retention time (`SESSION_TTL`, 24 hours by default, or the tenant's session settings): after it, the session is deleted or, when it is kept (as an issuance record, with `cleanupMode: "anonymize"`, or until a longer evidence period ends), its claims are cleared, on the built-in server with its refresh token ([Data Retention](../operate/data-retention.md)). A session under legal hold keeps its claims, and its refresh token keeps working. A refresh asks the claim sources of the session again, so it issues current values. Once a credential issued in the session is revoked, a refresh answers `invalid_grant`, and while one is suspended; see [Revoke or suspend](revocation.md#2-revoke-or-suspend). The chained and OID4VP servers keep their refresh token on their own authorization session; once the claims of its issuance session are due for removal (older than the retention time and under no legal hold) or cleared, a refresh answers `invalid_grant` and the refresh token is dropped, so a new batch never gets the claim sources or defaults of the configuration in place of the offer's claims. The built-in server's refresh token stops working when the retention job clears it with the claims. Once retention has deleted the issuance session, the token endpoint still accepts the refresh, and the credential request fails because the session no longer exists. Expired chained and OID4VP authorization sessions are removed every `SESSION_TIDY_UP_INTERVAL`.

### Refresh tokens that carry the claims

With `token.refreshTokenClaims: "token"`, the refresh token itself carries the claims, so a wallet can fetch a new batch after the issuance session is gone. Use it when you keep session data only briefly but want wallets to renew their batches without the user signing in again (ARF ISSU_42, ISSU_65).

- **Claims are resolved at the token request.** The token endpoint resolves the claims of every credential configuration the access token grants, from inline offer claims, the [attribute provider](attribute-provider.md) or [claim sources](authentic-sources.md), and applies the subject-binding rule. The first batch is issued from these claims too; the credential endpoint does not ask the sources again.
- **The claims are encrypted into the refresh token.** The token is a JWE (`dir`, `A256GCM`) under a key derived from the [key for data at rest](../operate/encryption-keys.md); the wallet can neither read nor change it. It also carries what a refresh needs and holds no personal data of its own: the client ID, the DPoP key binding, the configurations, the offer's `reference`, webhook endpoint (if it is [marked as used by offers](../reference/webhooks.md#who-may-change-an-endpoint) and not [recorded for the presentation side alone](../reference/webhooks.md#sides-recorded-on-the-endpoint)) and credential lifetimes, the [`valid_until`](attribute-provider.md#validity-from-the-attribute-provider) of the claims, the completed presentation configurations and the expiry. The built-in server also seals the wallet instance key binding and the status entries of the wallet attestation.
- **A refresh issues the same claims.** It creates a new issuance session with the sealed claims, which the new access token names. The session names the webhook endpoint the token carries unless that endpoint is by now recorded for the presentation side alone, and records the issuance side on an endpoint without one ([sides recorded on the endpoint](../reference/webhooks.md#sides-recorded-on-the-endpoint)). Its claims are removed a minute after that access token has expired (`token.lifetimeSeconds`, five minutes on the built-in server, one hour on the chained and OID4VP servers by default), checked every minute, whatever the claims retention; a legal hold on the session keeps them. A credential request for a session whose sealed claims were removed is refused with `credential_request_denied`, never served from the configuration's claim sources; the wallet refreshes again. The session itself is then retained and deleted like any other. Attribute providers and claim sources are not asked again, and the [subject-binding rule](attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) is not applied again: it was applied at the first token request. A changed attribute reaches the wallet only with a new issuance. With the built-in server, credentials of a refresh follow the wallet attestation the refresh presents, else the one of the first token request.
- **EUDIPLO keeps no claims for the token.** The built-in server records the grant (tenant, expiry, the hash of the current token ID) in `refresh_grant`, and deletes it once expired; the renewal session is created only when the refresh request passes every check. The chained and OID4VP servers keep their authorization session as before; the chained server drops the upstream identity once the claims are sealed.
- **Revoking credentials stops their grant.** Every issuance session of a grant, the first one and each one a refresh created, records the grant (`refreshGrantId`), and so does every status entry issued in it. Before a refresh, EUDIPLO reads the current status of all credentials of the grant: once one is revoked, the refresh is refused with `invalid_grant` for good; while one is suspended, until it is reinstated. This applies to `POST /api/session/revoke`, `POST /api/session/revoke-by-reference`, [bulk revocation](revocation.md#revoke-in-bulk) and the revocation of the wallet unit, also after session retention deleted the sessions. Revocations EUDIPLO makes because a credential was renewed (`activeCredentials`) or its disclosure policy changed do not stop the grant, nor the refresh token of a session with `refreshTokenClaims: "session"`, unless the credential was suspended before; a [reconcile after a restore](../operate/database.md#reconcile-status-lists-after-a-restore) that re-applies them does. Revoking a credential that EUDIPLO already revoked for a renewal changes nothing, so revoke the grant's latest credentials, revoke by reference, or stop the grant below. Credentials without a status cannot stop it this way.
- **Stop a single grant.** `POST /api/session/{id}/revoke-refresh` (roles `credentials:status` or `issuance:manage`) with any issuance session of the grant stops it on the built-in, chained and OID4VP servers alike: the built-in server deletes the grant record, the chained and OID4VP servers drop the refresh token of their authorization session. Credentials already issued keep their status; revoke them with `POST /api/session/revoke`. The action is recorded in the audit log as `refresh_grant_revoked`. Stopping it again changes nothing. In the web client, use **Stop refresh grant** on the session page ([details](revocation.md#2-revoke-or-suspend)). Deleting a session, by API or by retention, does not stop its grant.
- **Turning it off stops all tokens.** With `session` again, a sealed refresh token is refused with `invalid_grant`; with refresh tokens disabled, with `unsupported_grant_type`. Changing the key for data at rest invalidates all sealed refresh tokens as well.
- **Limits.** When a claim source defers, holds the request for review or cannot supply the claims, the subject-binding rule refuses them, or the sealed token would be longer than 64 KiB (for example with large images), the token response has no refresh token; the credential endpoint then resolves the claims again and reports the reason. A granted credential configuration that [requires approval](deferred-issuance.md#approve-before-issuance) gets no refresh token either, because every new batch would wait for an approver again; its credential request waits for approval as usual. A sealed refresh token handed out before its configuration got `approval` is refused with `invalid_grant` while the configuration has `approval`; the wallet goes through issuance again.

## DPoP

Two settings control DPoP ([RFC 9449](https://www.rfc-editor.org/rfc/rfc9449)):

| Setting | Default | Enforced at |
| --- | --- | --- |
| Issuance `dPopRequired` | `true` | Built-in token endpoint (all grants) and the credential, deferred credential and notification endpoints. When `true`, these endpoints accept only `DPoP` tokens, no `Bearer`. |
| Per server `requireDPoP` | `false` | Built-in: PAR must carry a DPoP proof or `dpop_jkt`. Chained and OID4VP: PAR and token requests must carry a proof. |

Because `dPopRequired` applies at the credential endpoint for every server, set `requireDPoP: true` on chained and OID4VP servers while `dPopRequired` is `true`; otherwise they may issue `Bearer` tokens that the credential endpoint rejects. A key bound at PAR must sign the proofs at the token and refresh requests. Only a session bound to a wallet attestation instance key may refresh with another DPoP key at the built-in server ([Security model](../concepts/security-model.md)). Since 9.0, EUDIPLO verifies every proof: algorithm `ES256`, `ES384` or `ES512`, at most 5 minutes old, `jti` used once, no private key material. Failures answer `invalid_dpop_proof`.

## PKCE, PAR and authorization codes

- **PKCE:** every authorization code requires `S256`, at the built-in, chained, OID4VP and interactive endpoints and on the upstream leg. A missing `code_challenge` or another method answers `invalid_request`.
- **PAR:** the built-in server requires pushed authorization requests with `client_id` and `redirect_uri` (9.0). Its `request_uri` is single use and valid for 60 seconds, its authorization codes for 60 seconds. Chained and OID4VP servers use 600 and 300 seconds.
- **Request parameters:** the PAR and authorization endpoints of the built-in server, and the PAR, authorization and token endpoints of chained and OID4VP servers, ignore parameters they do not recognize, as OID4VCI 1.0 section 5.1.3 requires.
    - **Built-in (PAR and authorization endpoints):** the PAR endpoint stores the OpenID Connect parameters `nonce`, `display`, `prompt`, `max_age`, `ui_locales`, `claims_locales`, `id_token_hint`, `login_hint`, `acr_values` and `response_mode` with the session but nothing acts on them: `prompt=login` forces no new login and `response_mode` does not change the redirect. Invalid values answer `400`: a `max_age` that is not a non-negative integer, an `id_token_hint` over 8192 characters or another of these parameters over 2048. A `client_secret` is dropped, never checked or stored.
    - **Built-in (token endpoint):** a `grant_type` it does not know answers `400` `unsupported_grant_type`, a missing `grant_type` or a missing parameter of the grant `400` `invalid_request`, a `DPoP` header that is not a JWT `400` `invalid_dpop_proof`, and malformed client attestation headers `401` `invalid_client`.
    - **Chained and OID4VP (PAR, authorization and token endpoints):** a PAR request without `response_type`, `client_id` or `redirect_uri`, an authorization request without `client_id` or `request_uri`, a token request without `grant_type`, and a known parameter that is not a string answer `400` `invalid_request`, with `errors` naming each parameter. `authorization_details` is a JSON array, form-encoded as a JSON string; a malformed one answers `invalid_authorization_details`. Their PAR and token endpoints answer errors as HTTP `400` with `error` and `error_description` (RFC 9126 Section 2.3, RFC 6749 Section 5.2). A `response_type` other than `code` answers `unsupported_response_type`, an `issuer_state` that names no open offer `invalid_request`, a missing DPoP proof where `requireDPoP` is set `invalid_dpop_proof`, a `grant_type` other than `authorization_code` or `refresh_token` `unsupported_grant_type`, a token request without `code` (or `refresh_token`, for that grant) or without `code_verifier` `invalid_request`. An unknown, used or expired authorization code or refresh token, a `redirect_uri` in an authorization code request other than the one of the PAR request, a `client_id` other than the one of the PAR request and a wrong `code_verifier` answer `invalid_grant`. Only a rejected wallet attestation at the token endpoint answers HTTP `401` `invalid_client`.
- **Grant binding (9.0):** a pre-authorized code is redeemable only with the `pre-authorized_code` grant, every other code only with `authorization_code`; otherwise the answer is `invalid_grant`. Codes are single use, and so is the offer: once one code of an offer is redeemed, its other codes answer `invalid_grant` ([Single use](credential-offers.md#single-use)). Codes are bound to the client of the PAR request and, if sent, to its `redirect_uri`.
