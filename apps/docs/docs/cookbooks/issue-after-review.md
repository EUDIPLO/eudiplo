---
title: "Cookbook: Issue a Credential after a Review"
sidebar_label: Issue after a review
---

You make every `membership` credential wait for a review. The wallet accepts the offer and gets a promise instead of a credential; a reviewer checks the data in the Web Client and approves it, and the wallet fetches the credential at its next poll. In a second pass, the reviewer rejects a request and the wallet is told why.

## What you will build

The credential configuration `membership` requires approval. EUDIPLO answers the wallet's credential request with a `transaction_id` ([OID4VCI deferred issuance](https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html#name-deferred-credential-endpoin)) and keeps the claims as the dataset to approve. A reviewer signs in as the API client `membership-demo-approver`, which holds only `issuance:approve`: it can approve and reject, but not create offers or change configurations.

```mermaid
sequenceDiagram
    autonumber
    participant W as Wallet
    participant E as EUDIPLO
    participant R as Reviewer (Web Client)
    W->>E: Credential request
    E-->>W: 202 {"transaction_id", "interval": 5}
    W->>E: Deferred credential request (poll)
    E-->>W: 202 {"transaction_id", "interval": 5}
    R->>E: Approve the reviewed data
    W->>E: Deferred credential request (poll)
    E-->>W: 200 {"credentials": [{"credential"}]}
```

## Before you start

- **Starts from:** [Issue and verify](index.md), chapters 1 and 2: tenant `membership-demo`, credential configuration `membership` with the default claims `Max` and `M-001`, the HTTPS tunnel, and a sign-in as `membership-demo-admin`.
- **A wallet that supports deferred issuance.** The wallet must store the `transaction_id` and poll the deferred credential endpoint. The [EU Reference Implementation and Paradym Wallet](../reference/wallet-compatibility.md#feature-matrix) implement it, but neither has been tested with EUDIPLO for deferred issuance yet; report your result on that page. A wallet without support reports an error or an empty response after you accept the offer.
- Keep **batch size** `1` in **Issuer Settings** (the default of chapter 2). A credential that needs approval is deferred for exactly one key proof; a wallet that sends several proofs is refused with `invalid_credential_request` (with a larger batch size, with `credential_request_denied`).

## Step 1: Require approval

Open **Credential Issuance → Credential Configs → membership** and choose **Edit**. On **Settings**, under **Credential Features**, turn **Require Approval** on and leave **Four Eyes** off. Choose **Save Configuration**. The API equivalent is `PATCH /api/issuer/credentials/membership` with `{"approval": {}}`.

From now on, every `membership` credential waits until one person approves it. Credentials already in wallets are not affected.

**Checkpoint:** on the configuration's page, the tab **Business Logic** shows **Approval**: "A person approves every credential before it is issued".

## Step 2: Create the reviewer's client

`membership-demo-admin` holds `tenant:admin`, which includes `issuance:approve`, so it could approve its own offers. Give the review to a separate identity:

1. Open **Administration → API Clients** and choose **Create client**.
2. Enter **Client ID** `membership-demo-approver`, keep **Generate a secret**, and under **Roles** choose only `issuance:approve`.
3. Choose **Create Client**. The dialog **Client Secret Generated** shows the secret once; copy it, then choose **Close**.

`issuance:approve` is not part of `issuance:offer` or `issuance:manage` ([Roles](../reference/roles.md#how-roles-include-each-other)), so the people who create offers cannot approve unless you also give them this role. In production, the reviewers are usually users of your identity provider with this role ([External OIDC provider and human users](../operate/tenants-and-access.md#external-oidc-provider-and-human-users)).

**Checkpoint:** **API Clients** lists `membership-demo-approver` with the role `issuance:approve`.

## Step 3: Send an offer and accept it

Still signed in as `membership-demo-admin`:

1. Open **Credential Issuance → New Issuance**, choose **Pre-Authorized Code** and **Next**, check that `membership` is selected and choose **Next**, then **Use Pre-configured Default Values** and **Generate Offer**.
2. Scan the QR code with the wallet and accept the credential.

The wallet does not receive a credential yet. Depending on the wallet, it shows the credential as pending or says that it will arrive later. It polls every 5 seconds or at its own pace; EUDIPLO answers `202` with the same `transaction_id` until the review is done.

**Checkpoint:** **Credential Issuance → Deferred Issuance** lists a `membership` transaction with the status **Waiting for approval** and **0 of 1** approvals.

## Step 4: Review and approve

Sign out (the account button with your initial at the top right → **Logout**) and sign in with client ID `membership-demo-approver` and its secret. The navigation shows **Credential Issuance** with **Deferred Issuance**, but no **New Issuance**.

Open **Deferred Issuance** and select the transaction. Check what is about to be issued:

| Card | What it shows |
| --- | --- |
| **Data to be issued** | The claims, here `"name": "Max"` and `"member_id": "M-001"`, and the SHA-256 digest of this exact dataset. The approval names this digest, so if the claims change after you opened the page, the approval is refused with `409`. |
| **Checks** | The checks EUDIPLO did before deferring: **Key proof** is **Verified**. **Wallet attestation** shows **Verified** when the wallet sent one with its token request, otherwise **None**; key attestation and presentation show **None** in this recipe. |
| **Decision** | "One person approves", and the approvals given so far. |

Choose **Approve** and confirm. EUDIPLO signs the credential now.

**Checkpoint:** the status is **Issued, not yet fetched**, and the **Decision** card shows "API client membership-demo-approver approved on …".

## Step 5: Receive the credential

Open the wallet. It fetches the credential at its next poll; some wallets poll only while they are open, or offer a refresh on the pending card. The credential shows `Max` and `M-001` as in chapter 2.

**Checkpoint:** the transaction's status changes to **Fetched by the wallet**. The wallet can fetch it once; a later poll answers `invalid_transaction_id`.

## Step 6: Reject a request

Sign in as `membership-demo-admin` again and repeat step 3 to get a second pending transaction. Then sign in as `membership-demo-approver`, open the new transaction under **Deferred Issuance** and, under **Decision**:

1. Choose **Reason for rejecting** **Attributes not verified**.
2. Enter an **Explanation (optional)**, for example `Membership number not found in the register`.
3. Choose **Reject** and confirm. A rejection cannot be undone.

The wallet's next poll receives HTTP `400` with `credential_request_denied` and the description "The attributes could not be verified". The explanation is recorded in the tenant's [activity log](../operate/logging.md#audit-log), but not sent to the wallet, so it may contain internal details. The coded reasons and their descriptions are listed under [Reject](../issuance/deferred-issuance.md#reject).

**Checkpoint:** the transaction shows **Rejected** with the reason **Attributes not verified** and your explanation, and the wallet stops waiting for the credential (most wallets show an error or remove the pending card). Under **Deferred Issuance**, **Show** → **Rejected** lists it.

## Variant: two reviewers

Turn **Four Eyes** on in step 1 (`{"approval": {"fourEyes": true}}`). Every credential then needs approvals from two different people, and the person who created the offer cannot give the second one. Create a second client with `issuance:approve`, for example `membership-demo-approver-2`, and approve with both. After the first approval the status stays **Waiting for approval** with **1 of 2**; the second issues the credential.

## Variant: wait for your own process first

Approval checks data that EUDIPLO already has. When the data comes from a process that takes longer than a credential request, for example a manual check in your member register, let the [attribute provider](../issuance/attribute-provider.md) of [Issue after login](issue-after-login.md) defer instead. Answer the attribute provider request with:

```json
{ "deferred": true, "interval": 5 }
```

The wallet receives a `transaction_id` as in step 3, but the transaction shows **Waiting for claims**. When your process has the data, complete the transaction with a client that holds `issuance:offer`, for example `membership-demo-admin`:

```bash
export EUDIPLO=http://localhost:3000
read -rs ADMIN_SECRET
ADMIN_TOKEN=$(curl -s -X POST "$EUDIPLO/api/oauth2/token" \
  -d grant_type=client_credentials -d client_id=membership-demo-admin \
  --data-urlencode client_secret="$ADMIN_SECRET" | jq -r .access_token)
curl -X POST "$EUDIPLO/api/issuer/deferred/$TRANSACTION_ID/complete" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{ "claims": { "name": "Max", "member_id": "M-001" } }'
```

Without **Require Approval**, EUDIPLO issues right away. With it, `complete` stores the claims as the dataset and the transaction waits for approval as in step 4. The attribute provider request carries only the session ID; to learn the `transaction_id`, subscribe a webhook endpoint to `deferred.pending` or list `GET /api/issuer/deferred?status=pending` ([Learn the transaction ID](../issuance/deferred-issuance.md#learn-the-transaction-id)).

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| The wallet shows an error right after accepting, and no transaction appears | The wallet does not support deferred issuance, or sent several key proofs (`invalid_credential_request` with batch size `1`; `credential_request_denied`, "can only be deferred for a single key proof", with a larger one) | Use a wallet that supports deferred issuance; keep batch size `1`. |
| The wallet shows an error after accepting an offer with changed claims, and no transaction appears | The claims do not match the configuration's `fields`; EUDIPLO checks them before they wait for approval and answers `credential_request_denied` | Generate the offer with the default values, or fix the claims. |
| **Approve** is disabled with a hint about `issuance:approve` | The signed-in client lacks the role | Sign in as `membership-demo-approver`. |
| Approving answers `409` | The claims changed since you opened the page, another reviewer decided first, or the credential would outlive its signing certificate | Reload the transaction and review again; for the certificate, see [Approve](../issuance/deferred-issuance.md#approve). |
| The transaction is approved, but the wallet never receives the credential | The wallet stopped polling, or its access token expired (the built-in authorization server issues them for five minutes by default) and it did not use its refresh token | Open the wallet and refresh the pending card. Refresh tokens are on by default ([Refresh tokens](../issuance/authorization-servers.md#refresh-tokens)), except on a server with `refreshTokenClaims: "token"`, which hands out none for configurations with `approval`. A transaction expires 24 hours after it was created; then send a new offer. |
| The transaction is gone from **Deferred Issuance**, or shows **Expired** | Nobody decided within 24 hours; expired transactions are deleted every hour | Send a new offer; decide within a day. |

General problems are covered in [Troubleshooting](../troubleshooting.md).

## Next steps

- [Deferred issuance](../issuance/deferred-issuance.md): the API for approving, rejecting and listing transactions, and the webhook events of each change.
- [Issuance policies](../issuance/issuance-policies.md): require approval for a whole class of credentials.
- [Webhook events](../reference/webhook-events.md#deferred-transaction-webhook): let your backend learn about every `deferred.*` change, for example to notify the reviewers.
