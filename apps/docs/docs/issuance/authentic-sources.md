---
title: Claim sources and authentic sources
sidebar_label: Authentic sources
description: Per-claim source rules with freshness, deferral and evidence, and the ETSI TS 119 478 connector for authentic sources.
---

# Claim sources and authentic sources

A credential configuration can take each claim from its own sources: per claim, it names the sources that may supply it, in order, how old a value may be, and what happens when no source answers. Each source call is recorded in the [event register](../reference/event-register.md), without claim values, so an auditor can follow in one [tenant export](../reference/tenant-export.md) which source supplied each attribute.

**Prerequisites:** the sources: [attribute providers](attribute-provider.md) of the tenant, or authentic sources that implement the HTTP / OAuth authentic source interface of ETSI TS 119 478 (clause 6.1), the interface Annex IV of Commission Implementing Regulation (EU) 2025/1569 refers to.

Without rules, a configuration works as before: its claims come from the offer, or from the one attribute provider that `attributeProviderId` names.

## 1. Name the sources of each claim

Add `claimSources` to the [credential configuration](credential-configuration.md). It cannot be combined with `attributeProviderId`: name that provider as a source of the claims it supplies.

```json
{
    "id": "residence",
    "claimSources": {
        "claims": [
            {
                "path": ["address"],
                "sources": [
                    { "type": "attributeProvider", "id": "case-system" },
                    { "type": "attributeProvider", "id": "registry-mirror" }
                ],
                "maxAgeSeconds": 2592000,
                "onMissing": "defer"
            },
            {
                "path": ["nickname"],
                "sources": [{ "type": "attributeProvider", "id": "case-system" }],
                "onMissing": "omit"
            }
        ],
        "deferInterval": 3600
    }
}
```

| Field | Meaning |
| --- | --- |
| `claims[].path` | Claim path as in `fields[].path`, object keys only. |
| `claims[].sources` | Permitted sources, tried in order: `{ "type": "attributeProvider", "id": "<attribute provider ID>" }` or `{ "type": "etsi-119478", "id": "<authentic source ID>" }` (see [Authentic sources](#2-add-an-authentic-source)). |
| `claims[].maxAgeSeconds` | A value older than this is not used, measured from the time the source says it retrieved the data. |
| `claims[].onMissing` | `fail` (default): the credential request fails with `credential_request_denied`, naming the claims. `defer`: the wallet gets a [deferred](deferred-issuance.md) transaction. `omit`: the credential is issued without the claim. |
| `claims[].verify` | Check the claim at an authentic source with I2 Verify, whichever source supplied it: `source` (authentic source ID), `attributeIdentifier` (URI), `onUnverified` (`fail` or `defer`; default `fail`), `useAuthenticSourceValue` (default `true`: on `MatchWithVariation`, issue the authentic source's value). The claim value must be a JSON object that follows the attribute's schema in the catalogue of attributes; any other value is not sent and counts as unverified. |
| `deferInterval` | Polling interval in seconds suggested to the wallet when a rule defers; default 5. |

When the wallet requests the credential, EUDIPLO:

1. calls each source at most once, with the [attribute provider request](../reference/attribute-provider-api.md) it sends today,
2. per claim, takes the value of the first permitted source that supplies one that is recent enough. A source that errors, times out, is blocked by the outbound URL policy or answers with a malformed `valid_until` counts as unavailable, and the next one is tried; an attribute provider's deferred answer counts as no value,
3. applies `onMissing` to every claim no source supplied: one `fail` fails the request, otherwise one `defer` defers it. When a holder binding holds the person for review, the request is deferred for review instead, whatever the claims; the review supplies them,
4. issues the claims over the `defaultValue`s of the configuration's fields. Claims without a rule keep their default; a rule's claim is never taken from the default.

An authentic source counts as unavailable, like a source that errors, when the session has no valid authorization there: the person did not complete the [authorization step](#authorization-step), or the token expired. For a `verify` rule, the claim then counts as unverified.

Claims a source returns that its rules do not ask it for are ignored. An offer that supplies claims or a claim source of its own (`credentialClaims`) replaces the rules for its session. The [subject-binding check](attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) compares the merged claims; with a subject-binding rule, every attribute provider whose value is issued must carry `session` in its answer.

### How old a value is

An attribute provider can say when it retrieved the data with `retrieved_at`, an RFC 3339 date-time, next to the claims ([Attribute provider API](../reference/attribute-provider-api.md#response)). Without it, the data counts as retrieved when the answer arrived. A `retrieved_at` that is not an RFC 3339 date-time makes every value of that answer too old for a rule with `maxAgeSeconds`. So does a `retrieved_at` more than 60 seconds in the future: it is not believed, because it would otherwise pass any maximum age.

## 2. Add an authentic source

An authentic source is described once, in `authenticSources` of the [issuance configuration](issuance-configuration.md) (`IssuanceConfig` format v9). Claim source rules and the authorization step name it by `id`.

```json
{
    "authenticSources": [
        {
            "type": "etsi-119478",
            "id": "civil-registry",
            "label": "Civil registry",
            "issuer": "https://as.registry.example",
            "authorizationEndpoint": "https://as.registry.example/authorize",
            "tokenEndpoint": "https://as.registry.example/token",
            "pushedAuthorizationRequestEndpoint": "https://as.registry.example/par",
            "jwksUri": "https://as.registry.example/jwks",
            "retrieveEndpoint": "https://asip.registry.example/retrieve",
            "verifyEndpoint": "https://asip.registry.example/verify",
            "clientId": "eudiplo-issuer",
            "keyChainId": "authentic-source-client",
            "sendCertificate": true,
            "holderBinding": {
                "credentialQueryId": "pid",
                "fields": [
                    { "presented": ["family_name"], "source": ["family_name"], "normalize": ["case"] },
                    { "presented": ["birthdate"], "source": ["birthdate"], "normalize": ["date"] }
                ]
            },
            "attributes": [
                { "path": ["address", "locality"], "attributeIdentifier": "urn:example:attribute:locality", "member": "value" }
            ]
        }
    ]
}
```

| Field | Meaning |
| --- | --- |
| `issuer`, `authorizationEndpoint`, `tokenEndpoint` | The authorization server of the authentic source interface provider (ASIP). |
| `pushedAuthorizationRequestEndpoint` | When set, the authorization request is pushed (RFC 9126) and the browser carries only its `request_uri`. |
| `jwksUri` | Keys of the authorization server, to verify the ID token. Required for a holder binding from the ID token. |
| `assertionAudience` | `aud` of the client assertion: `issuer` (default) or `token_endpoint`. |
| `requireIssParameter` | Refuse a callback without `iss` (RFC 9207). A callback whose `iss` differs from `issuer` is always refused. |
| `retrieveEndpoint`, `verifyEndpoint` | I3 Retrieve and I2 Verify of the ASIP. At least one. |
| `clientId` | EUDIPLO's client ID at the authorization server. |
| `keyChainId` | Key chain of the tenant with usage type `access` whose key signs the `private_key_jwt` client assertions, through its [KMS provider](../operate/kms.md). Register its public key (or certificate) at the authorization server. While the issuance configuration names it, the key chain cannot be deleted. |
| `sendCertificate` | Put the key chain's certificate chain, the access certificate, into the client assertion as `x5c`. |
| `scope` | Default `verify retrieve`; `openid` is added for a holder binding from the ID token. |
| `holderBinding` | Required: a subject-binding rule. See [Holder binding](#holder-binding). |
| `attributes` | Claim path and attribute identifier (a URI) pairs that I3 Retrieve supplies. `member` names the member of the `attributeValue` object that holds the claim value; without it, the claim is the whole object. |

`keyChainId` takes only a key chain with usage type `access`, so that a key that signs credentials, status lists, trust lists or access tokens never signs a client assertion for another server:

- Saving an issuance configuration that names a key chain of another usage type, or one that does not exist, answers `400`.
- A configuration bundle or config folder reports `KEY_CHAIN_USAGE_MISMATCH` for another usage type and `MISSING_RESOURCE_REFERENCE` for a missing key chain, and is not applied.
- A value of another usage type that the stored configuration already has for the same source does not block saving or importing (the plan shows a warning), but EUDIPLO signs nothing with it: the authorization step fails, and the backend log names the key chain.

There are no secrets to store: the client authenticates with the key chain's key, never a client secret. Every request to the authorization server, the JWKS and the ASIP follows the [outbound URL policy](../concepts/security-model.md#https-and-tls), with a 10-second limit and a 1 MiB answer limit. Mutual TLS, ISO 15000 messaging and signatures on Annex IV results are not supported.

## Authorization step

The person authorizes EUDIPLO at the authentic source during [interactive authorization](interactive-authorization.md), as a step of the credential configuration:

```json
{
    "iaeActions": [
        { "type": "openid4vp_presentation", "presentationConfigId": "pid" },
        { "type": "authentic_source_authorization", "authenticSourceId": "civil-registry" }
    ]
}
```

1. The wallet receives a `redirect_to_web` interaction with a `request_uri` and opens it in a browser at the authorization endpoint, `GET /issuers/{tenant}/authorize?client_id=…&request_uri=…`. `client_id` must be the one of the wallet's interactive authorization request; otherwise the step does not start and the `request_uri` stays usable. The `request_uri` works once.
2. EUDIPLO sends the browser to the authorization server of the authentic source: authorization code flow with PKCE (S256), a fresh `state` and `nonce`, through PAR when configured. It sets an HttpOnly cookie for its callback path that binds the authorization to this browser.
3. The person signs in there. The authorization server redirects to `{PUBLIC_URL}/issuers/{tenant}/authorize/authentic-sources/callback`; register this redirect URI.
4. EUDIPLO accepts the callback once, only with the cookie of the browser that started it, and refuses a callback from another browser, a reused `state` and a wrong `iss`. It exchanges the code with `private_key_jwt` for a DPoP-bound access token (RFC 9449; a Bearer token is refused) and verifies the ID token (signature, `iss`, `aud`, `nonce`). The ID token must be signed with ES256, ES384, ES512, PS256, PS384, PS512, RS256, RS384, RS512 or EdDSA; `none` and HMAC are refused.
5. The token is stored for the issuance session, encrypted, in the database, so it survives a restart and works on every replica. It is deleted with the session and when the session's claims are removed at the end of the [retention period](../operate/data-retention.md).
6. The browser returns to the wallet's `redirect_uri`, with the wallet's `state`, if it sent one, its `auth_session` and `iss`, the issuer identifier of the tenant's built-in authorization server (`{PUBLIC_URL}/issuers/{tenant}`, RFC 9207). EUDIPLO does not follow a `redirect_uri` with the scheme `javascript:`, `data:`, `vbscript:`, `file:`, `blob:` or `about:`, or with `http:` to a host other than `localhost`, `127.0.0.1` or `[::1]`; then, when the `redirect_uri` is not an absolute URL, and when the wallet sent no `redirect_uri`, the browser shows "Authorization completed. You can return to your wallet." The wallet continues the interactive authorization with its `code_verifier`.

   When the authorization fails after the callback named a known authorization (for example, the authentic source refused it or was removed from the issuance configuration, the callback has no `code`, `iss` is wrong, the token request failed, the ID token is invalid, or the interactive authorization expired), the browser returns to the wallet's `redirect_uri` with `error=access_denied` (or `server_error` when the token request failed or the source is no longer configured), the fixed `error_description` "The sign-in at the authentic source did not complete", the wallet's `state`, if it sent one, and `iss`, but no `auth_session`, and the step is not completed. The failure is recorded in the event register; the reason is in the server log and, when enabled, the [session log](../operate/logging.md#session-logs). When there is no `redirect_uri` EUDIPLO can follow, the browser shows an error page with the reason (HTTP 400). A callback that names no known authorization, or comes from another browser, also shows an error page, because EUDIPLO cannot tell which wallet started it.

The step needs an offer of the issuer (`issuer_state`): the token belongs to that session. The management API cannot complete it in place of the person. A failed step is recorded as `authentic_source.authorized` with outcome `failure`.

## Holder binding

Before EUDIPLO uses the token, it checks that the person who signed in at the authentic source is the wallet holder. `holderBinding` is a [subject-binding rule](attribute-provider.md#check-that-the-claims-belong-to-the-presented-person): `source` paths are claims of the verified ID token (`from: "id_token"`, default) or of the access token read as a JWT (`from: "access_token"`, for servers without OpenID Connect), `presented` paths are claims of the credential the wallet presented in an earlier step. It has the same normalisations and actions: by default a match uses the token, a difference refuses the credential request, and a missing claim refuses it as well; `defer` holds the request for review. Every check is recorded as `subject_binding.checked` with stage `authentic_source` and `authenticSourceId`, with keyed digests in place of the values. The check cannot be switched off: `onMismatch` and `onIncomplete` take only `reject` or `defer`. It runs when the wallet requests the credential, so the session must hold a presented credential by then; usually an `openid4vp_presentation` action comes before the `authentic_source_authorization` action. Without one, the check finds no claims and, by default, refuses the credential request.

## Evidence

Every source call is recorded as `claim_source.called`: the source, the interface (`claims` for an attribute provider, `retrieve` or `verify` for an authentic source), when the source retrieved the data, whether it answered, deferred or failed, the claims it supplied, and a keyed digest of its answer. Claim values are not recorded. A failed call is recorded without the error message, which is in the server log and, when enabled, the [session log](../operate/logging.md#session-logs). For an authentic source, the event also names the legal names in its answer (`attestedBy`) and, for I2 Verify, the verification result URI per attribute. The authorization step adds `authentic_source.authorized`, the holder binding `subject_binding.checked`. With claim source rules, `claims` holds the dotted paths of the claims the source supplied or checked. Configurations without rules record the call of their one attribute provider or offer webhook the same way, but `claims` lists only the top-level claim names of the answer. The events are covered by the register's [verification](../concepts/event-register.md), the tenant export, retention and legal holds.
