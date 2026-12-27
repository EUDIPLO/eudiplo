---
title: Claim sources
sidebar_label: Claims
---

Decide where the claim values of a credential come from. EUDIPLO picks one source per credential, or, with [claim source rules](authentic-sources.md), one source per claim. It validates the result against the credential configuration and only then signs.

## Sources and priority

For each credential configuration in an offer, EUDIPLO uses the first source that applies:

| Priority | Source | Where it is set |
| --- | --- | --- |
| 1 | **Offer claims** (`credentialClaims`): `inline` values, an `attributeProvider` reference or a one-off `webhook` | [Offer request](credential-offers.md#choose-the-claim-source) |
| 2 | **Claim source rules**: per claim, the permitted attribute providers and authentic sources | `claimSources` of the credential configuration ([Claim sources and authentic sources](authentic-sources.md)) |
| 3 | **Configuration attribute provider** | `attributeProviderId` of the [credential configuration](credential-configuration.md) |
| 4 | **Static defaults** | `defaultValue` of each entry in `fields[]` |

A configuration has either `claimSources` or `attributeProviderId`, not both. With claim source rules, each claim with a rule comes from the first permitted source that supplies it, and claims without a rule keep their `defaultValue`; what happens when no source supplies a claim is described in [Claim sources and authentic sources](authentic-sources.md#1-name-the-sources-of-each-claim).

Without claim source rules, sources are not merged. If an offer passes inline claims, the configuration's attribute provider is not called and the static defaults are ignored; if an attribute provider answers, its claims replace all defaults. An attribute provider or webhook that answers without claims for the configuration fails the credential request ([errors](../reference/attribute-provider-api.md#errors)); EUDIPLO does not fall back to the static defaults. Return every claim from the source you use, including fixed values such as the issuing country.

An attribute provider or webhook may also answer that the credential is not ready yet; see [Deferred issuance](deferred-issuance.md).

### When to use which source

- **Static defaults:** demos, tests and credentials whose values never change.
- **Inline offer claims:** your backend already knows the values when it creates the offer, typically with the pre-authorized code flow.
- **Attribute provider:** the values depend on who authenticated (authorization code flow) or on a previous presentation, or you do not want claim values in the offer. Configure it once on the credential configuration; override it per offer with `credentialClaims` only when needed. See [Attribute providers](attribute-provider.md).

## Claims of a refreshed batch

With a refresh token, a wallet fetches a new batch of credentials without the user. The built-in, chained and OID4VP authorization servers decide with `token.refreshTokenClaims` where the claims of that batch come from. The behavior of each mode is described in [Refresh tokens](authorization-servers.md#refresh-tokens); this section helps you choose.

| | `session` (default) | `token` |
| --- | --- | --- |
| Claims of a new batch | Current values from attribute providers and claim sources; inline offer claims as given | The values of the first token request, until the token expires |
| After the session's claims are cleared | Refresh is refused with `invalid_grant` ([details](authorization-servers.md#refresh-tokens)) | Refresh keeps working |
| Personal data kept for the refresh token | The session's claims | None; the claims of each refresh only while its access token lives ([details](authorization-servers.md#refresh-tokens-that-carry-the-claims)) |
| Withdraw a later batch | The source refuses it, for example when the person is no longer entitled, or you [revoke](revocation.md) the credentials of the session | [Revoke](revocation.md) the credentials or [stop the grant](authorization-servers.md#refresh-tokens-that-carry-the-claims) |
| Approval, deferred claims | Apply to every new batch | No refresh token ([limits](authorization-servers.md#refresh-tokens-that-carry-the-claims)) |

Pick a mode with these questions:

```mermaid
flowchart TD
    A{"Should wallets fetch new batches<br/>without the user?"} -->|No| OFF["refreshTokenEnabled: false"]
    A -->|Yes| B{"Must a new batch carry<br/>current values?"}
    B -->|Yes| S1["session<br/>keep the session's claims as long<br/>as the refresh token lives"]
    B -->|"No, the values stay the same"| C{"Are the session's claims kept as long<br/>as the refresh token lives?"}
    C -->|Yes| S2["session"]
    C -->|No| D{"Approval, deferred claims<br/>or another limit of token?"}
    D -->|No| T["token"]
    D -->|Yes| R["No renewal: the wallet<br/>goes through issuance again"]
```

- **No renewal needed.** Without refresh tokens (`refreshTokenEnabled: false`), EUDIPLO keeps nothing for later batches; a wallet that needs new credentials goes through issuance again.
- **Current values.** Use `session` and keep the session's claims at least as long as the refresh token: the claims retention (`SESSION_TTL` or the tenant's `ttlSeconds`, see [Data Retention](../operate/data-retention.md)) not shorter than `token.refreshTokenExpiresInSeconds` (30 days by default). With the OID4VP authorization server, a new batch also uses the presented credentials, so keep the evidence retention (`SESSION_EVIDENCE_RETENTION` or `evidenceRetentionSeconds`) that long too. Keeping current values without keeping personal data is not possible.
- **Values that do not change, such as a PID.** If the session's claims are kept long enough anyway, `session` is the simpler choice. If they are deleted earlier, for example after 30 minutes, use `token`: refresh then works for the token's full lifetime, and a changed attribute reaches the wallet only with a new issuance.
- **When `token` issues no refresh token.** Some configurations and flows cannot carry sealed claims, for example a configuration that requires approval or a claim source that defers. The full list is in the [limits](authorization-servers.md#refresh-tokens-that-carry-the-claims).

With an [external authorization server](authorization-servers.md#external), your server issues the refresh tokens, and `refreshTokenClaims` does not apply.

## External authorization servers need a dynamic source

When the wallet's access token comes from an [external authorization server](authorization-servers.md#external), static defaults are not accepted: the claims must come from the offer (`credentialClaims`), from claim source rules (`claimSources`) or from the configuration's attribute provider. Otherwise the credential request fails. With claim source rules, claims without a rule still get their static default. In all other flows, credentials without a dynamic source get the static defaults.

## Identity passed to attribute providers

Attribute providers and offer webhooks receive an `identity` object with `iss`, `sub` and `token_claims`. It always describes the access token that the wallet presented at the credential endpoint, with one exception for the chained authorization server:

| Flow | `iss` | `sub` | `token_claims` |
| --- | --- | --- | --- |
| Pre-authorized code, built-in authorization server, [interactive authorization](interactive-authorization.md) | EUDIPLO credential issuer URL | Session ID | Claims of EUDIPLO's access token |
| [External](authorization-servers.md#external) | External authorization server | Subject of its token | Claims of the external access token |
| [Chained](authorization-servers.md#chained) | Upstream OpenID provider | Upstream user ID | Upstream ID token claims merged over the upstream access token claims, from [verified tokens](authorization-servers.md#checks-of-the-upstream-sign-in) |
| [OID4VP](authorization-servers.md#oid4vp) | OID4VP authorization server URL | The wallet's `client_id` | Claims of EUDIPLO's access token |

After a presentation (OID4VP authorization server or an interactive authorization presentation step), the request also contains the verified presented claims in `credentials`. The exact request and response format is in the [Attribute provider API](../reference/attribute-provider-api.md).

## Validation

When a credential configuration defines `fields`, EUDIPLO derives a JSON schema from them and validates the final claims of every source right before signing. Since 9.0, this also covers claims returned by attribute providers and webhooks and claims supplied when completing a [deferred transaction](deferred-issuance.md). Inline offer claims are additionally checked when the offer is created; invalid ones are rejected with `409`.

A credential is not issued if the claims:

- miss a claim marked `mandatory: true`,
- contain a value of a different `type`,
- contain a claim that is not defined in `fields` (at the top level or inside an object with `children`), or
- contain an invalid nested structure.

The wallet receives `credential_request_denied` with the affected paths, for example `/address/street_address: must be string`. Claim values are never included in the message.

To allow additional properties inside an object, set `additionalProperties` in its `constraints`. An `object` field without `children` accepts any properties.

```json
{
    "path": ["metadata"],
    "type": "object",
    "constraints": { "additionalProperties": true },
    "children": [{ "path": ["source"], "type": "string" }]
}
```

Configurations without `fields` are not validated.

### Constraints

`constraints` adds JSON Schema 2020-12 rules to a field, for example a `pattern` for a date or `minItems` for an array. It accepts only these keywords, also inside subschemas such as `items` or `properties`:

- validation: `type`, `enum`, `const`, `multipleOf`, `maximum`, `exclusiveMaximum`, `minimum`, `exclusiveMinimum`, `maxLength`, `minLength`, `pattern`, `maxItems`, `minItems`, `uniqueItems`, `maxContains`, `minContains`, `maxProperties`, `minProperties`, `required`, `dependentRequired`;
- subschemas, each an object with these keywords or `true`/`false`: `items`, `contains`, `additionalProperties`, `propertyNames`, `not`, `if`, `then`, `else`, `unevaluatedItems`, `unevaluatedProperties`; a list of them in `prefixItems`, `allOf`, `anyOf`, `oneOf`; a map of them in `properties`, `patternProperties`, `dependentSchemas`;
- annotations: `title`, `description`, `examples`, `deprecated`, `readOnly`, `writeOnly`, `$comment`;
- `default`: fills in the claim at issuance when the claim source leaves it out.

At the top level of `constraints`, the field's own `type` and its display name, as `title`, win over these keywords; inside subschemas they apply as written.

Other keys, such as `format` (declare dates with the field's own [`format`](#dates)), `$ref` or `x-` extensions, are refused with HTTP `400`; the error names the field and the keyword. This also keeps form hints like formly's `widget` out of the offer form in the Web Client. Configurations stored before 10.0 may still carry such keys: EUDIPLO ignores them when it validates claims, builds the offer form and exports the configuration, and sending its `fields` again answers `400` until you remove them.

Regular expressions in `constraints` (`pattern`, the keys of `patternProperties`, and `pattern` inside `propertyNames`) are matched with [RE2](https://github.com/google/re2/wiki/Syntax), which runs in linear time, so a pattern cannot stall issuance. `\s`, `\S` and `.` keep their JavaScript meaning. A configuration is rejected when it is saved or imported if a pattern uses lookarounds such as `(?=…)`, backreferences such as `\1`, inline flags, unknown escapes such as `\e`, `\S` inside a character class, the empty classes `[]` and `[^]`, long Unicode property names such as `\p{Letter}` (use `\p{L}`), is longer than 1000 characters or has too many or too large repetitions. A configuration stored before 10.0 with such a pattern fails at issuance until the pattern is replaced.

### Dates

A field of `type: "string"` can declare a JSON Schema `format`:

| `format` | Claim value | mDOC (`mso_mdoc`) | SD-JWT VC |
| --- | --- | --- | --- |
| `date` | RFC 3339 `full-date`, for example `1964-08-12` | `full-date`, CBOR tag 1004 ([RFC 8943](https://www.rfc-editor.org/rfc/rfc8943)) | the string as given |
| `date-time` | RFC 3339 `date-time`, for example `2026-11-20T10:00:00+01:00` | `tdate`, CBOR tag 0, in UTC with whole seconds (`2026-11-20T09:00:00Z`) | the string as given |
| `byte` | base64 or base64url value, for example of a JPEG ([Images](#images)) | byte string (`bstr`) of the decoded bytes | the string as given |

```json
{
    "namespace": "eu.europa.ec.eudi.pid.1",
    "path": ["birth_date"],
    "type": "string",
    "format": "date",
    "mandatory": true
}
```

The PID Rulebook gives the PID's `birth_date` the encoding `full-date`, and `issuance_date` and `expiry_date` `tdate` or `full-date`; ISO/IEC 18013-5 does the same for the mDL's `birth_date`, `issue_date` and `expiry_date`. Wallets and verifiers that follow them may refuse such an element issued as a text string, so declare a `format` on every date element of an mDOC credential. The demo `pid-mdoc` configuration declares `date` on all three.

A claim that is not a calendar date or not a valid RFC 3339 date-time (for example `1964-02-30`, or a date-time without an offset) fails validation like any other claim, with `409` when an offer with inline claims is created and `credential_request_denied` at the credential request; the message names the path, for example `/birth_date: must match format "date"`. A `format` on a field of another type is refused with `400` when the configuration is saved. Fields without `format` are issued as before: an mDOC date stays a text string.

When EUDIPLO verifies an mDOC presentation, `full-date` and `tdate` data elements are released as strings, a `full-date` as issued (`1964-08-12`) and a `tdate` in UTC with milliseconds (`2026-11-20T09:00:00.000Z`), so DCQL `values` and claim mappings compare them as strings. Dates nested inside arrays or maps are not converted.

### Images

mDOC encodes images as byte strings (`bstr`). A `string` field with `"format": "byte"` takes the image as a base64 or base64url value (RFC 4648, padding optional, not a data URL such as `data:image/jpeg;base64,...`); mDOC issuance decodes it and issues the bytes, SD-JWT VC issues the string as given.

```json
{
    "namespace": "org.iso.18013.5.1",
    "path": ["portrait"],
    "type": "string",
    "format": "byte",
    "mandatory": true
}
```

In an mDOC configuration, these data elements must be declared with `type: "string"` and `format: "byte"`:

| Namespace | Data elements |
| --- | --- |
| `org.iso.18013.5.1` (mDL, ISO/IEC 18013-5) | `portrait`, `signature_usual_mark` |
| `org.iso.23220.1` (ISO/IEC 23220-2, for example the Photo ID) | `portrait` |
| `eu.europa.ec.eudi.pid.1` (PID) | `portrait` |

A configuration that declares one of them otherwise is refused with `400` when it is saved or imported, naming the field. At issuance, a claim for one of them that is not a byte string, for example from a configuration stored before 11.0 or a claim without a field, is refused like any other invalid claim, and so is a `byte` claim that is not base64; the message names the element or path, never the value.
