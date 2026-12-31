---
title: Issuance Under the Hood
description: How EUDIPLO runs an OID4VCI issuance, from the offer to the wallet notification.
---

# Issuance under the hood

This page explains what EUDIPLO does during an OID4VCI issuance: the message flow, how the credential endpoint processes a request, deferred issuance and the session states. To set up issuance, start with the [issuance guides](../issuance/index.md); supported features are listed in [Supported protocols](../reference/protocols.md).

## Flow

```mermaid
---
config:
  sequence:
    wrap: true
    width: 110
    actorMargin: 20
---
sequenceDiagram
    participant BE as Your backend
    participant E as EUDIPLO
    participant W as Wallet
    participant AS as Authorization server
    participant CS as Claim source

    BE->>E: POST /api/issuer/offer
    E-->>BE: offer URI, session ID
    BE-->>W: QR code or deep link
    W->>E: GET credential offer (by reference)
    alt Pre-authorized code
        W->>E: POST token (pre-authorized code, tx_code)
        E-->>W: access token
    else Authorization code
        W->>AS: PAR (PKCE S256, DPoP), authorize
        AS-->>W: authorization code
        W->>AS: POST token (code_verifier, DPoP)
        AS-->>W: access token
    end
    W->>E: POST nonce
    W->>E: POST credential (access token, key proofs if required)
    E->>CS: claims (attribute provider or webhook, if configured)
    E-->>W: credential(s), notification_id
    W->>E: POST notification (credential_accepted)
    E->>BE: notification webhook
```

The offer names the credential configurations and, for the authorization code flow, carries a random `issuer_state`, which is not the session ID. For the built-in, chained and OID4VP-based servers, "authorization server" is EUDIPLO itself; only an external server issues its own tokens.

## Authorization servers

How the wallet obtains its access token depends on the authorization server the offer uses. Configuration and endpoints are in [Authorization servers](../issuance/authorization-servers.md).

| Type       | User authentication                                       | Token issued by | Token carries the session as          | Wallet attestation |
| ---------- | --------------------------------------------------------- | --------------- | ------------------------------------- | ------------------ |
| `built-in` | None (pre-authorized code, or authorization code without login; optional interactive authorization) | EUDIPLO | Session ID in `sub`      | ✅                 |
| `external` | Your OAuth 2.0 server                                     | External server | The claim named in `sessionBinding.claim` | ❌             |
| `chained`  | An upstream OpenID Connect provider, through EUDIPLO      | EUDIPLO         | Session ID in claim `issuer_state`    | ✅                 |
| `oid4vp`   | Presentation of another credential                        | EUDIPLO         | Session ID in claim `issuer_state`    | ✅                 |

With the built-in server, the token response carries `authorization_details` with `credential_identifiers` when the authorization request named a configuration in `authorization_details`, and for a pre-authorized code; the chained and OID4VP-based servers do the same for an authorization request that names configurations. An authorization request by `scope` alone gets none, so the wallet requests the credential by `credential_configuration_id` (OpenID4VCI 1.0, Sections 6.2 and 8.2). The access token carries the configurations either way, and the credential endpoint accepts either parameter. They are the configurations the request names in `authorization_details` or by [`scope`](#requests-by-scope), never one outside the offer; a request that names none gets the whole offer. The pushed authorization request is refused with `invalid_authorization_details` (RFC 9396) if its `authorization_details` name a configuration outside the offer, an unknown or disabled one or one that [only other authorization servers may authorize](../issuance/credential-configuration.md#limit-the-authorization-servers), hold an entry that is not an `openid_credential` entry with a `credential_configuration_id`, are not a JSON array, or hold more than 64 entries. The pushed authorization requests of the chained and OID4VP-based servers and the interactive authorization endpoint apply the same checks. An empty array names no configuration. A wallet-initiated request without an offer gets only the existing, enabled configurations it names, and is refused with `invalid_scope` if it names none. The built-in server accepts such requests from any redirect URI, except for configurations with [`iaeActions`](#interactive-authorization); the chained and OID4VP-based servers only from the redirect URIs in [`walletInitiatedRedirectUris`](../issuance/authorization-servers.md#wallet-initiated-requests).

### Requests by scope

A credential configuration can publish a `scope` ([`config.scope`](../reference/credential-configuration.md)). A wallet that requests it gets a token for the enabled configurations with that value (OpenID4VCI 1.0, Section 5.1.2). The built-in, chained and OID4VP-based servers and the interactive authorization endpoint apply the same rules when the request arrives; a later change of a configuration's `scope` does not change a grant. Only pushed authorization requests can start without an offer.

| Request | The token covers |
| --- | --- |
| One or several scope values | Every enabled configuration with one of them, limited to the offer and to those the [authorization server may authorize](../issuance/credential-configuration.md#limit-the-authorization-servers). Several configurations may share a value. |
| Values no enabled configuration has, such as `openid` | They are ignored, like the value of a disabled configuration. If no value is left, the request gets the whole offer; a pushed authorization request without an offer is refused with `invalid_scope`. |
| Only values of configurations outside the offer | Refused with `invalid_scope`. |
| `scope` and `authorization_details` | The configurations of both. If `authorization_details` names a configuration with the requested value, only the named ones count for that value. |

If the request sent a `scope`, the token response returns the granted values in `scope`, unless no granted configuration has one. A refresh response of the built-in server with `refreshTokenClaims: "token"` leaves it out. A configuration without `config.scope` can only be requested with `authorization_details`, or by a request that gets the whole offer. The same applies to a `config.scope` with a space, because OAuth separates scope values by spaces.

### Codes and refresh tokens

Codes work once. The first successful token request at the built-in, a chained or an OID4VP-based server also redeems the offer, so none of its codes can be redeemed again (`invalid_grant`), see [Single use](../issuance/credential-offers.md#single-use). Refresh tokens stay usable afterwards.

### Interactive authorization

The built-in server can run an interactive authorization ([experimental](../issuance/interactive-authorization.md)). The wallet calls `POST /issuers/{tenant}/authorize/interactive` with `interaction_types_supported` and a PKCE `S256` challenge. EUDIPLO opens an auth session and returns the first of the actions (`iaeActions`) of every credential configuration the access token will cover ([which ones](../issuance/interactive-authorization.md#1-configure-the-actions)): an OpenID4VP presentation, or a redirect to a web page that your backend completes. The wallet works through the actions in order and receives an authorization code after the last one. A pushed authorization request to the built-in server for a configuration with `iaeActions` is refused with `invalid_request`, so the actions cannot be skipped there.

A presentation step is verified like any OID4VP response, and the verified credentials are passed to the attribute provider when the credential is issued. Without configured actions, EUDIPLO falls back to the wallet's preference: a presentation of the tenant's first presentation configuration if the wallet supports it, otherwise a web redirect.

## Credential endpoint

`POST /issuers/{tenant}/vci/credential` runs these steps for each request:

1. **Decrypt.** An encrypted request (`application/jwt`) is decrypted with the tenant's `encrypt` key chain, whose public key is published in the issuer metadata. Its JWE header is checked first, against the rules in [Encryption flags](../issuance/issuance-configuration.md#encryption-flags). A header that breaks them, and a JWE that does not decrypt, are refused with `invalid_encryption_parameters`; a decrypted request that is not JSON with `invalid_credential_request`, as is a plain `application/json` body that is not a JSON object or array, at the deferred credential endpoint too. A failure on the issuer's side while decrypting, such as a private key that cannot be loaded, is answered with HTTP 500.
2. **Validate the request.** The `credential_configuration_id` must exist, and requested response encryption must use a supported algorithm and is accepted only in an encrypted request. With `credentialRequestEncryption`, plain requests are rejected (see [Encryption flags](../issuance/issuance-configuration.md#encryption-flags)).
3. **Verify the access token.** Signature against the issuing server's keys, audience, expiry, and the DPoP proof. With `dPopRequired`, bearer tokens are rejected.
4. **Authorize the credential.** A token with `authorization_details` covers only the configurations listed there (a `credential_identifier` is resolved the same way), and the proof type must be one of the configuration's `proofTypesSupported`. A configuration that needs no key proof (an SD-JWT VC without `keyBinding` and without `keyAttestationsRequired`, see [Credential configuration](../issuance/credential-configuration.md#4-choose-key-binding-and-proofs)) takes the request without `proofs` and ignores proofs sent anyway; steps 7 and 8 then skip nonces and proofs and sign one credential bound to no key.
5. **Find the session and resolve claims.** The session comes from the token (see the table above). A token of an external server without `authorization_details` covers only the configurations of its offer ([External](../issuance/authorization-servers.md#external)). Claims come from the offer, a claims webhook or the attribute provider, together with the user identity from the token; [Claims](../issuance/claims.md) explains the order.
6. **Defer, if requested.** If the claim source answers `deferred`, or the credential configuration has `approval`, EUDIPLO stops here (see [Deferred issuance](#deferred-issuance)).
7. **Consume nonces.** Each proof must carry a nonce from the nonce endpoint; a nonce works once.
8. **Issue.** EUDIPLO verifies the key proofs, and key attestations against the issuance configuration's wallet-provider trust lists and their status list or identifier list entry, which `strict` requires ([Key attestation](../trust/attestation.md#3-require-key-attestation)), validates the claims against the configuration's `fields`, and signs one credential per holder key with the configuration's `attestation` key chain. With status management, each credential gets a status-list entry.
9. **Respond.** EUDIPLO records a `notification_id`, moves the session to `fetched` on the first issuance, and returns the credentials, encrypted if the wallet asked for it.

A batch is one request with several proofs; the issuer metadata advertises `batch_credential_issuance` when `batchSize` is greater than 1.

### Single active credential

With `activeCredentials` enabled, a subject keeps only one active set of credentials per credential configuration. EUDIPLO derives two HMAC fingerprints from the at-rest encryption root key (with separate HKDF-derived keys): one from tenant, configuration, `iss` and `sub` of the user identity, and one from the access token. It stores only these digests, never the raw subject or token.

All credentials issued with the same access token form one issuance set. When a different access token for the same subject issues its first credential, EUDIPLO allocates the new status entry first and then revokes every entry of the previous set. The policy therefore needs status management and a stable `iss`/`sub` from the authorization server, and replacing the encryption root key breaks the link to earlier sets. Deferred transactions keep the issuance set of their original token. See [Credential configuration](../issuance/credential-configuration.md) for when to use it.

## Deferred issuance

Deferred issuance separates the credential request from the decision to issue, for example for a manual approval.

```mermaid
---
config:
  sequence:
    wrap: true
    width: 150
    actorMargin: 50
---
sequenceDiagram
    participant W as Wallet
    participant E as EUDIPLO
    participant BE as Your backend

    W->>E: POST credential
    E->>BE: claims request
    BE-->>E: deferred: true
    E-->>W: transaction_id, interval
    loop until ready
        W->>E: POST deferred_credential
        E-->>W: 202 transaction_id, interval
    end
    BE->>E: POST /api/issuer/deferred/{transactionId}/complete (claims)
    W->>E: POST deferred_credential
    E-->>W: credential
```

When the claim source answers `deferred`, or the credential configuration has `approval`, EUDIPLO verifies the key proof and consumes its nonce, if the configuration needs one, and stores a transaction with the holder key, valid for 24 hours. Deferred issuance binds at most one holder key: none for a configuration that needs no key proof. Your backend later completes the transaction with the claims, which signs the credential immediately unless the configuration requires approval, or fails it. With `approval`, the resolved claims wait as a dataset until a person with `issuance:approve` approves or rejects it ([Approve before issuance](../issuance/deferred-issuance.md#approve-before-issuance)). The wallet polls `POST /issuers/{tenant}/vci/deferred_credential` with an access token of the same session and can retrieve a ready credential once. The poll follows the encryption rules of the credential endpoint ([Encryption flags](../issuance/issuance-configuration.md#encryption-flags)). A transaction moves from `pending` to `ready` and `retrieved`, or ends as `failed`, `rejected` or `expired`. Steps and API: [Deferred issuance](../issuance/deferred-issuance.md).

## Session states

```mermaid
stateDiagram-v2
    [*] --> active: offer created
    active --> fetched: first credential issued
    active --> expired: not redeemed before expiresAt
    fetched --> completed: credential_accepted
    fetched --> failed: credential_failure or credential_deleted
    completed --> [*]
    failed --> [*]
    expired --> [*]
```

Authorization and token exchange do not change the status. An offer without `offerLifetimeSeconds` (on the offer or in the issuance configuration) has no `expiresAt`. Once redeemed, a session no longer expires, so a wallet holding tokens can keep requesting credentials. The first notification of the session sets the final status; later notifications, for another credential or a repeated one, are recorded and forwarded but do not change it. If the wallet never calls it, the session stays `fetched` until retention cleanup. Rules shared with presentations are on [Sessions](sessions.md).
