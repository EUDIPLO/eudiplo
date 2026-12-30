---
title: DCQL (Digital Credentials Query Language)
sidebar_label: DCQL
---

The `dcql_query` of a presentation configuration tells the wallet which credentials and claims to present. EUDIPLO uses the [DCQL of OpenID4VP 1.0](https://openid.net/specs/openid-4-verifiable-presentations-1_0.html#name-digital-credentials-query-l) and checks the response against the same query. Every field is listed in the [presentation configuration reference](../reference/presentation-configuration.md).

## Request a credential

Each entry in `credentials` is one credential query. `id`, `format`, `meta` and `trusted_authorities` are required; `meta` identifies the credential type, `trusted_authorities` the issuers you accept ([below](#accept-only-trusted-issuers)). The examples on this page leave `trusted_authorities` out to focus on the other options.

```json
{
    "credentials": [
        {
            "id": "membership",
            "format": "dc+sd-jwt",
            "meta": { "vct_values": ["urn:example:membership:1"] },
            "claims": [{ "path": ["name"] }, { "path": ["member_id"] }]
        }
    ]
}
```

For mDOC, `meta.doctype_value` names the document type and each claim path is `[namespace, element]`. The value is taken from that namespace only, also when another namespace of the credential has an element of the same name:

```json
{
    "credentials": [
        {
            "id": "pid",
            "format": "mso_mdoc",
            "meta": { "doctype_value": "eu.europa.ec.eudi.pid.1" },
            "claims": [
                { "path": ["eu.europa.ec.eudi.pid.1", "given_name"] },
                { "path": ["eu.europa.ec.eudi.pid.1", "family_name"] }
            ]
        }
    ]
}
```

- `credentials` needs at least one query. Query IDs use letters, digits, `_` and `-` and are unique; results, `credential_sets` and transaction data refer to them. EUDIPLO rejects configurations that break these rules.
- SD-JWT VC paths are property names, with numbers as array indexes (`["address", "locality"]`, `["nationalities", 0]`).
- Without `claim_sets`, the presented credential must disclose every listed claim; otherwise the presentation fails.

### Credential type

EUDIPLO checks the type of every presented credential against `meta`, because a wallet may present another credential than the one requested: an SD-JWT VC's `vct` must be one of `vct_values`, an mDOC's docType must equal `doctype_value`. Otherwise the presentation fails with the code `credential_type_mismatch` ([failure codes](../reference/session-outcome.md#failure-codes)), in OpenID4VP and ISO 18013-7 flows. The values are compared as exact strings; in OpenID4VP flows `<TENANT_URL>` is resolved first, as in the request the wallet receives. EUDIPLO does not resolve SD-JWT VC type metadata, so a `vct` that `extends` one of `vct_values` is rejected: list every type you accept, for example `["urn:eudi:pid:1", "urn:eudi:pid:de:1"]`.

## Check a credential without requesting claims

Leave out `claims` to only check that the user holds a valid credential of a type, for example a valid membership, without asking for any of its data:

```json
{
    "credentials": [
        {
            "id": "membership",
            "format": "dc+sd-jwt",
            "meta": { "vct_values": ["urn:example:membership:1"] }
        }
    ]
}
```

The wallet then presents only what the credential always discloses: for SD-JWT VC the issuer-signed JWT with its claims that are not selectively disclosable, for mDOC no data elements. EUDIPLO checks signature, issuer trust, status and holder binding as usual. OpenID4VP does not allow an empty `claims` array, so leave the field out instead, and leave out `claim_sets` as well. In the Web Client, remove all claims of the credential ([visual query builder](configure-verification.md#visual-query-builder-and-json)).

This works for OpenID4VP requests; for [ISO 18013-7 requests](requests.md#iso-18013-7-annex-c) request at least one mDOC claim.

## Accept specific values

`values` lists the accepted values of a claim: strings, integers or booleans. It is sent to the wallet, which only offers matching credentials:

```json
{ "path": ["membership_level"], "values": ["gold", "platinum"] }
```

In OpenID4VP flows EUDIPLO checks the presented value again, because a wallet may ignore the constraint. The disclosed value must equal one of the listed values in type and value: `true` does not match `"true"`, and `18` does not match `"18"`. Otherwise the presentation fails with the code `claim_value_mismatch` ([failure codes](../reference/session-outcome.md#failure-codes)). A yes/no check, such as an age check, therefore only completes with the expected answer:

```json
{ "path": ["age_equal_or_over", "18"], "values": [true] }
```

With `claim_sets`, a set counts only if all its claims are disclosed with accepted values. If a path selects several array elements, one of them must match. mDOC values are compared in the namespace of the path, like the presence check. [ISO 18013-7 requests](requests.md#iso-18013-7-annex-c) do not check `values`.

## Alternative claims

`claim_sets` lists alternative claim combinations by claim `id`. The credential must disclose every claim of at least one set; list the preferred set first. Each ID must match the `id` of a claim in the same query, otherwise the configuration is rejected:

```json
{
    "id": "pid",
    "format": "mso_mdoc",
    "meta": { "doctype_value": "eu.europa.ec.eudi.pid.1" },
    "claims": [
        { "id": "over18", "path": ["eu.europa.ec.eudi.pid.1", "age_over_18"] },
        { "id": "birth_date", "path": ["eu.europa.ec.eudi.pid.1", "birth_date"] }
    ],
    "claim_sets": [["over18"], ["birth_date"]]
}
```

## Drop claims that were not requested

A wallet can present more claims than the query requests. EUDIPLO accepts such a presentation and, by default, returns every presented claim. Set `"dropUnrequestedClaims": true` in the presentation configuration (**Drop claims the query did not request** in the Web Client) to keep only the requested ones in the session and in what your webhook receives. The presentation is still accepted, and the server log names the dropped claims without their values.

| Credential query | What stays |
| --- | --- |
| With `claims` | The claims the paths select. `["address"]` keeps the whole object, `["address", "locality"]` only that member. |
| With `claim_sets` | The claims of the first set the credential satisfies. |
| Without `claims`, SD-JWT VC | The claims the issuer did not make selectively disclosable, which is what such a query requests. |
| Without `claims`, mDOC | No data elements. |

- An SD-JWT VC keeps `iss`, `iat`, `nbf`, `exp`, `vct`, `vct#integrity` and `aka_vcts` if it has them, since they describe the credential. An `iat` that the wallet disclosed by choice is dropped unless the query names it.
- In a query with `claims`, a claim that the issuer always discloses is dropped too unless the query names it. Request every claim you use, including the [subject claims](openid-connect.md#stable-subject-and-top-level-claims) of an OpenID Connect client. When the presentation authorizes an issuance, attribute providers get only the requested claims too, and the [subject binding](../issuance/attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) compares only those.
- A path with an array index, such as `["nationalities", 0]`, keeps the whole presented array: elements the wallet withheld leave no gap, so EUDIPLO cannot tell which element the index means.
- A `rawToken` ([`includeRawTokensFor`](../reference/webhooks.md)) is the token as the wallet presented it and still contains every disclosed claim.
- The setting also applies to [ISO 18013-7 requests](requests.md#iso-18013-7-annex-c). They ignore `claim_sets`, so every element listed in `claims` stays.

With or without this setting, EUDIPLO rejects a response with a credential for an `id` that is not in the query, or with a credential of another type than requested. Of an mDOC response with several documents, it reads only the first and ignores the others.

## Alternative credentials

`credential_sets` combines credential queries by `id`. Each entry has `options`, a list of alternatives; every option lists queries that must be presented together. A set is required unless it has `"required": false`. Without `credential_sets`, every query in `credentials` is required.

This query accepts the PID either as SD-JWT VC or as mDOC, and optionally a membership credential:

```json
{
    "credentials": [
        {
            "id": "pid_sd_jwt",
            "format": "dc+sd-jwt",
            "meta": { "vct_values": ["urn:eudi:pid:1"] },
            "claims": [{ "path": ["family_name"] }]
        },
        {
            "id": "pid_mdoc",
            "format": "mso_mdoc",
            "meta": { "doctype_value": "eu.europa.ec.eudi.pid.1" },
            "claims": [{ "path": ["eu.europa.ec.eudi.pid.1", "family_name"] }]
        },
        {
            "id": "membership",
            "format": "dc+sd-jwt",
            "meta": { "vct_values": ["urn:example:membership:1"] },
            "claims": [{ "path": ["member_id"] }]
        }
    ],
    "credential_sets": [
        { "options": [["pid_sd_jwt"], ["pid_mdoc"]] },
        { "options": [["membership"]], "required": false }
    ]
}
```

EUDIPLO rejects a response that does not satisfy one option of every required set. Your backend sees which queries were answered by the `id` of each entry in the result.

## Several credentials of one type

By default a query matches one credential, and a response with several presentations for the same query fails. Set `"multiple": true` to accept several, for example all employee badges in the wallet:

```json
{
    "id": "badges",
    "format": "dc+sd-jwt",
    "meta": { "vct_values": ["urn:example:employee-badge:1"] },
    "multiple": true,
    "claims": [{ "path": ["badge_id"] }]
}
```

## Intent to retain (mDOC)

For `mso_mdoc` claims, `intent_to_retain: true` tells the wallet and the user that you store the element after the presentation. It is sent in OpenID4VP requests; [ISO 18013-7 requests](requests.md#iso-18013-7-annex-c) always send `false`.

```json
{ "path": ["eu.europa.ec.eudi.pid.1", "family_name"], "intent_to_retain": true }
```

## Accept only trusted issuers

Every credential query names the issuers it accepts in `trusted_authorities`, from a trust list or an OpenID Federation:

```json
{
    "trusted_authorities": [{ "type": "etsi_tl", "values": [{ "trustListId": "membership-issuers" }] }]
}
```

How trust lists are resolved, what the wallet receives (`aki` values) and how the issuer chain is checked is described in [Trust Lists](../trust/trust-lists.md#use-a-trust-list-in-a-presentation); federation trust anchors in [OpenID Federation](../trust/federation.md).

A presentation configuration with a credential query without `trusted_authorities` is rejected with `400`, and a configuration stored without them fails verification. For development and interoperability tests, a presentation configuration can opt in with `"allowUntrustedIssuers": true` (**Accept credentials without issuer trust** in the Web Client); EUDIPLO then verifies the signature of such a query's credentials but not who issued them, so anyone who sets up an issuer is accepted. Queries of the same configuration that have `trusted_authorities` are still checked against them. Use it with caution; [Accept only trusted issuers](../cookbooks/trusted-issuers.md) shows how a credential from an issuer outside the trust list is rejected, and [Trust Lists](../trust/trust-lists.md#use-a-trust-list-in-a-presentation) how to reference one.
