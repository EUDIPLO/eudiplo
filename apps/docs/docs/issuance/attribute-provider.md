---
title: Attribute providers
---

Fetch claim values from your backend at the moment the wallet requests a credential. An attribute provider is a tenant resource with your endpoint's URL and authentication; credential configurations and offers reference it by ID. The request and response format is specified in the [Attribute provider API](../reference/attribute-provider-api.md).

**Prerequisites:** a client with the `issuance:manage` role and an HTTPS endpoint in your backend. For a backend on a private address, such as one in the same cluster, list its host or range in [`OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS`](../operate/outbound-requests.md#services-in-your-network); for plain HTTP, set `OUTBOUND_URL_ALLOW_HTTP`.

## 1. Implement the endpoint

EUDIPLO posts the session, the requested credential configuration and the identity of the authenticated user. Return the claims under the configuration ID:

```ts
app.post("/claims", (req, res) => {
    const { session, credential_configuration_id, identity, credentials } = req.body;
    const member = members.findBySubject(identity.iss, identity.sub);
    if (!member) return res.status(404).end(); // fails the credential request
    res.json({
        session,
        [credential_configuration_id]: { name: member.name, member_id: member.id },
    });
});
```

- `identity` describes the user behind the wallet's access token; what it contains per flow is listed in [Claims](claims.md#identity-passed-to-attribute-providers).
- After a presentation (OID4VP authorization server or interactive authorization), `credentials` holds the verified presented claims, so you can derive the new credential from a PID.
- Return every claim of the credential; the response replaces the static defaults and is validated against the configuration's `fields`.
- To issue later, for example after a manual review, answer `{ "deferred": true }` and follow [Deferred issuance](deferred-issuance.md).
- Return `session` from the request next to the claims. EUDIPLO refuses a response for another session, and requires `session` in answers with claims when the configuration checks the [subject binding](#check-that-the-claims-belong-to-the-presented-person).
- Any error status fails the credential request. EUDIPLO does not retry.

## 2. Register the provider

```bash
curl -X POST "$EUDIPLO_URL/api/issuer/attribute-providers" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "id": "member-db",
    "name": "Member database",
    "url": "https://backend.example.com/claims",
    "auth": {
      "type": "apiKey",
      "config": { "headerName": "x-api-key", "value": "change-me" }
    }
  }'
```

`auth` is required: use `{ "type": "none" }` or an API key that EUDIPLO sends in the named header. Instead of the key, `value` can name a [secret of the tenant](../operate/secrets.md#use-a-secret-in-a-field) as `{ "secretRef": "<id>" }`. Check it in your endpoint. The API returns a literal key as `<redacted>` (a [secret reference](../operate/secret-references.md) as written) and keeps it when you send `<redacted>` back, as for [webhook endpoints](../reference/webhooks.md#webhook-endpoints). In the web client, open **Attribute Providers**.

## 3. Use it

Reference the provider in the [credential configuration](credential-configuration.md) so that every issuance of this type uses it:

```json
{
    "id": "membership",
    "attributeProviderId": "member-db"
}
```

To use a different source for a single offer, set `credentialClaims` in the [offer request](credential-offers.md#choose-the-claim-source):

```json
{
    "credentialClaims": {
        "membership": { "type": "attributeProvider", "attributeProviderId": "member-db-staging" }
    }
}
```

An offer can also define a one-off `webhook` source with the same contract. Offer sources take precedence over the configuration's provider; see [Claims](claims.md#sources-and-priority).

**Check:** issue a credential through an [offer](credential-offers.md) and inspect the request your endpoint received. A failing or unreachable endpoint makes the wallet's credential request fail with `invalid_credential_request`. The session stays open for another attempt and shows the reason in [`lastIssuanceError`](../reference/session-outcome.md#failed-credential-requests) and on its page in the web client.

Attribute providers only supply claims. To learn whether the wallet stored the credential, use [notifications](notifications.md).

## Validity from the attribute provider

When the data itself stops being valid, for example a student status at the end of the semester, answer with `valid_until` next to the claims:

```json
{
    "valid_until": "2027-06-30T23:59:59Z",
    "student-card": { "given_name": "Erika" }
}
```

The credential expires then at the latest. The value only shortens the validity: `lifeTime` of the credential configuration, the lifetime of the offer and the other limits still apply when they end earlier. An SD-JWT VC of a configuration without `lifeTime` gets this `exp`. The same field works for the claims webhook of an offer and for [completing a deferred issuance](deferred-issuance.md). With [claim source rules](authentic-sources.md), the earliest `valid_until` of the sources whose values are used counts.

The value is rounded down to the hour, whatever the `timeGranularity` of the credential configuration, so that credentials cannot be linked by an expiry of their own; an end such as `23:59:59` keeps its last second. Still prefer a time that many holders share, such as the end of a day.

A value that is not an RFC 3339 date-time, or one that has passed once rounded, refuses the credential request with `credential_request_denied`, so that no credential is issued with a longer validity than you meant. With claim source rules, a malformed value makes that source unavailable instead, so the next permitted source is tried and `onMissing` applies.

Refresh tokens that [carry the claims](authorization-servers.md#refresh-tokens-that-carry-the-claims) keep the value; once it has passed, the wallet gets no new credentials from them.

## Check that the claims belong to the presented person

When the wallet presents a PID before issuance (an [OID4VP authorization server](authorization-servers.md#oid4vp) or an [interactive authorization](interactive-authorization.md) presentation step), EUDIPLO can compare claims of the presented credential with the claims your provider returns before it signs the credential. Set `subjectBinding` in the [credential configuration](credential-configuration.md):

```json
{
    "id": "membership",
    "attributeProviderId": "member-db",
    "subjectBinding": {
        "credentialQueryId": "pid",
        "fields": [
            { "presented": ["family_name"], "source": ["surname"], "normalize": ["case", "diacritics", "whitespace"] },
            { "presented": ["given_name"], "source": ["given_name"], "normalize": ["case", "whitespace"] },
            { "presented": ["birthdate"], "source": ["birth_date"], "normalize": ["date"] }
        ],
        "onMismatch": "defer",
        "onIncomplete": "reject"
    }
}
```

- `credentialQueryId` names the DCQL credential query of the presented PID; it can be left out when the presentation had one query. Set it when the issuance has more than one presentation step: only the credentials of the last step are stored on the session, so without it the rule compares with those, which may not be the PID. With it, a missing PID ends `incomplete`. The check is only as strong as the trust settings of that query: a query that accepts untrusted issuers lets the holder present a credential they made themselves.
- `fields[]` lists the claim pairs that must be equal: `presented` is the path in the presented credential (for mDOC the element identifier, without namespace), `source` the path in the claims your provider returns or a deferred completion sends. If the presentation configuration [drops claims that were not requested](../presentation/dcql.md#drop-claims-that-were-not-requested), its query must request every `presented` path.
- `onMatch`, `onMismatch` and `onIncomplete` choose the action per outcome; they default to `issue`, `reject` and `reject`.

Every field is listed in the [credential configuration reference](../reference/credential-configuration.md).

Normalisations:

| Value | Effect |
| --- | --- |
| `case` | Lower case (`MÜLLER` equals `müller`). |
| `diacritics` | Removes accents and other combining marks (`Müller` equals `Muller`, `José` equals `Jose`). Letters without a decomposition, such as `ß`, `ø` or `ł`, stay as they are. |
| `whitespace` | Trims and collapses inner runs of whitespace to one space. |
| `date` | Compares calendar dates written as `YYYY-MM-DD`, `YYYYMMDD`, `DD.MM.YYYY` or an ISO 8601 date-time (its date part, without time zone conversion). Values that are not such a date are compared with the pair's other normalisations only; `MM/DD/YYYY` is not read as a date because it is ambiguous. |

Numbers and booleans are compared by their text. A claim that is absent, `null` or empty after normalisation is missing. When the presented credential query matched several credentials, each must match.

The outcome is `match`, `mismatch` (at least one pair differs) or `incomplete` (no pair differs, but a claim is missing). The configured action decides:

- `issue`: the credential is issued with the provider's claims.
- `defer`: the wallet gets a `transaction_id` as in [Deferred issuance](deferred-issuance.md). The provider's claims are dropped: complete the transaction with the claims after your review; the completion is checked again, and when it ends in `defer` too, the claims, and those of any later completion of the transaction, wait for a person with `issuance:approve` to approve or reject them ([Approve before issuance](deferred-issuance.md#approve-before-issuance)). The provider request carries only the session ID; a webhook endpoint that lists `deferred.pending` receives the `transaction_id` ([Learn the transaction ID](deferred-issuance.md#learn-the-transaction-id)), or find the transaction of the session with [List transactions](deferred-issuance.md#list-transactions). A deferred transaction holds one key, so a batch request with several key proofs is denied with `credential_request_denied` instead, and so is any request under an [issuance policy](issuance-policies.md) with `issuanceMode: immediate`. The completion compares with the presented credential, which is cleared with the session's evidence ([Data Retention](../operate/data-retention.md)): a completion after that finds none, so its outcome is `incomplete`. The same holds for a credential requested later with a refresh token: every credential request is checked, except one of a [refresh token that carries the claims](authorization-servers.md#refresh-tokens-that-carry-the-claims), whose claims were checked at the first token request.
- `reject`: the credential request fails with `credential_request_denied` and the description `Subject binding mismatch` or `Subject binding incomplete`. The wallet is not told which claims differed, since that would tell its holder which attributes of another person equal their own; the session and the [event register](../reference/event-register.md#event-types) (`subject_binding.checked`) name them.

Claims set in the offer (`credentialClaims` of type `inline`) are compared the same way, without the `session` requirement below. When no source applies, the static defaults are not compared: there are no source claims, so the outcome is `incomplete`.

A rule has at most 32 pairs, and each path at most 16 segments.

### The response names the session

With `subjectBinding`, your endpoint must return the `session` it received next to the claims (a `{ "deferred": true }` answer may leave it out; the deferred completion then carries it):

```json
{
    "session": "a6318799-dff4-4b60-9d1d-58703611bd23",
    "membership": { "name": "Max", "member_id": "M-001" }
}
```

A response without it fails the credential request. A response whose `session` names another session always fails it, also without `subjectBinding`: a response meant for one person's transaction cannot be used in another's.

### The outcome on the session

`GET /api/session/{id}` returns the latest check per credential configuration in `subjectBindings`: outcome, action, stage (`credential_request` or `deferred_completion`), the compared paths and per pair the result (`match`, `mismatch`, `missing_presented`, `missing_source`). Values are kept only as keyed digests: the HMAC that the [event register](../reference/event-register.md) uses for claim content (a key derived from the instance's encryption key, the input prefixed with the tenant ID), over the base64url SHA-256 of the session ID, a zero byte and the normalised value. Two equal digests show that the values were equal after normalisation; the values themselves are not stored, and without the encryption key the digests cannot be tested against guessed values. The same digests appear in the `subject_binding.checked` event.

## Delete an attribute provider

`DELETE /api/issuer/attribute-providers/{id}` answers `409` while a credential config of the tenant names the provider in `attributeProviderId` or as a source in its [claim source rules](authentic-sources.md) (`claimSources`), because issuing that credential would fail without it. The response names the credential configs in `message` and lists them in `references`:

```json
{
    "statusCode": 409,
    "timestamp": "2026-11-19T12:00:00.000Z",
    "path": "/api/issuer/attribute-providers/member-db",
    "errorCode": "ATTRIBUTE_PROVIDER_IN_USE",
    "message": "Attribute provider \"member-db\" is still used by 1 credential config (\"membership\"). Remove these references before deleting the attribute provider.",
    "references": [
        { "kind": "CredentialConfig", "id": "membership", "description": "Membership card" }
    ]
}
```

Remove the provider from these credential configs (`attributeProviderId` or the sources of `claimSources`), or point them to another provider, then delete the provider. Offers that name the provider in `credentialClaims` do not count: an open offer that still names it fails when the wallet requests the credential. A `replace` [configuration import](../operate/configuration-as-code.md) deletes left-out providers without this check.
