---
title: "Cookbook: Accept Only Trusted Issuers"
sidebar_label: Accept only trusted issuers
---

In [chapter 3](first-presentation.md), `membership-check` accepts the membership credential only from issuers on the trust list `membership-issuers`. You now test it with a credential from an issuer that is not on the list, and then switch to a trust list published by someone else. A last variant turns trust around: EUDIPLO issues only to wallets of a trusted wallet provider.

## What you will build

A second signing key acts as an untrusted issuer of the same credential type. `membership-check` rejects its credentials, either in the wallet or during verification. In the last variant, the issuer refuses wallets without a wallet attestation from a listed wallet provider.

```mermaid
flowchart LR
    K[Membership credential signing] -->|root CA listed in| T[Trust list membership-issuers]
    T -->|trusted_authorities| P[membership-check]
    U[Untrusted signing] -.->|not listed| P
```

## Before you start

- **Starts from:** [Issue and verify](index.md): tenant `membership-demo` with the key chain `Membership credential signing`, the credential configuration `membership`, the trust list `membership-issuers`, the presentation configuration `membership-check` that references it, and the wallet with the membership credential.
- `curl`, `jq` and the secret of `membership-demo-admin` for the checks. Get a token:

```bash
export EUDIPLO=http://localhost:3000
read -rs ADMIN_SECRET
ADMIN_TOKEN=$(curl -s -X POST "$EUDIPLO/api/oauth2/token" \
  -d grant_type=client_credentials -d client_id=membership-demo-admin \
  --data-urlencode client_secret="$ADMIN_SECRET" | jq -r .access_token)
```

## Step 1: Issue a credential from an untrusted issuer

Create a second issuer key in the same tenant and a credential type of the same VCT that uses it:

1. Under **Keys**, create **Credential Signing (Attestation)** → **Key Chain with Root CA** with description `Untrusted signing`.
2. Under **Credential Configs**, create `membership-untrusted` exactly like `membership` in [chapter 2, step 4](first-credential.md#step-4-define-the-membership-credential), with two differences: **Display Name** `Untrusted membership`, and the signing key chain `Untrusted signing`.
3. Send a pre-authorized offer for `membership-untrusted` with the default values, and accept it in the wallet.

**Checkpoint:** the wallet holds two credentials of type `urn:example:membership:1`: `Membership` and `Untrusted membership`.

## Step 2: Test the untrusted issuer

Generate a new request for `membership-check` and scan it. There are two correct outcomes:

- **The wallet offers only `Membership`.** It filtered by the `aki` values. Present it; the session is `completed`.
- **The wallet offers both.** Choose `Untrusted membership`. EUDIPLO rejects it.

To see the server-side rejection with a wallet that filters, add `VP_REMOVE_TA=true` to `.eudiplo.env` and run `eudiplo up --instance cookbook`. EUDIPLO then leaves `trusted_authorities` out of the wallet request but still enforces the list. Remove the setting afterwards.

**Checkpoint:** the session of the untrusted credential is `failed`:

```bash
curl -s "$EUDIPLO/api/session/<presentation session ID>" -H "Authorization: Bearer $ADMIN_TOKEN" \
  | jq '{status, failureCode, errorReason}'
```

`failureCode` is `trust_chain_not_trusted` ("The credential issuer is not in the trusted list.") or `no_trust_chain_to_root`.

## Variant: use a trust list published by someone else

To accept the issuers of an external List of Trusted Entities (LoTE), edit `membership-check` and replace the managed trust list under **Issuer trust** with **Add external trust list**. Enter the **External trust-list URL** and, under **Trust-list verification material**, the **Verification certificate** of the list's signer, as PEM or Base64 DER or with **Load Certificate File**; the query stores it as Base64 DER. In the query this becomes:

```json
{ "type": "etsi_tl", "values": [{ "url": "https://trust.example.org/lists/members", "verifierX509Der": "MIIB..." }] }
```

Without verification material, EUDIPLO cannot check the list's signature, and verification fails with `trust_list_unavailable`. EUDIPLO caches fetched lists for 5 minutes; `DELETE /api/cache/trust-list` clears your tenant's cached lists after the publisher changes a list. To try the variant without a second organization, enter the **Trust List URL** of `membership-issuers` from [chapter 3](first-presentation.md). For the certificate, open `Membership trust list signing` under **Keys**, choose **Copy PEM** under **Active Certificate**, and paste it without the `-----BEGIN CERTIFICATE-----` and `-----END CERTIFICATE-----` lines.

**Checkpoint:** presenting `Membership` completes the session as in chapter 3, and `Untrusted membership` is rejected as in step 2.

## Variant: issue only to genuine wallets

Trust also works the other way round: EUDIPLO can issue `membership` only to wallets whose provider is on a wallet-provider trust list. The wallet proves this with a wallet attestation that it sends to the token endpoint ([Wallet and Key Attestation](../trust/attestation.md)).

Of the [tested wallets](../reference/wallet-compatibility.md#feature-matrix), only the EU Reference Implementation is known to send wallet attestations, so this variant needs that wallet, set up for chapter 2 with the certificates it requires ([Wallet and registrar requirements](../trust/wallet-registrars.md#imported-certificate-path-eu-reference-implementation)). The European Commission lists its provider in a wallet-provider list for the Reference Implementation's test environment. A second wallet without attestation, such as Paradym Wallet or Multipaz, shows the refusal.

1. Get the certificate that signs the list: the first certificate of its `x5c` header. Check that it chains to `PID Issuer CA 02`, which the Reference Implementation app ships:

   ```bash
   WP_LIST=https://trustedlist.serviceproviders.eudiw.dev/LOTE/json/WalletProviders.jwt
   curl -s "$WP_LIST" | jq -Rr 'split(".")[0] | gsub("-";"+") | gsub("_";"/") | @base64d | fromjson | .x5c[0]' > wp-signer.b64
   { echo "-----BEGIN CERTIFICATE-----"; fold -w 64 wp-signer.b64; echo "-----END CERTIFICATE-----"; } > wp-signer.pem
   curl -s -o ri-ca.pem https://raw.githubusercontent.com/eu-digital-identity-wallet/eudi-app-android-wallet-ui/main/resources-logic/src/main/res/raw/pidissuerca02_eu.pem
   openssl verify -CAfile ri-ca.pem wp-signer.pem
   ```

   The last command prints `wp-signer.pem: OK`.

2. Open **Credential Issuance → Issuer Settings**, choose **Edit** and open the **Trust** tab. Under **Wallet Provider Trust and Defaults**, turn on **Require Wallet Attestation by Default**, choose **Add external trust list**, enter the list's URL as **Trust list URL** and the content of `wp-signer.pem` as **Trust list signer certificate**. Choose **Save settings**. The built-in authorization server follows this default while its **Wallet Attestation** on the **Wallet access** tab stays on **Use issuer default**. The issuer settings now contain:

   ```json
   {
     "walletAttestationRequired": true,
     "walletProviderTrustLists": [
       { "url": "https://trustedlist.serviceproviders.eudiw.dev/LOTE/json/WalletProviders.jwt", "verifierX509Der": "MIIC..." }
     ]
   }
   ```

3. Send a pre-authorized offer for `membership` and accept it with the Reference Implementation. Send a second offer and scan it with the wallet without attestation.

**Checkpoint:** the Reference Implementation holds a new `Membership` credential, and its session is `fetched` or `completed`. The other wallet reports an error, its session does not reach `fetched`, and `eudiplo logs --instance cookbook` shows `Client attestation validation failed for the token endpoint of tenant membership-demo: Wallet attestation is required but not provided`.

To issue to other wallets again, turn **Require Wallet Attestation by Default** off, but keep the list: EUDIPLO checks every attestation a wallet sends, also when it is optional, so a wallet that sends one is refused while its provider is on no configured list. This list is for the Reference Implementation's test environment; in production, use the wallet-provider list of your ecosystem.

## Troubleshooting

| Symptom                                               | Cause                                                                    | Fix                                                                                                    |
| ----------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| The trusted credential is rejected too                | The entity lists a different issuer key chain                            | Edit the list and select `Membership credential signing` as **Issuer Key Chain**.                      |
| The wallet offers no credential at all                | The wallet cannot match the `aki` values                                 | Test with `VP_REMOVE_TA=true`; report the wallet's behavior to its vendor.                             |
| `trust_list_unavailable`                              | The list URL is unreachable, the list has no valid `NextUpdate` or one that has passed, it is numbered lower than a list accepted before ([Older versions of a list](../trust/trust-lists.md#older-versions-of-a-list)), or the verification material is missing or wrong | Open the URL; for external lists, check `verifierX509Der` (the signer's certificate without the PEM header and footer lines) or `verifierKey`. |
| The Reference Implementation is refused with `Wallet provider certificate is not trusted ...` | Its provider signs under a certificate the list does not name, for example in another build of the wallet | Check the wallet version against the [compatibility record](../reference/wallet-compatibility.md#reference-implementation); compare the issuer of its attestation's `x5c` with the list. |
| `Wallet provider trust lists could not be loaded` | The list URL is unreachable, or the list is now signed under another certificate | Repeat step 1 of the variant and enter the new certificate; the log line `Client attestation validation failed ...` names the reason. |
| Another message about the wallet attestation | The attestation, its certificates or its status list failed a check | See the troubleshooting of [Wallet and Key Attestation](../trust/attestation.md#troubleshooting). |

General problems are covered in [Troubleshooting](../troubleshooting.md).

## Next steps

- [Trust lists](../trust/trust-lists.md): entity types, wallet provider lists and renewal.
- [Wallet and Key Attestation](../trust/attestation.md): key attestations, status checks and revoking credentials with their wallet unit.
- [DCQL](../presentation/dcql.md#accept-only-trusted-issuers): `trusted_authorities` together with other query options, and why accepting credentials without issuer trust is for tests only.
- [Keys and certificates](../trust/keys-and-certificates.md): import issuer certificates from your PKI.
