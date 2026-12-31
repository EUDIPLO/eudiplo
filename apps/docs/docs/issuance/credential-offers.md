---
title: Create credential offers
sidebar_label: Credential offers
---

import SchemaReference from "@site/src/components/SchemaReference";

Start an issuance: your backend creates an offer, EUDIPLO returns an offer URI, and you show it to the wallet as a QR code or link. Which flow to offer is explained in the [issuance overview](index.md).

**Prerequisites:** a [credential configuration](credential-configuration.md), an [authorization server](authorization-servers.md) in the issuance configuration, and a client with the `issuance:offer` role.

## Create the offer

```bash
curl -X POST "$EUDIPLO_URL/api/issuer/offer" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "response_type": "uri",
    "flow": "pre_authorized_code",
    "credentialConfigurationIds": ["membership"],
    "credentialClaims": {
      "membership": { "type": "inline", "claims": { "name": "Max", "member_id": "M-001" } }
    },
    "offerLifetimeSeconds": 600
  }'
```

EUDIPLO answers `201` with:

```json
{
    "session": "a6318799-dff4-4b60-9d1d-58703611bd23",
    "uri": "openid-credential-offer://?credential_offer_uri=https%3A%2F%2Feudiplo.example.com%2Fissuers%2Fmembership-demo%2Fvci%2Fcredential-offers%2F9b1e04c2-…"
}
```

- `uri` is the offer to render as QR code or deep link. The wallet resolves the offer by reference at `/issuers/{tenant}/vci/credential-offers/{offerId}`. `offerId` is the last segment of `credential_offer_uri`, a random value that is also the offer's `issuer_state` in the authorization code flow; it is not `session`, and the session ID is not accepted in its place.
- `session` identifies the issuance session. Use it to follow the status (`GET /api/session/{session}`: `active`, then `fetched` after the first credential, `completed` or `failed` after the wallet's [notification](notifications.md), `expired`, or `cancelled` by an operator ([Cancelling an offer](../concepts/sessions.md#cancelling-an-offer))), to [revoke credentials](revocation.md) and to correlate [attribute provider](attribute-provider.md) requests.

`response_type` is required by the schema, but issuance offers always answer with this JSON; use `uri`. Unknown credential configurations and inline claims that do not match the configuration answer `409`, a [disabled](credential-configuration.md#disable-a-configuration) credential configuration answers `400` naming it, an unknown or disabled `authorization_server`, or a `chained` entry other than the first enabled one, answers `400`. A `webhookEndpointId` that names an endpoint [recorded for the presentation side alone](../reference/webhooks.md#sides-recorded-on-the-endpoint) answers `403` unless the caller has `presentation:manage`.

## Choose the flow and authorization server

| `flow` | Use it when | Authorization server |
| --- | --- | --- |
| `pre_authorized_code` | Your backend already knows the user. The offer contains a pre-authorized code; anyone who has the offer can redeem it, so protect it with a transaction code if needed. | Always the built-in server, wherever it is listed. Without an enabled one, when `authorization_server` names another entry, or when an offered configuration [does not allow the built-in server](credential-configuration.md#limit-the-authorization-servers), the offer is refused with `400`. |
| `authorization_code` | The user must authenticate or present a credential first. The offer contains an `issuer_state`: a random value of the offer, not the session ID. | Set `authorization_server` to the `id` of the entry; without it, the first enabled entry is used. If an offered configuration [names its authorization servers](credential-configuration.md#limit-the-authorization-servers), the first enabled entry that every offered configuration allows is used instead, and naming another one is refused with `400`. |

### Transaction code

For pre-authorized offers, `tx_code` sets a code the user must type into the wallet; send it on a second channel. The authorization code flow asks for no transaction code, so an offer with `flow: authorization_code` and `tx_code` or `tx_code_description` is refused with `400`, as is an empty `tx_code`. EUDIPLO advertises its length and `input_mode` (`numeric` if it consists of digits only, otherwise `text`) and shows `tx_code_description` as hint. A wrong code answers `invalid_grant`. After `txCodeMaxAttempts` failed attempts (issuance configuration, default 5) the pre-authorized code is invalidated, and even the correct code is rejected. Token requests sent at the same time count against the limit as well: together they test no more codes than the attempts that are left. A request that arrives while others hold all remaining attempts gets the same `invalid_grant`, whatever its code; only wrong codes stay counted, so the wallet can send it again. A request that is interrupted before it answers keeps its attempt as well.

## Choose the claim source

`credentialClaims` sets the claim source per credential configuration of this offer. Keys must appear in `credentialConfigurationIds`; configurations without an entry use their attribute provider or static defaults.

| `type` | Shape | Use it when |
| --- | --- | --- |
| `inline` | `{ "type": "inline", "claims": { … } }` | The values are known now. They are validated when the offer is created. |
| `attributeProvider` | `{ "type": "attributeProvider", "attributeProviderId": "…" }` | Another [attribute provider](attribute-provider.md) than the configuration's should answer. |
| `webhook` | `{ "type": "webhook", "webhook": { "url": "…", "auth": { "type": "none" } } }` | A one-off endpoint with the [attribute provider contract](../reference/attribute-provider-api.md) should answer. |

Priority, identity and validation rules are described in [Claims](claims.md).

## Lifetime and expiry

Since 9.0, an offer can expire (for the validity of the issued credentials, see [Credential lifetime](#credential-lifetime)):

- `offerLifetimeSeconds` in the request, or the default `offerLifetimeSeconds` of the [issuance configuration](issuance-configuration.md), sets how long the offer can be redeemed. Without both, the offer does not expire until the session is removed by the session retention (`SESSION_TTL`, 24 hours by default).
- After expiry, the offer URI answers `404`, the token endpoint `invalid_grant` ("The credential offer has expired"), and authorization requests with its `issuer_state` are rejected. Tokens issued before keep their own lifetimes; those of an [external authorization server](authorization-servers.md#external) only if the wallet requested a credential before the expiry.
- The session's `expiresAt` holds the deadline. A maintenance job marks unredeemed offers as `expired` every `SESSION_TIDY_UP_INTERVAL`; expiry is enforced at request time regardless.
- Pre-authorized codes additionally expire with the session retention time (`SESSION_TTL` or the tenant's session settings).

## Credential lifetime

`offerLifetimeSeconds` limits how long the offer can be redeemed, not how long the credentials are valid. The credentials' validity comes from the credential configuration's `lifeTime` (an mDOC without `lifeTime` is valid for one year; an SD-JWT VC without it has no `exp`). `credentialLifetimeSeconds` shortens it for one offer, per credential configuration:

```json
{
    "response_type": "uri",
    "flow": "pre_authorized_code",
    "credentialConfigurationIds": ["pid", "pid-mdoc"],
    "credentialLifetimeSeconds": { "pid": 86400, "pid-mdoc": 86400 }
}
```

- Each key must be in `credentialConfigurationIds`, and a value is a whole number of seconds from 1 to 3153600000 (100 years). A value can only shorten the lifetime: one longer than the configuration's `lifeTime` (one year for an mDOC without it) or the `maxCredentialLifetimeSeconds` of its [issuance policy](issuance-policies.md) is refused with `400`, naming the field (`credentialLifetimeSeconds.pid`). An equal value is accepted. For an SD-JWT VC without `lifeTime` and without such a policy, any value is accepted and gives the credential an `exp`.
- The session records the values (`credentialLifetimes`), and the `offer.created` event in the [event register](../reference/event-register.md) lists them. Each `credential.prepared` event records the lifetime the credential was signed with (`lifetimeSeconds`) and where it came from (`lifetimeSource`: `offer`, `configuration` or `default`), and the end of validity the claim source gave (`sourceValidUntil`).
- The lifetime counts from when each credential is signed, as `lifeTime` does: `exp` (SD-JWT VC) and `validUntil` (mDOC) are the signing time plus the lifetime, rounded up to the configuration's [`timeGranularity`](credential-configuration.md#5-set-the-lifetime-and-signing-key) (by default the hour), and, with `revokeWithWalletUnit`, still end before the status maintenance period of the wallet and key attestations ([Expiry within the status maintenance period](../trust/attestation.md#expiry-within-the-status-maintenance-period)). A credential that would outlive its signing certificate chain is refused, as with `lifeTime` ([Certificate validity covers the credentials](../trust/keys-and-certificates.md#certificate-validity-covers-the-credentials)); this also applies to an mDOC without `lifeTime`, whose one-year default is otherwise cut short at the certificate.
- Every credential of the session gets it: each credential of a batch, a [deferred](deferred-issuance.md) credential when the transaction completes, and a credential the wallet requests again with a refresh token. A refreshed credential is valid for the offer's lifetime from its own signing time, never longer than the configuration allows at that time: if `lifeTime` was shortened below the offer's value after the offer was created, the shorter `lifeTime` applies.
- An attribute provider, a claims webhook and a deferred completion can shorten the validity further with [`valid_until`](attribute-provider.md#validity-from-the-attribute-provider), but never extend it.

## Single use

- The offer URI can be resolved once; later fetches answer `404`. Set `ISSUER_MULTI_CONSUMPTION=true` to allow repeated fetches, for example for wallets that load the offer twice.
- The code in the offer is redeemed once, at the token endpoint. A second token request answers `invalid_grant` ("The credential offer has already been used"). Refresh tokens stay usable.
- An authorization code offer is redeemed once as well, by the first token request that succeeds at the built-in, a chained or an OID4VP-based server. Until then a wallet can start the authorization again. If several people log in or present with the same offer, only the one whose wallet requests its tokens first gets them; the others get `invalid_grant`. Afterwards, authorization requests with the offer's `issuer_state` answer `invalid_request`.
- A wallet that never received the answer to its token request needs a new offer.
- Create a new offer for every issuance.

## Your own reference

`reference` (optional, up to 255 characters) stores an identifier of your system with the session, for example an order or case ID. It is returned in the session list and detail, sent in the session's webhooks, and you can [find the session](../concepts/sessions.md#finding-sessions) by it later.

:::warning
The reference is stored in plaintext, unlike the claims, stays when sessions are anonymized and is kept in the [event register](../concepts/event-register.md#personal-data) after the session is deleted, unless the operator sets `EVENT_REGISTER_REFERENCE=false`. Use an opaque identifier, never a name, email address or other personal data.
:::

## Restrict clients

A client with `allowedIssuanceConfigs` can only offer the listed credential configurations; other IDs answer `403`, and an empty list allows none. See [Tenants and access](../operate/tenants-and-access.md).

## Request fields

<SchemaReference name="offer-request" mode="table" />
