---
title: Attribute provider API
sidebar_label: Attribute provider API
description: Contract between EUDIPLO and attribute providers or offer webhooks that supply credential claims.
---

import SchemaReference from "@site/src/components/SchemaReference";

The HTTP contract EUDIPLO uses to fetch claims from your backend during issuance. It applies to attribute providers and to `webhook` claim sources of an offer. For setup, see [Attribute providers](../issuance/attribute-provider.md); for when a provider is called, see [Claims](../issuance/claims.md). An example provider is in [EUDIPLO/examples](https://github.com/EUDIPLO/examples/tree/main/webhook).

## Resource

Attribute providers are tenant resources managed with the `issuance:manage` role:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/issuer/attribute-providers` | List providers |
| `GET` | `/api/issuer/attribute-providers/{id}` | Get one provider |
| `POST` | `/api/issuer/attribute-providers` | Create a provider; `409` when the tenant already has a provider with this `id` |
| `PATCH` | `/api/issuer/attribute-providers/{id}` | Update fields of a provider |
| `DELETE` | `/api/issuer/attribute-providers/{id}` | Delete a provider no credential config uses ([Delete an attribute provider](../issuance/attribute-provider.md#delete-an-attribute-provider)) |

<SchemaReference name="attribute-provider" mode="table" />

An offer `webhook` source has the shape `{ "url", "auth", "includeRawTokensFor"? }` with the same `auth` options; see [Webhooks](webhooks.md).

## Request

EUDIPLO sends `POST <url>` with `Content-Type: application/json` and, for `apiKey` authentication, the configured header. For a configured attribute provider, its value can name a [secret of the tenant](../operate/secrets.md#use-a-secret-in-a-field), which is how it uses the tenant's own variables and Vault secrets, or be a secret reference to an operator secret that a `bound` grant gives the tenant ([outbound fields](../operate/secret-references.md#outbound-fields)), read when the provider is called; an offer `webhook` source cannot use one. It calls the provider when the wallet requests the credential, once per credential request.

```json
{
    "session": "a6318799-dff4-4b60-9d1d-58703611bd23",
    "reference": "order-4711",
    "credential_configuration_id": "membership",
    "identity": {
        "iss": "https://keycloak.example.com/realms/eudiplo",
        "sub": "f3b1c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
        "token_claims": {
            "email": "max@example.com",
            "preferred_username": "max"
        }
    },
    "credentials": [
        {
            "id": "pid",
            "values": [
                { "given_name": "Max", "family_name": "Mustermann", "birthdate": "1990-01-15" }
            ]
        }
    ]
}
```

| Field | Present | Description |
| --- | --- | --- |
| `session` | always | Issuance session ID. It equals the `session` returned when the offer was created. For a [wallet-initiated request](../issuance/authorization-servers.md#wallet-initiated-requests) there is no offer and your backend has not seen this ID: identify the user by `identity` or `credentials`. |
| `reference` | when set | Your [reference](../issuance/credential-offers.md#your-own-reference) of the offer. |
| `credential_configuration_id` | always | Credential configuration the wallet requested. |
| `identity` | always | `iss`, `sub` and `token_claims` of the authorization behind the wallet's access token. What they contain per flow is listed in [Claims](../issuance/claims.md#identity-passed-to-attribute-providers). |
| `credentials` | after a presentation | Verified claims the wallet presented to an [OID4VP authorization server](../issuance/authorization-servers.md#oid4vp) or in an [interactive authorization](../issuance/interactive-authorization.md) presentation step. One entry per credential query ID of the presentation's DCQL query; `values` holds the disclosed claims of each matching credential (several with `multiple: true`). |

## Response

### Claims

Answer `200` with the claims under the requested credential configuration ID:

```json
{
    "session": "a6318799-dff4-4b60-9d1d-58703611bd23",
    "membership": {
        "name": "Max",
        "member_id": "M-001"
    }
}
```

The claims replace the static defaults of the configuration completely and are validated against its `fields` before signing; see [Claims](../issuance/claims.md#validation). When the configuration has [claim source rules](../issuance/authentic-sources.md), only the claims its rules permit this provider for are taken, over the defaults.

| Field | Description |
| --- | --- |
| `session` | The `session` of the request. Optional; when present it must equal the request's session, else the credential request fails. Required when the credential configuration has a [`subjectBinding`](../issuance/attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) rule. A claims object under a credential configuration named `session` is read as claims, not as this field. |
| `retrieved_at` | Optional. When your source retrieved the data, as an RFC 3339 date-time such as `2026-12-01T10:00:00Z`. Read by the `maxAgeSeconds` of [claim source rules](../issuance/authentic-sources.md#how-old-a-value-is); without it, the data counts as retrieved when the answer arrived, and a value that is not an RFC 3339 date-time, or one more than 60 seconds in the future, makes the answer too old for such a rule. A credential configuration named `retrieved_at` cannot be answered. |
| `valid_until` | Optional. When the data stops being valid, as an RFC 3339 date-time such as `2027-06-30T23:59:59Z`. The credential expires then at the latest ([Validity from the attribute provider](../issuance/attribute-provider.md#validity-from-the-attribute-provider)). The value is rounded down to the hour; `null` counts as absent. One that is not an RFC 3339 date-time, or has passed once rounded, refuses the credential request; under [claim source rules](../issuance/authentic-sources.md), a malformed value makes this source unavailable instead. For a credential configuration with the ID `valid_until`, an object here is its claims |
| `<credential_configuration_id>` | The claims of the credential. |

With `subjectBinding`, the claims are compared with the presented credential before signing; depending on the outcome the credential is issued, deferred or refused.

### Deferred

To issue later, answer `200` with:

```json
{ "deferred": true, "interval": 5, "session": "a6318799-dff4-4b60-9d1d-58703611bd23" }
```

| Field | Description |
| --- | --- |
| `deferred` | `true` defers the credential. |
| `interval` | Polling interval in seconds suggested to the wallet. Default `5`. |
| `session` | Optional; when present it must equal the request's session. |

EUDIPLO answers the wallet with a `transaction_id`. Your endpoint does not receive it in this exchange; a webhook endpoint that lists `deferred.pending` does ([Learn the transaction ID](../issuance/deferred-issuance.md#learn-the-transaction-id)). Completing or failing the transaction is described in [Deferred issuance](../issuance/deferred-issuance.md).

## Errors

- Any final non-`2xx` status (after redirects) or network error fails the credential request. The wallet receives HTTP `400` with `invalid_credential_request`; claims that do not match the configuration lead to `credential_request_denied`.
- A `200` answer without a claims object under the requested credential configuration ID, and without `deferred: true`, fails the credential request with `credential_request_denied`. EUDIPLO does not fall back to the static defaults.
- A `200` answer whose `session` names another session, or an answer with claims but without `session` when the configuration has a `subjectBinding` rule, fails the credential request with `credential_request_denied`.
- A `subjectBinding` outcome whose action is `reject` fails the credential request with `credential_request_denied` and the description `Subject binding mismatch` or `Subject binding incomplete`; the session and the event register name the differing claim paths.
- When the provider is a source of [claim source rules](../issuance/authentic-sources.md) (`claimSources`), the items above about a failed call and a missing claims object do not apply. A non-`2xx` status, a network error, a deferred answer or an answer without a value for a claim counts as no value from this provider: EUDIPLO tries the claim's next permitted source, then applies the rule's `onMissing` ([how claim source rules resolve](../issuance/authentic-sources.md#1-name-the-sources-of-each-claim)). An answer whose `session` names another session, and a `subjectBinding` rejection, still fail the request.
- EUDIPLO does not retry. The wallet's credential request waits for your answer, so answer quickly or defer; a request ends after 60 seconds or an answer above 5 MiB ([delivery limits](webhooks.md#redirect-and-limits)).
- The provider URL must pass the outbound URL policy: HTTPS and public addresses only, unless `OUTBOUND_URL_ALLOW_HTTP` or `OUTBOUND_URL_ALLOW_PRIVATE_NETWORK` is set (both `false` by default since 9.0) or [`OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS`](../operate/outbound-requests.md#services-in-your-network) lists the target. See [Webhooks](webhooks.md).
