/**
 * The event types of the event register, with the `details` each records.
 * Documented in `apps/docs/docs/reference/event-register.md`, which lists
 * the same types and details.
 *
 * To add a type, add an entry here and to that page. Types are
 * `<subject>.<what happened>`; an existing type keeps its name and the
 * meaning of its details, so older registers stay readable. Details hold
 * identifiers, outcomes and digests only: never secrets, tokens, keys or
 * claim values. Record content with `digestOf`, or with
 * `EventRecorder.keyedDigest` when it can be guessed, as claims can.
 */
const EVENT_TYPES = {
    "offer.created":
        "A credential offer was created. Details: `credentialConfigurationIds`, `flow`, `txCode` (whether a transaction code is required), `authorizationServer`, `credentialConfigVersions` (`credentialConfigurationId`, `version`), `issuancePolicies` (`credentialConfigurationId`, `policyId`, `version`) for configurations under an issuance policy, and `credentialLifetimeSeconds` (seconds per credential configuration) when the offer shortens the credential lifetime.",
    "authorization.completed":
        "The wallet's authorization finished and an authorization code was issued. Details: `method` (`built_in`, `interactive`, `chained`, `presentation`), `authorizationServerId` for `presentation`.",
    "presentation.requested":
        "A presentation was requested with `POST /verifier/offer`, recorded before the request is returned. Details: `presentationConfigId`, `configurationDigest` (keyed digest of the presentation configuration), `protocol` (`openid4vp`, `iso-18013-7`), `requestedBy` (`type`: `client`, `user` or `system`, and `clientId`, for a user the client they used, null when none is known; the user is in the audit log), `requestedClaims` (per credential query `id`, `format`, `types` and `claims`: the dotted claim paths, null when the query names none; cut at about 16 KB, then with `requestedClaimsTruncated`: true). Values a claim must have and transaction data are not recorded.",
    "presentation.verified":
        "A presentation that authorization required was checked. Details: `step`, `presentationSessionId`, `checks` (`signature`, `trust`, `status`, `keyBinding`, `nonce`) on success, always `passed`, also where the configuration lifts the trust or the status check.",
    "presentation.accepted":
        "The verifier accepted a presentation requested with `POST /verifier/offer` or by an OpenID Connect sign-in. Details: `presentationConfigId`, `configurationDigest` (null if it could not be computed), `protocol`, `requestedBy` (`type` also `oidc_client`) and `requestedClaims` as in `presentation.requested`, from the configuration the presentation was checked against; `checks` (`signature`, `trust`, `status`, `keyBinding`, `nonce`: `passed`; `trust` also `not_checked`, `status` also `best_effort` or `not_checked`, as the configuration allows). What the wallet disclosed is not recorded.",
    "presentation.rejected":
        "A presentation requested with `POST /verifier/offer` failed: the wallet answered with an error or the verifier refused the presentation. Outcome `failure`, once per session. Details: `presentationConfigId`, `source` (`wallet`, `verifier`), `error` (a verification failure code, or the registered error code of the wallet, `wallet_other` for any other).",
    "presentation.result_delivered":
        "The webhook accepted the `presentation.result` event of an accepted presentation, which carries the presented claims. Outcome `failure` when the event was given up. Redelivering the event or resuming its paused endpoint adds a further one with the same `webhookEventId`; one `success` among them means that the webhook accepted the result. Details: `presentationConfigId`, `webhookEventId`, `target` (`endpoint`, or `inline` for the webhook of the request, whose URL is not recorded), `webhookEndpointId` for an endpoint, `attempts` on success.",
    "wallet_attestation.checked":
        "The wallet's client attestation was checked. Details: `endpoint` (`par`, `token`), `walletProvider` (the `iss` of an accepted attestation, null for a refused one), `walletInstanceStatus` (whether it carries a status reference), `authorizationServer` for the chained and the presentation-based server.",
    "token.issued":
        "An access token was issued. Details: `grantType`, `dpopBound`, `refreshToken` (whether one was issued), `authorizationServer` for the chained and the presentation-based server.",
    "credential.requested":
        "A credential request with a valid access token arrived. Details: `credentialConfigurationId`, `proofType`, `proofCount`, `deferred`.",
    "key_attestation.checked":
        "The key attestation requirements of the credential configuration were checked for one key proof. Details: `credentialConfigurationId`, `present`, `keyStorage`, `userAuthentication`, `attestedKeys` (number of keys).",
    "credential.prepared":
        "The credential payload was assembled, right before signing. Details: `credentialConfigurationId`, `format`, `payloadDigest` (of the payload to sign), `configurationDigest` (of the credential configuration as applied), `configurationVersion` (the version of the credential configuration as applied), `statusList` (`uri`, `index`) when the credential has a status, `issuancePolicy` (`id`, `version`, `oid`) when the configuration is under an issuance policy, `lifetimeSeconds` and `lifetimeSource` (`offer`, `configuration` or `default`; both null for an SD-JWT VC without `lifeTime` and offer lifetime): the credential lifetime before rounding and the caps of the claim source, the maintenance period and the signing certificate; `sourceValidUntil` (the end of validity the claim source gave with `valid_until`, else null).",
    "credential.signed":
        "The signing call returned. Details: `credentialConfigurationId`, `format`, `keyChainId`, `kmsProvider`, `algorithm`, `credentialDigest` (of the signed credential) on success.",
    "credential.delivered":
        "Credentials were returned to the wallet. Details: `credentialConfigurationId`, `notificationId`, `credentialDigests` (one per credential, as in `credential.signed`).",
    "claim_source.called":
        "A claim source was called for a credential configuration: a source of its claim source rules, an attribute provider (`claims`) or an authentic source (ETSI TS 119 478 `retrieve` or `verify`), or, without rules, its single attribute provider or webhook (`claims`). Outcome `failure` when the call failed; the source then counts as unavailable. Details: `credentialConfigurationId`, `sourceType` (`attributeProvider`, `etsi-119478`, `webhook`), `sourceId` (none for a webhook), `interface` (`claims`, `retrieve`, `verify`), `status` (`answered`, `deferred`, `failed`), `retrievedAt` (when the source retrieved the data), `claims` (dotted paths of the claims the source supplied or checked), `results` (per checked claim, the verification result URI) for `verify`, `attestedBy` (`provider`, `authenticSource`: the legal names an authentic source answer names), `answerDigest` (keyed digest of the answer). Claim values are not recorded.",
    "authentic_source.authorized":
        "The person signed in at an authentic source (ETSI TS 119 478) in the authentic source authorization step, and EUDIPLO received a DPoP-bound access token for the session. Outcome `failure` when the step failed after the callback reached EUDIPLO (refused, wrong issuer, token request failed, ID token not verified). Details: `authenticSourceId`. No token or claim is recorded.",
    "subject_binding.checked":
        "The subject-binding rule of the credential configuration compared the source claims with the presented credential. Outcome `success` for a match, `failure` otherwise, with the differing claim paths as `reason`. Details: `credentialConfigurationId`, `stage` (`credential_request`, `deferred_completion`, `authentic_source`: the holder binding of an authentic source, with `authenticSourceId`), `outcome` (`match`, `mismatch`, `incomplete`), `action` (`issue`, `defer`, `reject`), `credentialQueryId`, `fields` (`presented`, `source`, `result`, and `presentedDigest`, `sourceDigest`: keyed digests, the same as on the session).",
    "deferred.pending":
        "Issuance was deferred; the wallet received a transaction ID. Details: `transactionId`, `credentialConfigurationId`.",
    "deferred.completed":
        "The credential of a deferred transaction was issued, by the operator's completion or its last approval; it is ready for the wallet. Details: `transactionId`, `credentialConfigurationId`.",
    "deferred.failed":
        "A deferred transaction failed: the operator marked it failed or its credential could no longer be issued. Details: `transactionId`, `credentialConfigurationId`.",
    "deferred.approved":
        "A person with `issuance:approve` approved the dataset of a deferred transaction; the approval that completes the required number issues the credential (`deferred.completed`). Details: `transactionId`, `credentialConfigurationId`, `datasetDigest` (keyed digest of the transaction's dataset digest), `approvalsGiven`, `approvalsRequired`. The approver is in the audit log.",
    "deferred.rejected":
        "A person with `issuance:approve` rejected a deferred transaction; the wallet receives `credential_request_denied`. Outcome `failure`. Details: `transactionId`, `credentialConfigurationId`, `datasetDigest` (keyed, as in `deferred.approved`) when the transaction held a dataset, `reason` (the rejection code). The approver and the free text are in the audit log.",
    "deferred.delivered":
        "The wallet fetched the credential of a deferred transaction. Details: `transactionId`, `credentialConfigurationId`, `credentialDigests`.",
    "notification.received":
        "The wallet sent an OID4VCI notification. Details: `notificationId`, `event` (`credential_accepted`, `credential_failure`, `credential_deleted`).",
    "issuance.rejected":
        "The issuer refused a wallet request of a known session. Details: `endpoint` (`token`, `credential`), `error` (the OAuth or OID4VCI error code), `credentialConfigurationId` at the credential endpoint, `authorizationServer` for the token endpoints of the chained and the presentation-based server.",
    "status_list.pushed":
        "Pushing a status list's tokens to the tenant's publication target failed for the first time since the last successful push (outcome `failure`, the error as `reason`), or succeeded after such a failure (outcome `success`). Pushes in between are retried with backoff and logged, not recorded. Details: `statusListId`, `target` (`type`, `endpoint`, `bucket`), `keys` (the object keys), `uri` and `cwtUri` (the URIs credentials reference), `jwtDigest` and `cwtDigest` (of the tokens pushed, the same digests as in the `status_list.published` event of those tokens), `attempts` (failed attempts so far). The publication itself is recorded by `status_list.published`.",
    "credential.status_changed":
        "The status of an issued credential changed in its status list. Details: `statusListId`, `uri`, `listVersion` (the list version the change produced), `index`, `credentialConfigurationId`, `previousStatus`, `status` (0 valid, 1 revoked, 2 suspended, others as the list defines), `cause`, `reason` and `bulkRevocationId` when given.",
    "status_list.published":
        "A status list stored a new token pair (JWT and CWT, signed from the same values) and serves it from then on. Details: `statusListId`, `uri`, `trigger` (`created`, `status_changed`, `refreshed`, `key_chain_changed`, `imported`), `listVersion` (the list version the tokens were signed from), `previousListVersion` (of the list's previous recorded publication, null when there is none or it was not found), `iat`, `exp`, `ttl` (as in the tokens), `jwtDigest` and `cwtDigest` (`sha-256:` of the tokens as served), `changes` (`count`, `firstSequence`, `lastSequence` of the `credential.status_changed` events of the list with a `listVersion` above `previousListVersion` and at most `listVersion`; `eventIds` when there are at most 100).",
    "status_list.reconciled":
        "Reconciling the status lists with the event register changed a status list, for example after a database restore. Details: `statusListId`, `uri`, `reapplied` (`index`, `previousStatus`, `status`, `sequence` of the `credential.status_changed` event re-applied, and `source`: `register` or `export`; at most 1000 per event, more in further events), `reserved` (number of free indexes of issued credentials taken off the free entries), `published` (whether the list was signed again).",
} as const satisfies Record<string, string>;

export type EventType = keyof typeof EVENT_TYPES;

export const EVENT_TYPE_NAMES = Object.keys(EVENT_TYPES) as EventType[];

/**
 * The `checks` of every `presentation.verified` success. Fixed, although the
 * configuration can lift the trust and the status check, which then count as
 * passed here; `presentation.accepted` tells them apart.
 */
export const ALL_PRESENTATION_CHECKS_PASSED = {
    signature: "passed",
    trust: "passed",
    status: "passed",
    keyBinding: "passed",
    nonce: "passed",
} as const;
