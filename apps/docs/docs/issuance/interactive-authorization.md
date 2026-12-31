---
title: Interactive authorization (experimental)
sidebar_label: Interactive authorization
---

:::caution[Experimental]
The Interactive Authorization Endpoint (IAE) follows a draft extension of OID4VCI. Its behavior may change in minor releases.
:::

Require the user to complete steps in the wallet, such as presenting a PID or finishing a web form, before EUDIPLO issues the authorization code. The steps run at the built-in authorization server's IAE, `POST /issuers/{tenant}/authorize/interactive`, which the server metadata advertises as `interactive_authorization_endpoint`.

**Prerequisites:** the [built-in authorization server](authorization-servers.md#built-in), a [presentation configuration](../presentation/configure-verification.md) for presentation steps, and a wallet that supports the IAE.

## 1. Configure the actions

Add `iaeActions` to the [credential configuration](credential-configuration.md). The wallet completes them in order:

```json
{
    "id": "citizen",
    "iaeActions": [
        {
            "type": "openid4vp_presentation",
            "label": "Identity verification",
            "presentationConfigId": "pid"
        },
        {
            "type": "redirect_to_web",
            "label": "Registration",
            "url": "https://issuer.example.com/register"
        }
    ]
}
```

| Action | Fields | What the user does |
| --- | --- | --- |
| `openid4vp_presentation` | `presentationConfigId` (required), `label` | Presents credentials matching the presentation configuration. |
| `redirect_to_web` | `url` (required), `label`, `description`, `callbackUrl` | Completes an interaction on your web page. `url`, `description` and `callbackUrl` are stored but not sent to the wallet; you send the user to the page yourself. |
| `authentic_source_authorization` | `authenticSourceId` (required), `label`, `description` | Signs in at an authentic source (ETSI TS 119 478) and authorizes EUDIPLO to verify or retrieve attributes there. The wallet gets a `redirect_to_web` interaction and opens its `request_uri` at the authorization endpoint; only the authentic source's callback completes the step. Needs an authorization code offer ([Authorization step](authentic-sources.md#authorization-step)) and, usually, an `openid4vp_presentation` action before it ([Holder binding](authentic-sources.md#holder-binding)). |

The wallet completes the actions of every credential configuration the access token will cover:

- the configurations the wallet names in `authorization_details` or requests by [`scope`](../concepts/issuance.md#requests-by-scope), or
- every configuration of the offer, if the wallet names none.

EUDIPLO runs the actions of these configurations one after another, in the order of `authorization_details`, then in the order of the offer for those requested by `scope` or not named at all. An action that asks for the same presentation configuration, the same `url` or the same authentic source as an earlier one runs only once, with the first one's `label`. A configuration without actions adds no step, and neither does a configuration of the offer that was deleted since. Only if none of them has actions does EUDIPLO pick one step from the wallet's `interaction_types_supported`: a presentation with the tenant's most recent presentation configuration, otherwise a web step.

The IAE is the only way to these configurations at the built-in server. A pushed authorization request (`POST /issuers/{tenant}/authorize/par`) whose token would cover a configuration with `iaeActions` is refused with `invalid_request` (`Interactive authorization is required for: …`), with or without an offer. The IAE in turn leads to a credential only with the `issuer_state` of an [authorization code offer](#2-create-an-authorization-code-offer): the token endpoint refuses a code from a request without one. So wallets cannot start such an issuance themselves at the built-in server, and a wallet without IAE support cannot get such a configuration with an authorization code of the built-in server. From an offer that also contains configurations without `iaeActions`, it can still request only those, in `authorization_details` or by `scope`.

`iaeActions` have no effect in other flows: a pre-authorized offer, or an [`external`, `chained` or `oid4vp` authorization server](authorization-servers.md), issues the configuration without its steps. If a `chained` or `oid4vp` server allows [wallet-initiated requests](authorization-servers.md#wallet-initiated-requests), a wallet can choose it instead of the built-in one, unless the configuration [names the built-in server as its only authorization server](credential-configuration.md#limit-the-authorization-servers). To issue a credential only after a presentation step, reference an [issuance policy](issuance-policies.md#2-choose-the-rules) with `requiredPresentationConfigId`: it refuses the credential in every flow that did not run the step.

The access token covers the same configurations. Since 11.0, the IAE refuses `authorization_details` it cannot honor with `invalid_authorization_details` (RFC 9396; the reasons are listed under [Errors](#errors)). Before 11.0, EUDIPLO used only the actions of the first entry of `authorization_details`, while the access token covered the whole offer. What changed within 11.x is listed under [Fixes in 11.x](../upgrade/11.x-fixes.md#issuance-authorization_details-are-checked-at-the-authorization-request).

## 2. Create an authorization code offer

Create an offer with `"flow": "authorization_code"` for the built-in server, see [Credential offers](credential-offers.md). The wallet passes the offer's `issuer_state` to the IAE. Since 9.0 it must belong to an offer that can still be redeemed: an authorization code offer that was created for the built-in server and has not been redeemed, expired or finished. If the built-in server is not the first enabled entry of `authorizationServers`, set the offer's `authorization_server` to its `id`; see [Authorization servers](authorization-servers.md#configure-entries). Otherwise the IAE answers `invalid_request`.

## 3. Run the steps

The wallet starts with `client_id`, `interaction_types_supported`, `issuer_state`, `authorization_details` or `scope`, and PKCE. Since 9.0, `code_challenge_method` must be `S256`; `plain` is rejected. EUDIPLO answers with the first step and an `auth_session`, valid for 10 minutes:

```json
{ "status": "require_interaction", "type": "openid4vp_presentation", "auth_session": "…", "openid4vp_request": { "request": "client_id=…&request_uri=…" } }
```

**Presentation step.** The wallet resolves the request, then sends `auth_session` and `openid4vp_response`. Since 9.0, `openid4vp_response` must be the OpenID4VP authorization response as a JSON string, with the encrypted `response` (`direct_post.jwt`). EUDIPLO verifies it like any presentation (decryption, `state`, nonce, audience, DCQL and issuer trust) and answers `access_denied` if it fails. The verified claims are stored on the issuance session when the code is issued after the last step, and sent to attribute providers in `credentials` ([Attribute provider API](../reference/attribute-provider-api.md)); of several presentation steps, those of the last one. Another authorization of the same offer does not get them. Each presentation step creates a presentation session of its own; since 10.0 its ID, which `GET /api/session` lists, is not the `auth_session`, so it cannot continue the authorization.

**Web step.** EUDIPLO answers with `"type": "redirect_to_web"`. When the user has finished on your page, your backend marks the step as done:

```bash
curl -X POST "$EUDIPLO_URL/issuers/membership-demo/authorize/interactive/complete-web-auth/$AUTH_SESSION" \
  -H "Authorization: Bearer $TOKEN"
```

Since 9.0 this call requires a management token with the `issuance:offer` role of the same tenant (`401` without a token, `403` for another tenant). It has no body and answers `{"success": true}`. EUDIPLO cannot see who finishes the step on your page, so check there that it is the person the session belongs to before you call it, for example by comparing their sign-in with the credential the wallet presented in an earlier step. During the web step its claims are on the presentation session of that step (`presentationSessionId` of the `presentation.verified` event in the [event register](../concepts/event-register.md)), not yet on the issuance session. The call answers `{"error": "not_found"}`, also with HTTP 200, for an unknown or already completed `auth_session`, one whose current step is not a web step, or one for a credential configuration outside the client's [`allowedIssuanceConfigs`](../operate/tenants-and-access.md). An `authentic_source_authorization` step cannot be completed this way; only the authentic source's callback completes it. The wallet then sends `auth_session` and its `code_verifier`.

**Completion.** After the last step EUDIPLO answers `{"status": "ok", "code": "…"}`. Since 9.0 the code expires after 60 seconds. The wallet redeems it at `POST /issuers/{tenant}/authorize/token` with `grant_type=authorization_code`, `code` and `code_verifier`.

## Errors

The IAE answers errors with HTTP 400 and `{ "error", "error_description" }`:

| `error` | Typical cause |
| --- | --- |
| `invalid_request` | The built-in server is disabled or not configured; missing `client_id`, `interaction_types_supported` or `code_challenge`; method not `S256`; invalid `issuer_state`; the offer was redeemed, cancelled or expired while the steps were running; unknown, expired or used `auth_session`; reply that does not match the current step; malformed `openid4vp_response`. |
| `invalid_authorization_details` | `authorization_details` names a configuration outside the offer, an unknown or disabled one or one that [only other authorization servers may authorize](credential-configuration.md#limit-the-authorization-servers) (`This authorization server does not authorize: …`), holds an entry that is not an `openid_credential` entry with `credential_configuration_id`, is not a JSON array, or holds more than 64 entries. An empty array names no configuration: without a `scope`, the code covers the offer. Entries may carry further members such as `claims`; EUDIPLO ignores them. A JSON request body whose `authorization_details` is neither an array nor a string, or holds an entry that is not an object or whose `type`, `format`, `vct` or `credential_configuration_id` is not a string (`type` is required), is refused earlier, with a validation error instead. |
| `invalid_scope` | `scope` names only configurations outside the offer. |
| `access_denied` | The presentation could not be verified, or the web step was not completed. |
| `invalid_grant` | `code_verifier` does not match the `code_challenge`. |
| `server_error` | No presentation configuration available, the presentation request could not be created, or another unexpected failure. For a failure, `error_description` names no reason; the backend's log does. |
