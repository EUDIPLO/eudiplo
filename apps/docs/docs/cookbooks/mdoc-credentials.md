---
title: "Cookbook: Issue and Verify an mDOC"
sidebar_label: Issue and verify an mDOC
---

You issue the membership credential a second time, now as an mDOC (ISO/IEC 18013-5), and verify it with a DCQL query for that format. The tenant, signing key and trust list of **Issue and verify** stay as they are; only the credential configuration and the presentation configuration are new.

## What you will build

A credential configuration `membership-mdoc` that issues an `mso_mdoc` credential with document type `org.example.membership.1` and the claims `name: Max` and `member_id: M-001` in the namespace `org.example.membership.1`, and a presentation configuration `membership-mdoc-check` that requests both claims from that document type and accepts them only from issuers on `membership-issuers`.

```mermaid
flowchart LR
    K["Membership credential signing<br/>(IACA root + document signer)"] -->|signs| C[membership-mdoc]
    K -->|root CA listed in| T[Trust list membership-issuers]
    T -->|trusted_authorities| P[membership-mdoc-check]
```

| | SD-JWT VC (`membership`) | mDOC (`membership-mdoc`) |
| --- | --- | --- |
| Format | `dc+sd-jwt` | `mso_mdoc` |
| Type identifier | VCT `urn:example:membership:1` | docType `org.example.membership.1` |
| Claim path in DCQL | `["name"]` | `["org.example.membership.1", "name"]` |
| Selective disclosure | Per claim (`disclosable`) | Every data element, always |
| Holder binding | Only with **Key Binding** on | Always: the wallet's device key |
| Issuer certificate | `x5c` header of the JWT | `x5chain` of the COSE `IssuerAuth` |

## Before you start

- **Starts from:** [Issue and verify](index.md): tenant `membership-demo` with the key chain `Membership credential signing`, the trust list `membership-issuers`, the access key chain `Membership verifier access`, the tunnel, and the Web Client signed in as `membership-demo-admin`.
- **A wallet that stores mDOCs** and presents them over OpenID4VP. In the [wallet compatibility record](../reference/wallet-compatibility.md#feature-matrix), the column **mdoc** shows which ones were tested; the AV Reference Implementation was tested presenting mDOCs only through the [Digital Credentials API variant](#variant-iso-18013-7-annex-c-over-the-digital-credentials-api).

## Step 1: Check the signing key chain

ISO/IEC 18013-5 expects the mDOC to be signed by a document signer (DS) certificate issued by an issuing authority CA (IACA). `Membership credential signing` already is such a chain: chapter 2 created it as **Key Chain with Root CA**, and EUDIPLO creates its root CA with the IACA profile and its signing certificate with the document signer profile of ISO/IEC 18013-5 Annex B ([Certificate profile](../trust/keys-and-certificates.md#certificate-profile)).

The same key chain therefore signs both formats, and the trust list keeps listing the same root CA. Open **Cryptographic Assets → Keys → Membership credential signing** and check that the certificate chain has two certificates.

**Checkpoint:** the key chain has an active key and a chain of a signing certificate and a root CA. A **Standalone** (self-signed) key chain also signs mDOCs, but verifiers and wallets expect a DS issued by an IACA.

## Step 2: Define the mDOC credential

Open **Credential Issuance → Credential Configs** and choose **Create credential config**.

### Basics

| Field                 | Value                                         |
| --------------------- | --------------------------------------------- |
| Configuration ID      | `membership-mdoc`                             |
| Description           | `Membership mDOC for the cookbook`            |
| Credential Format     | `mDOC (mso_mdoc)`                             |
| Document Type Preset  | **Custom**                                    |
| Document Type (docType) | `org.example.membership.1`                  |

Choose **Continue**.

### Claims

Choose **Add Field** twice:

| Namespace                  | Path        | Type     | Default Value | Mandatory |
| -------------------------- | ----------- | -------- | ------------- | --------- |
| `org.example.membership.1` | `name`      | `string` | `Max`         | On        |
| `org.example.membership.1` | `member_id` | `string` | `M-001`       | On        |

Enter the path without the namespace. A field without a namespace is issued in the document type's namespace, which for any document type other than the mDL (`org.iso.18013.5.1.mDL` → `org.iso.18013.5.1`) is the document type itself; the recipe sets it explicitly so the claim paths in step 4 are obvious. mDOC has no **Selectively Disclosable** switch: the wallet can disclose every data element on its own. For dates and images, set **Value format** ([Dates](../issuance/claims.md#dates), [Images](../issuance/claims.md#images)).

Choose **Continue**.

### Appearance and settings

1. Enter **Display Name** `Membership (mDOC)`, **Description** `Example membership card as mDOC` and **Locale** **English**. Choose **Continue**.
2. Under **Signing, lifetime and trust**, select `Membership credential signing` in **Signing Key Chain** and set **Credential Lifetime** to **1 day**. There is no **SD-JWT Trust Format** for mDOC: the credential always carries the certificate chain.
3. Under **Credential Features**, turn **Status Management** off and set **Supported Proof Types** to **JWT** only. **Key Binding** has no effect on mDOCs; the wallet always sends a proof and the mDOC is always bound to its device key.
4. Choose **Continue**, check the review, and choose **Create Configuration**.

**Checkpoint:** the page of `membership-mdoc` shows **Document Type (docType)** `org.example.membership.1`, and on the **Claims** tab, **Expand all** shows the **Namespace** `org.example.membership.1` for both claims. The issuer metadata publishes the claim paths with the namespace first:

```bash
curl -s https://YOUR-HTTPS-HOST/.well-known/openid-credential-issuer/issuers/membership-demo \
  | jq '.credential_configurations_supported["membership-mdoc"] | {format, doctype, claims: [.credential_metadata.claims[].path]}'
```

The output names `"format": "mso_mdoc"`, `"doctype": "org.example.membership.1"` and the paths `["org.example.membership.1", "name"]` and `["org.example.membership.1", "member_id"]`. Every field is described in the [credential configuration reference](../reference/credential-configuration.md).

<details>
<summary>Equivalent API call</summary>

`POST /api/issuer/credentials` with the key chain ID from **Keys**:

```json
{
    "id": "membership-mdoc",
    "description": "Membership mDOC for the cookbook",
    "keyChainId": "<ID of Membership credential signing>",
    "lifeTime": 86400,
    "statusManagement": false,
    "config": {
        "format": "mso_mdoc",
        "docType": "org.example.membership.1",
        "proofTypesSupported": ["jwt"],
        "display": [{ "name": "Membership (mDOC)", "description": "Example membership card as mDOC", "locale": "en-US" }]
    },
    "fields": [
        { "path": ["name"], "namespace": "org.example.membership.1", "type": "string", "mandatory": true, "defaultValue": "Max" },
        { "path": ["member_id"], "namespace": "org.example.membership.1", "type": "string", "mandatory": true, "defaultValue": "M-001" }
    ]
}
```

</details>

## Step 3: Issue the mDOC to the wallet

1. Open **Credential Issuance → New Issuance**, choose **Pre-Authorized Code** and **Next**.
2. In **Select Credentials**, remove `membership` if it is selected, type `membership-mdoc` in **Credential Config IDs**, select it and continue.
3. In **Configure Claims**, choose **Use Pre-configured Default Values**. The form shows `name: Max` and `member_id: M-001`, without the namespace.
4. Choose **Generate Offer**, scan the QR code with the wallet and accept the credential.

**Checkpoint:** the wallet shows a second membership card, `Membership (mDOC)`, with `Max` and `M-001`, and the issuance session under **Sessions → All Sessions** has status `fetched` or `completed`. If the wallet keeps the SD-JWT VC of chapter 2 as well, that is expected: they are two credentials.

## Step 4: Request the mDOC

Open **Credential Verification → Verification Configs** and choose **Create config**.

1. On **1. Name**, enter **ID** `membership-mdoc-check` and **Description** `Verify a membership mDOC`. Choose **Continue**.
2. On **2. Credentials**, choose **Add credential** and enter:

    | Field             | Value                      |
    | ----------------- | -------------------------- |
    | Query ID          | `membership`               |
    | Credential format | **mDOC**                   |
    | Document type     | `org.example.membership.1` |
    | Namespace         | `org.example.membership.1` |
    | Claim name        | `name`                     |

3. Choose **Add claim** and enter the same **Namespace** with **Claim name** `member_id`.
4. Expand **Issuer trust**, choose **Add managed trust list** and select `membership-issuers`. The trust list lists the root CA of `Membership credential signing`, which is also the IACA of the mDOC, so no new entry is needed.
5. Keep **Require all selected credentials** and choose **Continue**.
6. On **3. Settings**, select `Membership verifier access` in **Access Key Chain (optional)**, keep the other values, choose **Continue** and **Create Verification Config**.

**Import from Credential Config** fills in the same document type and paths from `membership-mdoc`.

<details>
<summary>Equivalent DCQL for API users</summary>

```json
{
    "credentials": [
        {
            "id": "membership",
            "format": "mso_mdoc",
            "meta": { "doctype_value": "org.example.membership.1" },
            "claims": [
                { "path": ["org.example.membership.1", "name"] },
                { "path": ["org.example.membership.1", "member_id"] }
            ],
            "trusted_authorities": [{ "type": "etsi_tl", "values": [{ "trustListId": "membership-issuers" }] }]
        }
    ]
}
```

</details>

**Checkpoint:** `membership-mdoc-check` appears under **Verification Configs**, and its page shows the format **mDOC** and **DocType** `org.example.membership.1`. Instead of `vct_values`, an mDOC query names one document type in `meta.doctype_value`, and every claim path is `[namespace, element]` ([DCQL](../presentation/dcql.md)). EUDIPLO rejects a presented mDOC with another docType with `credential_type_mismatch`. For mDOC claims you can also set `intent_to_retain` ([Intent to retain](../presentation/dcql.md#intent-to-retain-mdoc)).

## Step 5: Verify the mDOC

1. Open `membership-mdoc-check`, choose **New Verification** and **Generate Request**.
2. Scan the QR code with the wallet and approve sharing name and member ID from `Membership (mDOC)`.
3. Open the new presentation session under **Sessions → All Sessions**.

**Checkpoint:** the session is **Completed** with **Verification succeeded**, and **Presented credentials** shows the type `org.example.membership.1` for query `membership` with `name` `Max` and `member_id` `M-001`. EUDIPLO checked the `IssuerAuth` signature, the DS certificate chain up to the root CA on `membership-issuers`, the validity period, and the device signature over the session transcript.

## Variant: ISO 18013-7 Annex C over the Digital Credentials API

Browsers and wallets that do not speak OpenID4VP over the Digital Credentials API, such as Safari or the AV Reference Implementation, take the same configuration through ISO 18013-7 Annex C. This needs a web page of your own on an HTTPS origin: the Web Client does not start these requests.

1. Optionally, limit `membership-mdoc-check` to your page by adding its origin to **Allowed origins (Digital Credentials API)** ([Allowed origins](../presentation/configure-verification.md#allowed-origins-digital-credentials-api)).
2. Your backend creates the request with `POST /api/verifier/offer`, `{"response_type": "iso-18013-7", "requestId": "membership-mdoc-check", "expected_origin": "https://YOUR-PAGE-ORIGIN"}`.
3. The page passes `device_request` and `encryption_info` to `navigator.credentials.get()` with protocol `org-iso-mdoc` and posts the response to `response_uri`.

Only the first `mso_mdoc` query is requested, and `values` constraints are not checked. The steps and differences are in [ISO 18013-7 Annex C](../presentation/requests.md#iso-18013-7-annex-c); to sign the request, set [`readerAuth`](../presentation/configure-verification.md#reader-authentication-iso-18013-7).

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Wallet does not offer to store the credential, or reports an unsupported format | The wallet does not support `mso_mdoc` | Use a wallet with **mdoc** in the [feature matrix](../reference/wallet-compatibility.md#feature-matrix). |
| Wallet stores the mDOC but shows the issuer as untrusted | The wallet does not trust your self-created IACA | Expected with test certificates; some wallets need the IACA in their trust store or a certificate from their ecosystem ([Wallet and registrar requirements](../trust/wallet-registrars.md)). |
| Issuance fails with `credential_request_denied` | The lifetime outlives the DS or IACA certificate | Shorten **Credential Lifetime** or rotate the key chain ([Certificate validity](../trust/keys-and-certificates.md#certificate-validity-covers-the-credentials)). |
| Wallet finds no matching credential | docType, namespace or element name differ from step 2, or the mDOC expired | Compare `org.example.membership.1`, `name` and `member_id` with the page of `membership-mdoc`; the namespace is the first path segment. |
| Session `failed` with `credential_type_mismatch` | The presented mDOC has another docType | Set **Document type** to `org.example.membership.1`. |
| Session `failed` with `trust_chain_not_trusted` | `membership-mdoc` is signed by a key chain that is not on `membership-issuers` | Select `Membership credential signing` as **Signing Key Chain**, or add the key chain to the trust list, then issue a new mDOC. |
| Session `failed` with `verification_error`, and the session log reads "OpenID Federation trust is only supported for SD-JWT VCs" | The mDOC query names an OpenID Federation trust source; an mDOC names no issuer entity | Use a trust list (`etsi_tl`) for mDOC queries. |

Other wallet and certificate errors are covered in [Troubleshooting](../troubleshooting.md).

## Next steps

- [Alternative credentials](../presentation/dcql.md#alternative-credentials): accept the membership as SD-JWT VC or as mDOC in one query.
- [Revocable credentials](revocable-credentials.md): turn on status management for `membership-mdoc` as well; the status reference is carried in the mDOC's MSO.
- [Certificate headers in credentials](../trust/credential-certificate-headers.md): put `x5chain` into the protected header or add `x5u`.
- [All recipes](index.md)
