---
title: Issuance policies
---

import SchemaReference from "@site/src/components/SchemaReference";

An issuance policy names the rules under which credentials are issued and gives them an identifier: an OID, as an attestation provider publishes it for the policy it issues under (ETSI TS 119 471 sets the requirements for such policies). Credential configurations reference a policy with `policyId`. EUDIPLO then:

- refuses a credential configuration, an issuance configuration or a policy change that contradicts a rule, with a message that names the rule;
- adds the policy OID to every credential issued under it;
- records the policy ID and version on every session that issues under it;
- keeps every version of the policy readable.

The rules are declarative: each one checks a setting that EUDIPLO already has. Checks that need code, such as a lookup in your own records, stay with the [attribute provider](attribute-provider.md). Credential configurations without `policyId` are issued as before.

**Prerequisites:** a client with the `issuance:manage` role (`issuance:read` lists and reads policies).

## 1. Create a policy

```json
{
  "id": "qeaa",
  "oid": "1.3.6.1.4.1.99999.1.1",
  "description": "Attestations of membership, issued under policy 1.1",
  "rules": {
    "requiredPresentationConfigId": "pid",
    "keyAttestationRequired": true,
    "acceptedKeyStorageLevels": ["iso_18045_high"],
    "maxCredentialLifetimeSeconds": 31536000,
    "statusManagementRequired": true,
    "issuanceMode": "immediate"
  }
}
```

```bash
curl -X POST "$EUDIPLO_URL/api/issuer/policies" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d @qeaa.json
```

In the Web Client, open **Issuance Policies** and choose **Create issuance policy**. `id` may contain letters, digits, `.`, `_` and `-`. `oid` is an object identifier in dotted decimal notation. The response carries `version: 1`.

## 2. Choose the rules

Every rule is optional; a rule that is not set restricts nothing.

| Rule | A credential configuration under the policy must … |
| --- | --- |
| `requiredPresentationConfigId` | list this presentation configuration as an `openid4vp_presentation` step in `iaeActions`, so that the wallet presents it (for example the PID) before issuance ([Interactive authorization](interactive-authorization.md)). The credential request is refused with `credential_request_denied` unless the wallet completed that step with a verified presentation in the session, so an authorization server that does not run interactive authorization (`external`, `chained`, `oid4vp`), or a wallet-initiated flow without `issuer_state`, cannot issue such a credential. A `pre_authorized_code` offer for such a configuration is refused with `400` when it is created |
| `keyAttestationRequired` | set `config.keyAttestationsRequired` |
| `acceptedKeyStorageLevels` | require key attestations whose `config.keyAttestationsRequired.key_storage` names one or more of these levels and no other |
| `maxCredentialLifetimeSeconds` | set `lifeTime` to at most this many seconds; an offer's [`credentialLifetimeSeconds`](credential-offers.md#credential-lifetime) is capped by it too |
| `statusManagementRequired` | set `statusManagement: true`, so that its credentials can be revoked |
| `issuanceMode` | `deferred`: have an `attributeProviderId`, whose answer defers issuance ([Deferred issuance](deferred-issuance.md)). `immediate`: have no [`approval`](deferred-issuance.md#approve-before-issuance); a credential request that would be deferred is refused with `credential_request_denied`, whether the attribute provider defers or a [`subjectBinding`](attribute-provider.md#check-that-the-claims-belong-to-the-presented-person) action `defer` holds it for review. `deferred-with-approval`: have [`approval`](deferred-issuance.md#approve-before-issuance), so every credential waits for a person with `issuance:approve`. The policy does not require the four-eyes rule; set `approval.fourEyes` on the credential configuration |

Two rules check the [issuance configuration](issuance-configuration.md) of the tenant instead, as soon as a credential configuration references the policy. A tenant without a stored issuance configuration is checked with the defaults, which require no wallet attestation:

| Rule | The issuance configuration must … |
| --- | --- |
| `walletAttestationRequired` | require a wallet attestation (`walletAttestationRequired: true`) at the issuance level and at every enabled authorization server, and have no enabled `external` authorization server, where EUDIPLO cannot require one |
| `acceptedWalletProviderTrustListIds` | name one or more of these managed trust lists (by `trustListId`) and no other wallet provider trust list, at the issuance level and at every enabled authorization server (one without its own inherits the issuance-level lists), and have no enabled `external` authorization server |

All fields of a policy:

<SchemaReference name="issuance-policy" mode="table" />

## 3. Reference the policy

Set `policyId` on a credential configuration ([Credential configuration](credential-configuration.md)):

```json
{
  "id": "membership",
  "policyId": "qeaa",
  "statusManagement": true,
  "lifeTime": 2592000,
  "...": "..."
}
```

A `policyId` that names no policy of the tenant is refused with `400`. A configuration that contradicts its policy is refused with `400` too, for example:

```text
Credential configuration "membership" contradicts issuance policy "qeaa": maxCredentialLifetimeSeconds: lifeTime must be at most 31536000 seconds, but is 63072000; statusManagementRequired: statusManagement must be true.
```

The check runs whichever side changes: a new credential configuration or a change to one, a change to the policy's rules, and a change to the issuance configuration. A policy that credential configurations still reference cannot be deleted (`409`).

## What the credential and the session carry

Every credential issued under a policy carries its OID:

- **SD-JWT VC:** the claim `credential_policy_oid`, always disclosed;
- **mDOC:** the data element `credential_policy_oid` in the namespace `dev.eudiplo.policy.1`. The document type's own namespace (such as `org.iso.18013.5.1`) holds only the data elements its specification defines.

`credential_policy_oid` is a name of EUDIPLO: no specification defines a claim for the policy OID, so verifiers have to know it. The elements a qualified attestation of attributes must carry are mapped in [QEAA profile mapping](../reference/qeaa-profile.md). A credential configuration that references a policy may not define a field with this name, or in the namespace `dev.eudiplo.policy.1`.

The [session](../concepts/sessions.md) records, per credential configuration with a policy, the policy ID, its version and the OID in `issuancePolicies`:

```json
"issuancePolicies": [
  { "credentialConfigurationId": "membership", "policyId": "qeaa", "version": 2, "oid": "1.3.6.1.4.1.99999.1.1" }
]
```

The [event register](../reference/event-register.md) records the same: `offer.created` names the policy and version of each configuration, and `credential.prepared` the policy, version and OID a credential was signed under. The session entry is written when the offer is created and updated to the version that applies when the wallet requests the credential; the credential carries the OID of that entry, also when it is issued later ([deferred](deferred-issuance.md)). A credential configuration whose policy no longer exists is not issued; the wallet gets `credential_request_denied`.

## Versions

Change a policy with `PATCH /api/issuer/policies/{id}` and delete it with `DELETE /api/issuer/policies/{id}`. `rules` replaces the stored rules as a whole: send every rule the policy keeps. A change of `oid` or `rules` stores a new version; a new `description` keeps the version. `GET /api/issuer/policies/{id}/versions` lists every version with its rules and the time it was stored, oldest first, and `GET /api/issuer/policies/{id}/versions/{version}` returns one. The versions stay readable after the policy was deleted, so that a version a session recorded can still be looked up, and a policy created again under the same ID continues the numbering.

The version counts the changes on this instance; it is not part of the configuration file. Publish a new OID when the published policy changes, and the version tells the revisions of the rules apart.

## Manage policies as files

Policies are part of the configuration format as the kind `IssuancePolicy` (folder `issuance/policies/`, see [Configuration bundle format](../reference/config-bundle-format.md)):

```json
{
  "$schema": "https://eudiplo.dev/schemas/v2/IssuancePolicyConfigFile.schema.json",
  "spec": {
    "id": "qeaa",
    "oid": "1.3.6.1.4.1.99999.1.1",
    "rules": { "statusManagementRequired": true }
  }
}
```

Imports apply policies before the issuance configuration and the credential configurations. The import plan refuses a bundle whose policies and configurations contradict each other once it is applied (`ISSUANCE_POLICY_VIOLATION`), and one that deletes a policy that a kept credential configuration references.
