---
title: Claim sources and authentic sources
sidebar_label: Authentic sources
description: Per-claim source rules with freshness, deferral and evidence, and the ETSI TS 119 478 connector for authentic sources.
---

# Claim sources and authentic sources

A credential configuration can take each claim from its own sources: per claim, it names the sources that may supply it, in order, how old a value may be, and what happens when no source answers. Each source call is recorded in the [event register](../reference/event-register.md), without claim values, so an auditor can follow in one [tenant export](../reference/tenant-export.md) which source supplied each attribute.

**Prerequisites:** the sources: [attribute providers](attribute-provider.md) of the tenant.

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
| `claims[].sources` | Permitted sources, tried in order: `{ "type": "attributeProvider", "id": "<attribute provider ID>" }`. |
| `claims[].maxAgeSeconds` | A value older than this is not used, measured from the time the source says it retrieved the data. |
| `claims[].onMissing` | `fail` (default): the credential request fails with `credential_request_denied`, naming the claims. `defer`: the wallet gets a [deferred](deferred-issuance.md) transaction. `omit`: the credential is issued without the claim. |
| `deferInterval` | Polling interval in seconds suggested to the wallet when a rule defers; default 5. |

When the wallet requests the credential, EUDIPLO:

1. calls each source at most once, with the [attribute provider request](../reference/attribute-provider-api.md) it sends today,
2. per claim, takes the value of the first permitted source that supplies one that is recent enough. A source that errors, times out or is blocked by the outbound URL policy counts as unavailable, and the next one is tried; an attribute provider's deferred answer counts as no value,
3. applies `onMissing` to every claim no source supplied: one `fail` fails the request, otherwise one `defer` defers it,
4. issues the claims over the `defaultValue`s of the configuration's fields. Claims without a rule keep their default; a rule's claim is never taken from the default.

Claims a source returns that its rules do not ask it for are ignored. An offer that supplies claims or a claim source of its own (`credentialClaims`) replaces the rules for its session. The [subject-binding check](attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) compares the merged claims; with a subject-binding rule, every attribute provider whose value is issued must carry `session` in its answer.

### How old a value is

An attribute provider can say when it retrieved the data with `retrieved_at`, an RFC 3339 date-time, next to the claims ([Attribute provider API](../reference/attribute-provider-api.md#response)). Without it, the data counts as retrieved when the answer arrived. A `retrieved_at` that is not an RFC 3339 date-time makes every value of that answer too old for a rule with `maxAgeSeconds`.

## Evidence

Every source call is recorded as `claim_source.called`: the source, the interface (`claims` for an attribute provider), when the source retrieved the data, whether it answered, deferred or failed, the dotted paths of the claims it supplied, and a keyed digest of its answer. Claim values are not recorded. A failed call records the error as `reason`. Configurations without rules record the call of their one attribute provider or offer webhook the same way. The events are covered by the register's [verification](../concepts/event-register.md), the tenant export, retention and legal holds.
