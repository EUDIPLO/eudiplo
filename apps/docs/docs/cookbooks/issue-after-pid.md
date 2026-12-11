---
title: "Cookbook: Issue a Credential after a PID Presentation"
sidebar_label: Issue after a PID presentation
---

The wallet user proves who they are by presenting a credential they already hold, usually their PID. EUDIPLO verifies the presentation, hands the presented claims to your attribute provider, and issues a new credential built from them. Use this when a credential must only go to a person who identified with a trusted credential, without a login of their own.

## What you will build

An authorization server of type `oid4vp` named `member-login` that authorizes the wallet with the presentation configuration `membership-check` from [chapter 3](first-presentation.md). After the presentation, EUDIPLO issues a `member-pass` credential: your attribute provider copies `name` and `member_id` from the presented membership credential and adds a `tier` from its own records.

The recipe presents the membership credential so that it runs without a real PID. [Step 6](#step-6-present-a-pid-instead) swaps in a PID.

```mermaid
---
config:
  sequence:
    wrap: true
    width: 120
    actorMargin: 30
---
sequenceDiagram
    participant W as Wallet
    participant E as EUDIPLO (oid4vp AS)
    participant A as Attribute provider
    W->>E: Pushed authorization request (issuer_state, PKCE S256, DPoP)
    W->>E: Open the authorization page
    E->>W: Presentation request of membership-check
    W->>E: Presentation of the membership credential
    E->>W: Authorization code, then access token
    W->>E: Credential request
    E->>A: POST session, credential_configuration_id, identity, credentials
    A-->>E: { "session": ..., "member-pass": { "name": ..., "member_id": ..., "tier": ... } }
    E->>W: Member pass credential
```

## Before you start

- **Starts from:** [Issue and verify](index.md). You need tenant `membership-demo` with the credential signing key chain, the presentation configuration `membership-check`, the HTTPS tunnel to the backend, and a sign-in as `membership-demo-admin`. The wallet holds the `Membership` credential with `Max` and `M-001`.
- A wallet that supports the authorization code flow with pushed authorization requests (PAR), PKCE `S256` and DPoP, and that can present a credential during the authorization: it opens EUDIPLO's authorization page in the phone's browser and follows its **Open wallet** link back into the wallet.
- Node.js 22 or later for the attribute provider, and `curl` and `jq` for the checks.

## Step 1: Define the member pass

Open **Credential Issuance → Credential Configs**, choose **Create credential config** and fill in the wizard as in [chapter 2, step 4](first-credential.md#step-4-define-the-membership-credential), with these values:

| Field             | Value                                  |
| ----------------- | -------------------------------------- |
| Configuration ID  | `member-pass`                          |
| Description       | `Member pass issued after a presentation` |
| Credential Format | `dc+sd-jwt`                            |
| Host VCT Metadata | **No (Custom URI)**                    |
| VCT URI           | `urn:example:member-pass:1`            |
| Display Name      | `Member pass`                          |

On **Claims**, add three fields `name`, `member_id` and `tier`, each of type `string`, **Mandatory** and **Selectively Disclosable** on, and leave **Default Value** empty: the attribute provider supplies every claim. On **Settings**, use the same choices as for `membership`: signing key chain `Membership credential signing`, lifetime **1 day**, **Key Binding** on, **Status Management** off and proof type **JWT** only. Choose **Create Configuration**.

**Checkpoint:** the page of `member-pass` opens with VCT `urn:example:member-pass:1` and the three claims.

## Step 2: Add the oid4vp authorization server

Open **Credential Issuance → Issuer Settings**, choose **Edit** and go to the **Wallet access** tab. Under **Authorization Servers**, choose **Add Authorization Server** and enter:

| Field                  | Value                                 |
| ---------------------- | ------------------------------------- |
| ID                     | `member-login`                        |
| Label                  | `Membership presentation`             |
| Type                   | **OID4VP**                            |
| Require DPoP           | On                                    |
| Verification Config ID | `membership-check`                    |

Keep the built-in server first: pre-authorized offers, such as those of the other recipes, need it. Then choose **Save settings**.

Turn on **Require DPoP** because the issuer setting `dPopRequired`, on by default, makes the credential endpoint accept only DPoP-bound tokens. EUDIPLO requires PAR and PKCE `S256` at this server. Lifetimes and the other fields are in [Authorization servers](../issuance/authorization-servers.md#oid4vp).

<details>
<summary>Equivalent API call</summary>

`POST /api/issuer/config` replaces the whole `authorizationServers` list, so include the built-in server with the ID that `GET /api/issuer/config` shows:

```json
{
    "authorizationServers": [
        { "type": "built-in", "id": "issuer-built-in" },
        {
            "type": "oid4vp",
            "id": "member-login",
            "label": "Membership presentation",
            "presentationConfigId": "membership-check",
            "requireDPoP": true
        }
    ]
}
```

</details>

**Checkpoint:** the authorization server metadata is published:

```bash
curl -s https://YOUR-HTTPS-HOST/.well-known/oauth-authorization-server/issuers/membership-demo/authorization-servers/member-login \
  | jq '{issuer, pushed_authorization_request_endpoint, code_challenge_methods_supported}'
```

`issuer` is `https://YOUR-HTTPS-HOST/issuers/membership-demo/authorization-servers/member-login` and the only code challenge method is `S256`.

## Step 3: Run the attribute provider

Save as `pass-provider.mjs`. It reads the presented membership credential and looks up the tier by member ID:

```js
import { createServer } from 'node:http';

const tiers = { 'M-001': 'gold' };

createServer((req, res) => {
  if (req.headers['x-api-key'] !== process.env.PROVIDER_API_KEY) {
    res.writeHead(401).end();
    return;
  }
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const { session, credential_configuration_id, credentials } = JSON.parse(body);
    // One entry per credential query ID of membership-check.
    const presented = credentials?.find((entry) => entry.id === 'membership')?.values?.[0];
    console.log('presented', presented?.name, presented?.member_id);
    const tier = tiers[presented?.member_id];
    if (!tier) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        session,
        [credential_configuration_id]: { name: presented.name, member_id: presented.member_id, tier },
      })
    );
  });
}).listen(8789, '0.0.0.0');
```

Start it with `PROVIDER_API_KEY=change-me node pass-provider.mjs`. EUDIPLO calls it when the wallet requests the credential and sends the verified claims of the presentation in `credentials`, one entry per credential query ID with the disclosed claims in `values`. `identity` names the authorization server as `iss` and the wallet's client ID as `sub`, so the presented claims are the only data about the person. Return `session` from the request; EUDIPLO refuses an answer for another session. The full contract is in [Attribute provider API](../reference/attribute-provider-api.md).

The provider runs on plain HTTP on your computer, which EUDIPLO's outbound URL policy blocks by default. For this exercise, add `OUTBOUND_URL_ALLOW_HTTP=true` and `OUTBOUND_URL_ALLOW_PRIVATE_NETWORK=true` to `.eudiplo.env`, then run `eudiplo up --instance cookbook`. Never set them in production.

Then open **Credential Issuance → Attribute Providers**, choose **Create attribute provider** and enter ID `member-pass-directory`, name `Member pass directory`, URL `http://host.docker.internal:8789/claims`, **Auth Type** **API Key**, **Header Name** `x-api-key` and **Header Value** `change-me`. Choose **Create**. With Podman, use `host.containers.internal`; with Docker Engine on Linux, use your computer's LAN IP address.

**Checkpoint:** a test call returns the claims:

```bash
curl -s -X POST http://localhost:8789/claims -H 'x-api-key: change-me' -H 'content-type: application/json' \
  -d '{"session":"test","credential_configuration_id":"member-pass","credentials":[{"id":"membership","values":[{"name":"Max","member_id":"M-001"}]}]}'
```

It prints `{"session":"test","member-pass":{"name":"Max","member_id":"M-001","tier":"gold"}}`.

## Step 4: Send an authorization-code offer

1. Open **Credential Issuance → New Issuance**.
2. In **Select Flow**, choose **Authorization Code (External AS)** and **Next**.
3. Select `member-pass` under **Credential Config IDs** and continue.
4. Select `Membership presentation` as **Authorization Server**. Under **Claims Attribute Providers**, select `member-pass-directory` for `member-pass`.
5. Choose **Generate Offer** and scan the QR code with the wallet.

The same offer through the API is `POST /api/issuer/offer` with:

```json
{
    "response_type": "uri",
    "flow": "authorization_code",
    "credentialConfigurationIds": ["member-pass"],
    "authorization_server": "member-login",
    "credentialClaims": {
        "member-pass": { "type": "attributeProvider", "attributeProviderId": "member-pass-directory" }
    }
}
```

**Checkpoint:** the wallet opens a page **Share credentials from your wallet** with an **Open wallet** button.

## Step 5: Present and receive the credential

1. Choose **Open wallet**. The wallet shows the request of `membership-check` for name and member ID.
2. Approve it with the `Membership` credential. The wallet returns to the issuance and asks you to accept the member pass.
3. Accept the credential.

**Checkpoint:** the attribute provider prints `presented Max M-001`, and the wallet stores a `Member pass` with `Max`, `M-001` and `gold`. Under **Sessions → All Sessions**, the new verification session is **Completed** and the issuance session of `member-pass` is `fetched` or `completed`.

## Step 6: Present a PID instead

To issue after a real PID presentation, replace the membership credential with the PID in three places:

1. Create a presentation configuration `pid` with one credential query `pid` that asks for the PID claims you need, for example `given_name`, `family_name` and `birthdate`. Set **Credential type (VCT)** to the types your PID providers issue, for example `urn:eudi:pid:1`, and add the trust list of those providers under **Issuer trust**, as an external list when someone else publishes it ([Accept only trusted issuers](trusted-issuers.md)). The format and type rules are in [DCQL](../presentation/dcql.md).
2. Select `pid` as **Verification Config ID** of `member-login`.
3. In the attribute provider, read `credentials.find((entry) => entry.id === 'pid').values[0]` and look the person up by these claims.

Issuer trust decides who can obtain the new credential: a query that accepts any issuer lets the holder present a credential they signed themselves. To have EUDIPLO compare the PID with the claims your provider returns before it signs, set `subjectBinding` in the credential configuration ([Check that the claims belong to the presented person](../issuance/attribute-provider.md#check-that-the-claims-belong-to-the-presented-person)).

**Checkpoint:** the wallet now asks for the PID claims after **Open wallet**, and the attribute provider logs the PID values.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| **Authorization Server** in the offer form does not list `Membership presentation` | The entry was not saved, or the offer uses another flow | Check the entry under **Issuer Settings** and choose **Authorization Code (External AS)** in the offer. |
| The wallet fails at the authorization request | The wallet does not use PAR, sends no `S256` code challenge or no DPoP proof | Use a wallet that supports PAR, PKCE `S256` and DPoP. |
| The authorization page answers `Session expired` or `Invalid or expired request_uri` | The authorization request expired, or the page was opened a second time | Scan a new offer. |
| The wallet fails at the token request after the presentation, with `Unrecognized key: "resource"` or on `"scope": null` | The token endpoint of an `oid4vp` server refuses the RFC 8707 `resource` parameter, and answers `"scope": null` when the authorization request had no `scope` | Use a wallet that sends a `scope` and no `resource` in these requests. |
| The wallet finds no credential to present | The membership credential expired after 1 day, or it does not match `membership-check` | Issue a new membership credential as in [chapter 2](first-credential.md#step-5-send-an-offer-to-the-wallet). |
| The wallet shows an error after the presentation | The presentation failed verification | Open the presentation session under **Sessions** and read its failure code ([Troubleshooting](../troubleshooting.md#presentation)). |
| Credential request fails, attribute provider logs nothing | The outbound URL policy blocks the provider, or the host is unreachable | Set the two `OUTBOUND_URL_*` variables, run `eudiplo up --instance cookbook`, and check the provider URL. |
| Credential request fails with `credential_request_denied` | The provider answered without claims under `member-pass`, with another `session`, or without `tier` | Check the provider's answer against step 3. |

General problems are covered in [Troubleshooting](../troubleshooting.md).

## Next steps

- [Attribute providers](../issuance/attribute-provider.md): authentication, deferred issuance and the subject binding check.
- [Authorization servers](../issuance/authorization-servers.md): token lifetimes, refresh tokens and wallet attestation per server.
- [Interactive authorization](../issuance/interactive-authorization.md): ask for a presentation inside the built-in authorization server instead.
- [Issue after login](issue-after-login.md): authorize with a login at your identity provider.
