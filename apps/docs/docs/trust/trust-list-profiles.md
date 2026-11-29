---
title: Trust List Profiles
---

Each [managed trust list](trust-lists.md#publish-a-managed-trust-list) has one `profile`, which decides the identifiers it publishes and the fields it needs, and the scheme information of ETSI TS 119 602 V1.1.1. This page describes both, and what happens to lists stored by 10.x.

## Profiles

Every entity of a list is published under its profile, so a list cannot mix wallet providers with credential issuers.

| `profile` | Follows | `LoTEType` | Service types | Each entity also needs |
| --- | --- | --- | --- | --- |
| `eaa-providers` (default) | no ETSI profile | `http://uri.etsi.org/19602/LoTEType/EUEAAProvidersList` | `http://uri.etsi.org/19602/SvcType/EAA/Issuance`, `.../EAA/Revocation` | nothing more |
| `pid-providers` | ETSI TS 119 602 Annex D | `http://uri.etsi.org/19602/LoTEType/EUPIDProvidersList` | `http://uri.etsi.org/19602/SvcType/PID/Issuance`, `.../PID/Revocation` | `info.country`, `info.phone`, `info.streetAddress`, `info.uri` |
| `wallet-providers` | ETSI TS 119 602 Annex E | `http://uri.etsi.org/19602/LoTEType/EUWalletProvidersList` | `http://uri.etsi.org/19602/SvcType/WalletSolution/Issuance`, `.../WalletSolution/Revocation` | `info.country`, `info.phone`, `info.streetAddress`, `info.uri`, `walletSolution` |

`pid-providers` and `wallet-providers` lists publish their annex's `StatusDeterminationApproach` (`http://uri.etsi.org/19602/PIDProvidersList/StatusDetn/EU`, `.../WalletProvidersList/StatusDetn/EU`) and `SchemeTypeCommunityRules` (`http://uri.etsi.org/19602/PIDProviders/schemerules/EU`, `.../WalletProvidersList/schemerules/EU`), and the elements of Tables D.1 to D.3 and E.1 to E.3:

- `SchemeInformationURI` with `scheme.informationUri`, which these lists require, and a URI where all previous instances of the list can be retrieved: `scheme.previousVersionsUri`, by default the [public versions endpoint](#previous-versions) `<PUBLIC_URL>/issuers/<tenant>/trust-list/<id>/versions`.
- `PointersToOtherLoTE` with one pointer to the list itself: its public URL, the certificate that signs it, its type, operator name, scheme rules, territory `EU` and media type `application/jwt`. A renewal names the certificate that signs it then.
- `TEAddress` of each entity with the postal address (`info.streetAddress`, `locality`, `postalCode`, `country`) and the telephone number (`info.phone`) besides the e-mail address and web site.
- `TEInformationURI` of each entity: `info.uri`, the web page with the provider's policies, terms and conditions, and `http://uri.etsi.org/19602/ListOfTrustedEntities/PIDProvider/<country>` or `.../WalletProvider/<country>`, with `info.country` as the Member State responsible for the provider.
- `TETradeName` from the optional `info.tradeName`: the provider's official registration identifier, for example the `organizationIdentifier` of its certificates such as `VATDE-123456789`. The annexes require it where such an identifier exists; EUDIPLO cannot tell, so it is optional. It is published for every profile when set.
- For a wallet provider, `walletSolution` (Table E.3): `name`, published as `ServiceName` of both services, and `uniqueIdentifier`, the reference number of the wallet solution as the Commission publishes it in the Official Journal, written as an absolute URI such as a URN and published in the `ServiceUniqueIdentifier` extension of both services. Other profiles refuse `walletSolution`.

A list of these two profiles passes the profile validation of `@owf/eudi-lote` (`validateLoteProfile` with `EuPidProvidersList` or `EuWalletProvidersList`). `HistoricalInformationPeriod` is never set.

### Identifiers of attestation provider lists

The identifiers of `eaa-providers` are EUDIPLO-defined: they use ETSI's `http://uri.etsi.org/19602/` namespace, but ETSI TS 119 602 V1.1.1 registers list types, status approaches and scheme rules only for its annexes D to I (Annex C.2), and its clause 6.6.1 expects a URI registered and described by the scheme operator or another entity. A scheme or rulebook that defines its own URIs sets them in `identifiers`; every field is optional and an absolute URI, and only an `eaa-providers` list takes it:

| `identifiers` field | Published as | Default |
| --- | --- | --- |
| `loteType` | `LoTEType` | `http://uri.etsi.org/19602/LoTEType/EUEAAProvidersList` |
| `statusDeterminationApproach` | `StatusDeterminationApproach` | `http://uri.etsi.org/19602/EUEAAProvidersList/StatusDetn/EU` |
| `schemeTypeCommunityRules` | `SchemeTypeCommunityRules`: the policy or rules the providers are approved against | `http://uri.etsi.org/19602/EUEAAProviders/schemerules/EU` |
| `issuanceServiceType` | `ServiceTypeIdentifier` of the issuer certificates | `http://uri.etsi.org/19602/SvcType/EAA/Issuance` |
| `revocationServiceType` | `ServiceTypeIdentifier` of the revocation certificates | `http://uri.etsi.org/19602/SvcType/EAA/Revocation` |

These defaults are the URIs EUDIPLO has published since 8.0, kept so that wallets and verifiers that match them exactly keep working. `@owf/eudi-lote` 0.8.0 checks a list of the same `LoTEType` against other URIs (`.../EAAProvidersList/StatusDetn/EU`, `.../EAAProvidersList/schemerules/EU` and a `TEInformationURI` with `.../ListOfTrustedEntities/EAAProvider/`), so an `eaa-providers` list does not pass its `EuEaaProvidersList` profile. Neither set is registered: draft ETSI EN 319 602 V1.1.3 adds only a generic issuance type `http://uri.etsi.org/19602/commons/EAA` and still has no EAA list type, status determination approach, scheme rules or revocation type. EUDIPLO keeps its defaults until a published ETSI document registers them, and switches the issuance default to `commons/EAA` once the EN is published. EAA issuers are not published under the Pub-EAA profile (Annex H), which is for public sector bodies notified by a Member State.

Wallets and verifiers compare these URIs exactly. EUDIPLO's own presentation checks accept only the issuance types in [How a trust list is used](trust-lists.md#how-a-trust-list-is-used), so a list with another `issuanceServiceType` is read, but EUDIPLO itself trusts none of its issuers: presentations against it fail as for an issuer not on the list.

The EUDIPLO verifier reads a credential whose issuer is listed under `PID/Issuance` as a PID, so a PID without status information whose validity period is longer than 24 hours is rejected under `statusCheckMode: strict` ([`statusCheckMode`](../reference/presentation-configuration.md)).

### Changing the profile

An update may change the profile. The list then publishes another type and other service types, so tell the wallets and verifiers that use it; leaving `wallet-providers` removes the wallet solutions. While the issuance configuration checks wallet and key attestations against a list that publishes wallet providers (`walletProviderTrustLists`, also of an authorization server), `PUT` refuses another profile with `409` and the code `TRUST_LIST_PROFILE_IN_USE`, naming the configuration in `message` and `references` like [a refused delete](trust-lists.md#delete-a-trust-list). Remove the reference first, or keep `wallet-providers`. A [configuration bundle or config folder](../operate/configuration-as-code.md#plan-and-import) that changes such a list fails when it is applied. The Web Client says under **Profile** what the change does, and that saving is refused while the issuance configuration uses the list.

## Scheme information

Every list carries explicit scheme information (ETSI TS 119 602 clause 6.3.0, Table 1), from `scheme`, in English:

| `scheme` field | Published as | |
| --- | --- | --- |
| `name` | `SchemeName`, as `EU:<name>` (clause 6.3.6, `EU` being the list's `SchemeTerritory`) | required, at most 512 characters; unique among the schemes of the operator, without a territory prefix |
| `operatorName` | `SchemeOperatorName` (clause 6.3.4) | defaults to the tenant name |
| `operatorAddress` | `SchemeOperatorAddress` (clause 6.3.5): `streetAddress`, `locality`, `postalCode` and `country` as postal address, `contactUri` (e-mail address, published as `mailto:`), `website` and `phone` (published as `tel:`) as electronic address | required: `streetAddress`, `country`, `contactUri`, `website`; the formats are those of the entity info, text fields at most 512 characters |
| `informationUri` | first `SchemeInformationURI` (clause 6.3.7): where users find information about the scheme and the list | required on `pid-providers` and `wallet-providers` lists; an `eaa-providers` list without one publishes its public URL, `<PUBLIC_URL>/issuers/<tenant>/trust-list/<id>` |
| `previousVersionsUri` | second `SchemeInformationURI`: where all previous instances of the list can be retrieved | `pid-providers` and `wallet-providers` lists publish the [public versions endpoint](#previous-versions) without one; optional on `eaa-providers` lists |
| `policyUri` or `legalNotice` | `PolicyOrLegalNotice` (clause 6.3.11): `LoTEPolicy` with the URI, or `LoTELegalNotice` with the text (at most 8,192 characters) | exactly one of them is required |

`SchemeTerritory` is always `EU`. Clause 6.8.0 expects the certificate that signs the list to name the scheme territory as its country (`C`) and the scheme operator as its organization (`O`). EUDIPLO signs with the tenant's `trustList` key chain and does not enforce this: a create or update whose signing certificate names another country or organization succeeds and lists the difference in `warnings` of the response, which the Web Client shows after saving ([Protocols](../reference/protocols.md#trust)).

In the Web Client, the **Profile** select is under **Basic Information**, the scheme fields are in the **Scheme Information** section, the **Identifiers** section appears for `eaa-providers`, and a wallet providers entity has a **Wallet Solution** group. Fields of another profile or policy kind are disabled, so they neither block saving nor are sent.

## Previous versions

EUDIPLO keeps every version an update or renewal replaced ([Validity and renewal](trust-lists.md#validity-and-renewal)) and serves them without authentication, next to the list:

- `GET /issuers/{tenantId}/trust-list/{id}/versions` lists them, newest first: `[{ "sequenceNumber": 3, "url": "<PUBLIC_URL>/issuers/<tenant>/trust-list/<id>/versions/3" }, ...]`. The current version is the list itself.
- `GET /issuers/{tenantId}/trust-list/{id}/versions/{sequenceNumber}` returns the signed JWT of that version.

Both answer `404` for a list or version the tenant does not have. A list that is deleted loses its versions; a list created anew starts again at sequence number 1.

## Lists stored by 10.x

A list stored by 10.x has no scheme information and, for a wallet providers list, no wallet solution. Up to 10.x a list was a wallet providers list only when every entity had `providerType` `wallet-provider`; 11.0 gives each stored list that profile, every other list `eaa-providers`, and removes `providerType`. Such a list is not rebuilt: it stays published with its 10.x content, and renewals keep re-issuing that content, until an update supplies what it lacks.

`GET /api/trust-list/{id}` lists that in `upgradeIssues`, each with `path`, a dotted string such as `entities.0.walletSolution` or `scheme`, `code` and `message`. The Web Client shows them on the list's page, marks the list on the overview (**Needs update**) and marks the fields on the edit form, and the startup log names the lists once. Codes:

| `code` | On |
| --- | --- |
| `TRUST_LIST_SCHEME_MISSING` | every such list |
| `TRUST_LIST_WALLET_SOLUTION_MISSING`, `TRUST_LIST_ENTITY_COUNTRY_MISSING`, `TRUST_LIST_ENTITY_PHONE_MISSING`, `TRUST_LIST_ENTITY_STREET_ADDRESS_MISSING`, `TRUST_LIST_ENTITY_URI_MISSING` | each entity of a wallet providers list that lacks the field |
| `TRUST_LIST_PROFILE_MIXED` | a list that mixed wallet and attestation providers; it keeps its `providerType` values |

Split a mixed list into one list per profile. Until then, the Web Client labels its wallet providers **Wallet provider (10.x)** and asks once before saving it with both kinds under one profile. The first successful update publishes a list to the current rules and clears `upgradeIssues`. A 10.x list of PID issuers becomes `eaa-providers`; change its profile to `pid-providers` to publish it under Annex D.

Until it is updated, such a list exports (**Download configuration**, `GET /api/trust-list/{id}/export`, bundle exports) without `scheme`, a mixed one with the `providerType` of its entities. That export does not import, into this or another instance, until the fields are added: the import refuses it at `["scheme"]`.
