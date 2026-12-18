---
title: Certificate Headers in Credentials
---

Credentials always carry the certificate chain of the attestation key chain that signs them: `x5c` in the header of an SD-JWT VC, which HAIP 6.1.1 requires, and `x5chain` in the unprotected header of an mDOC IssuerAuth, as ISO/IEC 18013-5 does. An attestation key chain can add two headers next to the chain, and move the mDOC `x5chain` into the protected header. ETSI TS 119 472-1 V1.2.1 requires `x5u` and the thumbprint in the protected header for qualified (QEAA) and public-body (PuB-EAA) attestations: QEAA-5.6.2-02 and PuB-EAA-5.6.3-02 for SD-JWT VC, QEAA-6.6.2-02/-03 and PuB-EAA-6.6.3-02/-03 for mDOC.

**Prerequisites:** the `keys:manage` role, and an attestation key chain ([Keys and Certificates](keys-and-certificates.md)).

## Headers

| `credentialHeaders` | SD-JWT VC | mDOC (IssuerAuth protected header) |
| --- | --- | --- |
| `thumbprint` | `x5t#S256`: base64url SHA-256 of the DER leaf certificate (RFC 7515, section 4.1.8) | `x5t` (RFC 9360, label 34): `[-16, SHA-256 of the DER leaf certificate]` |
| `x5u` | `x5u`: URL of the PEM chain (RFC 7515, section 4.1.5) | `x5u` (RFC 9360, label 35): URL of the COSE_X509 chain |
| `protectedX5chain` | No change: `x5c` is always in the protected header | `x5chain` (RFC 9360, label 33) in the protected header instead of the unprotected one |

`x5u` needs `thumbprint`: the thumbprint in the protected header is what binds the certificate behind the URL to the signature (RFC 9360, section 2), and TS 119 472-1 requires both. A key chain with `x5u` but without `thumbprint` is refused with `400`.

The first edition of ISO/IEC 18013-5 puts only `alg` into the IssuerAuth protected header ("other elements should not be present"); its second edition adds `x5t`. Turn the headers on for mDOC where TS 119 472-1 applies or your wallets accept them.

## Where the mDOC carries `x5chain`

By default `x5chain` is in the unprotected header of the IssuerAuth, as ISO/IEC 18013-5 (9.1.2.4) places it. TS 119 472-1 recommends the protected header for QEAA (QEAA-6.6.2-04), where the signature covers the chain; `protectedX5chain: true` puts it there, and the unprotected header then has none. It needs neither `x5u` nor `thumbprint` and changes nothing in SD-JWT VCs.

Verifiers that follow only ISO/IEC 18013-5 read `x5chain` from the unprotected header and cannot find the chain in the protected one, so they reject such an mDOC. Turn it on only for QEAA whose relying parties read both headers. EUDIPLO's own verifier reads `x5chain` from the protected header first and from the unprotected header otherwise, so it accepts both placements.

## Turn them on

Set `credentialHeaders` when you create, import or update the key chain:

```bash
curl -X PUT "$EUDIPLO_URL/api/key-chain/$KEY_ID" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  --data '{ "credentialHeaders": { "x5u": true, "thumbprint": true } }'
```

- Only for usage type `attestation`; other key chains answer `400`.
- An update replaces the stored value; `{}` turns them all off.
- `GET /api/key-chain/{id}` and the export return it when set. Key chain files carry it from format v5 (`https://eudiplo.dev/schemas/v5/KeyChainConfigFile.schema.json`).
- It applies to every credential configuration that signs with the key chain. The headers come from the stored certificate chain, not from the key, so they work with every KMS provider, CSC included, for SD-JWT VC and mDOC.
- An SD-JWT VC configuration that uses [OpenID Federation](federation.md) (`sdJwtTrustFormat: federation`) has no `x5c` and gets neither header.

## Served chains

| URL | Media type | Content |
| --- | --- | --- |
| `<PUBLIC_URL>/issuers/<tenant>/key-chains/<key chain id>/certificates/<x5t#S256>` | `application/pem-certificate-chain` | PEM certificates, leaf first (SD-JWT VC `x5u`) |
| the same URL with `/cose` appended | `application/cose-x509; usage=chain` | A CBOR sequence of DER certificates as byte strings, leaf first (RFC 9360, section 4.3; mDOC `x5u`) |

Both need no authentication and hold the same chain as `x5c`: without the root CA certificate of an internal or external CA chain. The `x5chain` of an mDOC and of a status list CWT leaves it out as well, unless it is an intermediate CA. RFC 7515 requires TLS for `x5u`, so run EUDIPLO with an `https` `PUBLIC_URL`; with `http`, verifiers that fetch `x5u` refuse the URL.

The thumbprint names the certificate, so the URL keeps resolving after a [rotation](keys-and-certificates.md#rotate-keys) for as long as the replaced key stays published, which is until its certificate chain expires. A withdrawn key, a deleted key chain, a key chain of another usage type or an unknown thumbprint answers `404`. EUDIPLO serves the chains of every attestation key chain, also after `x5u` is turned off, so credentials issued with it keep resolving. Responses may be cached for an hour.
