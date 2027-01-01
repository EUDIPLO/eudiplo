---
title: "Cookbook: Issue a Membership Credential"
sidebar_label: 2. Issue a credential
---

This is chapter 2 of the **Issue and verify** cookbook. You create a tenant with its own keys and issuer identity, define a membership credential, and send it to the wallet on your phone.

## What you will build

A tenant `membership-demo` that issues an SD-JWT VC of type `urn:example:membership:1` with the claims `name: Max` and `member_id: M-001`, using a pre-authorized offer that the wallet scans as a QR code. A variant at the end lets the wallet request it from your issuer URL without an offer.

## Before you start

- **Starts from:** [chapter 1, Install and connect](foundation.md). You are signed in to the Web Client as root, the tunnel is running, and the phone reaches `https://YOUR-HTTPS-HOST/health`.
- You know which certificates your wallet needs ([Wallet and registrar requirements](../trust/wallet-registrars.md)).

## Step 1: Create a tenant for the recipe

1. Open **Administration → Tenants** and choose **Create tenant**.
2. Enter **Tenant ID** `membership-demo` and **Name** `Membership Demo`.
3. Under **Initial Admin Client → Client Roles**, keep the preselected `tenant:admin`. It includes every role of the tenant, among them these four, which the recipe uses:

    | Role                   | Allows                                                           |
    | ---------------------- | ---------------------------------------------------------------- |
    | `issuance:manage`      | Issuer settings and credential types                             |
    | `issuance:offer`       | Creating credential offers and viewing issuance sessions         |
    | `presentation:manage`  | Verification configurations                                      |
    | `presentation:request` | Creating presentation requests and viewing presentation sessions |

    `tenant:admin` also includes `registrar:manage`, which registrar certificates need. Never give a tenant client `tenants:manage`: it controls **all** tenants of the instance.

4. Choose **Create tenant**. The dialog **Client Secret Generated** shows the client ID `membership-demo-admin` and its secret. Copy both and store them; the secret is not shown again.
5. Choose **Login as this Client**.

**Checkpoint:** the account menu (⋮) at the top right shows **Client ID: membership-demo-admin**, and the navigation shows **Credential Issuance** and **Credential Verification**. Create everything that follows in this tenant. All roles are listed in the [roles reference](../reference/roles.md).

## Step 2: Create the signing and access keys

Open **Cryptographic Assets → Keys**, choose **Create Key** and run the wizard twice:

| Purpose                                  | Wizard choices                                                                | Description                     |
| ---------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------- |
| Sign the issued credential               | **Credential Signing (Attestation)** → **Key Chain with Root CA**             | `Membership credential signing` |
| Sign presentation requests to the wallet | **Access Certificate** → the certificate source your wallet needs (see below) | `Membership verifier access`    |

Keep KMS provider `db` and the other defaults, then choose **Create Key Chain**. For the access certificate, pick the source that matches your wallet:

- **Self-Signed Certificate** for wallet test setups that accept it, such as Paradym.
- **External Certificate** to import a key and certificate chain issued elsewhere, such as the EU Reference Implementation's ecosystem operator. Paste the key into **External Private Key (JWK or PKCS#8 PEM)** and the chain into **Certificate Chain**, then choose **Import Key & Certificate**.
- For the German ecosystem, create it as **Self-Signed Certificate**, then request its certificate from the EUDI Hub on the key chain page ([EUDI Hub](../trust/eudi-hub.md#request-an-access-certificate)); this needs the `registrar:manage` role.

**Checkpoint:** both key chains appear under **Keys**, each with an active key and certificate. The wizard generates their IDs; the next steps select them by description. Other provisioning options are in [Keys and certificates](../trust/keys-and-certificates.md).

:::note[Two kinds of certificates]
The HTTPS certificate of your tunnel and the credential and access certificates are unrelated. A reachable HTTPS endpoint does not make a wallet trust a self-signed issuer or verifier.
:::

## Step 3: Set up the issuer

Open **Credential Issuance → Issuer Settings** and choose **Use guided setup**.

1. **Identity:** enter name `Membership Demo` and locale **English**. A logo is optional.
2. **Wallet access:** keep the enabled built-in authorization server and batch size `1`. Leave request and response encryption off. Under **Issuance behavior (advanced)**, check that your wallet supports the DPoP setting.
3. **Trust:** leave wallet attestation optional and federation off. Leave the registration certificate off unless your wallet requires one.
4. **Review:** choose **Save settings**.

**Checkpoint:** the issuer overview shows `Membership Demo` and an enabled built-in authorization server. Every option is explained in [Issuer settings](../issuance/issuance-configuration.md).

## Step 4: Define the membership credential

Open **Credential Issuance → Credential Configs** and choose **Create credential config**. Use exactly these values; chapter 3 requests the credential by its VCT and claim paths.

### Basics

| Field             | Value                                    |
| ----------------- | ---------------------------------------- |
| Configuration ID  | `membership`                             |
| Description       | `Membership credential for the cookbook` |
| Credential Format | `dc+sd-jwt`                              |
| Host VCT Metadata | **No (Custom URI)**                      |
| VCT URI           | `urn:example:membership:1`               |

Choose **Continue**.

### Claims

Choose **Add Field** twice and enter the values as plain text, without JSON quotes:

| Path        | Type     | Default Value | Mandatory | Selectively Disclosable |
| ----------- | -------- | ------------- | --------- | ----------------------- |
| `name`      | `string` | `Max`         | On        | On                      |
| `member_id` | `string` | `M-001`       | On        | On                      |

Choose **Continue**.

### Appearance

Enter **Display Name** `Membership`, **Description** `Example membership card` and **Locale** **English**. Choose **Continue**.

### Settings

1. Under **Signing, lifetime and trust**, select the key chain described as `Membership credential signing` in **Signing Key Chain**, set **Credential Lifetime** to **1 day** and keep **SD-JWT Trust Format** `x5c`.
2. Under **Credential Features**, keep **Key Binding** on and turn **Status Management** off. Set **Supported Proof Types** to **JWT** only, so the first run does not need key attestation.
3. Leave attribute providers, webhooks, authorization actions and reuse policy empty.

Choose **Continue**, check the review, and choose **Create Configuration**.

**Checkpoint:** the page of `membership` opens with the description `Example membership card`, format **SD-JWT VC**, **No status** and **Key binding** and VCT `urn:example:membership:1`. The **Claims** tab lists the two claims, and **Settings** shows a **Credential Lifetime** of 1 day. Other formats and settings are in [Credential configuration](../issuance/credential-configuration.md).

:::note[Why status management is off]
It keeps status lists out of the first run. [Revocable credentials](revocable-credentials.md) turns it on.
:::

## Step 5: Send an offer to the wallet

1. Open **Credential Issuance → New Issuance**.
2. In **Select Flow**, choose **Pre-Authorized Code** and **Next**.
3. In **Select Credentials**, check that `membership` is selected under **Credential Config IDs** and continue. As the tenant's only credential type, it is preselected and shown as a chip.
4. In **Configure Claims**, keep **Form Input** and choose **Use Pre-configured Default Values**. The form now shows `name: Max` and `member_id: M-001`.
5. Leave **Transaction Code (Optional)** empty, then choose **Generate Offer**.
6. Scan the QR code with the wallet's credential-offer scanner and accept the credential.

**Checkpoint:** the wallet shows a `Membership` credential with `Max` and `M-001`. Under **Sessions → All Sessions**, the issuance session has status `fetched` (the wallet received the credential) or `completed` (the wallet also confirmed it through the notification endpoint). A QR code alone does not mean that the wallet received the credential.

## Variant: let the wallet start without an offer

Instead of scanning an offer, the user enters your issuer URL in the wallet and requests `membership` there. This needs a wallet that accepts an issuer URL typed by the user. Of the [listed wallets](../reference/wallet-compatibility.md#manually-tested-wallets), only Multipaz has such a field, in its Test App (**Document Store → Provision a Document from an Issuer**). The EU Reference Implementation starts only from issuers compiled into its build, and Paradym only from offers. This flow has not been tested with EUDIPLO yet.

The built-in authorization server issues authorization codes without a login, so **anyone who reaches the issuer URL gets the credential**. Keep this variant to demo values like `Max` and `M-001`. Creating offers does not prevent this while the built-in server is enabled; [Built-in](../issuance/authorization-servers.md#built-in) lists how to keep a credential with personal data out of this flow.

1. Keep the issuer settings of step 3: the enabled built-in authorization server is all this flow needs. No offer is created.
2. In the wallet, enter the issuer URL `https://YOUR-HTTPS-HOST/issuers/membership-demo` and start.
3. The wallet lists the credentials of the issuer metadata. Choose `Membership` and accept it.

EUDIPLO takes the claims from the static defaults of step 4, as no offer supplies any ([Claims](../issuance/claims.md)). An attribute provider on `membership` would answer instead, but without a login it learns nothing about the user: its `identity.sub` is only the new issuance session's ID.

**Checkpoint:** the wallet shows a second `Membership` credential with `Max` and `M-001`, and **Credential Issuance → New Issuance** was not used. Delete one of the two before chapter 3, or the wallet asks which to present.

## Troubleshooting

| Symptom                                        | Cause                                                              | Fix                                                                                                                                                                                                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `membership` is missing in the offer form      | Created in another tenant, or saved with authorization actions     | Check the client ID in the account menu (⋮) at the top right; remove interactive authorization actions for this recipe.                                                                                                                                                     |
| **Credential Issuance** is missing in the menu | The tenant client lacks `issuance:manage`                          | Open **Administration → API Clients**, add the role to `membership-demo-admin` and sign in again. Without `tenant:admin`, a client cannot add roles to itself: sign in with the root client, delete `membership-demo` under **Administration → Tenants** and repeat step 1. |
| Wallet asks for an attestation                 | Proof type **Attestation** or required wallet attestation is set   | Use proof type **JWT** only and keep wallet attestation optional.                                                                                                                                                                                                           |
| Wallet shows other claim values                | The offer overrode the defaults, or the credential is an older one | Generate a new offer with the default values; a wallet keeps the claims it was issued with.                                                                                                                                                                                 |
| Variant: the wallet finds no issuer or lists no `Membership` | Wrong issuer URL, or `membership` is disabled                | Enter `https://YOUR-HTTPS-HOST/issuers/membership-demo` exactly; check that `https://YOUR-HTTPS-HOST/.well-known/openid-credential-issuer/issuers/membership-demo` lists `membership`. A disabled configuration is left out of the metadata. |
| Variant: authorization fails with `invalid_authorization_details` | The wallet named a configuration the tenant does not have or has disabled | Pick `Membership` from the wallet's list instead of an older entry; enable `membership`. |
| Variant: authorization fails with `invalid_scope` | The wallet named no credential: it sent neither `authorization_details` nor the `scope` of a configuration, and `membership` has none | Enter a **Scope** in the `membership` configuration, for example `membership`, or use a wallet that sends `authorization_details`. |

Wallet connection, certificate and metadata errors are covered in [Troubleshooting](../troubleshooting.md).

## Next steps

- Keep the credential in the wallet and stay in tenant `membership-demo`.
- Continue with chapter 3: [Verify the membership credential](first-presentation.md).
