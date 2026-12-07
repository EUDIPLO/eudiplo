import { createHash } from "node:crypto";

/**
 * URL of a VCT type metadata document that EUDIPLO hosts for a credential
 * configuration whose `vct` is an object instead of a URI.
 */
export function hostedVctUrl(
    publicUrl: string,
    tenantId: string,
    credentialConfigId: string,
): string {
    return `${publicUrl}/issuers/${tenantId}/credentials-metadata/vct/${credentialConfigId}`;
}

/**
 * The body EUDIPLO serves at {@link hostedVctUrl}: the configured type
 * metadata with `vct` set to that URL, serialized once. The endpoint sends
 * exactly this string and the issuer hashes exactly this string for
 * `vct#integrity`, so the digest matches the served bytes.
 */
export function hostedVctDocument(
    typeMetadata: object,
    vctUrl: string,
): string {
    return JSON.stringify({ ...typeMetadata, vct: vctUrl });
}

/**
 * Integrity metadata of a document (W3C Subresource Integrity, as SD-JWT VC
 * Section 7 uses it for `vct#integrity`): `sha256-` and the standard Base64
 * SHA-256 digest of its UTF-8 bytes.
 */
export function subresourceIntegrity(document: string): string {
    return `sha256-${createHash("sha256").update(document, "utf8").digest("base64")}`;
}

/**
 * The `vct` of an SD-JWT VC and its `vct#integrity`. A `vct` URI is used as
 * configured. Type metadata EUDIPLO hosts is served at `hostedUrl` and pinned
 * with `vct#integrity` (SD-JWT VC Section 3.2.2.2, ETSI TS 119 472-1
 * EAA-5.2.1.2), the digest of the exact document the endpoint serves, so a
 * wallet notices a later change to it. Without type metadata the endpoint
 * serves nothing to pin.
 */
export function sdJwtVct(
    configured: string | object | null | undefined,
    hostedUrl: string,
): { vct: string; vctIntegrity?: string } {
    if (typeof configured === "string") return { vct: configured };
    if (!configured) return { vct: hostedUrl };
    return {
        vct: hostedUrl,
        vctIntegrity: subresourceIntegrity(
            hostedVctDocument(configured, hostedUrl),
        ),
    };
}

/**
 * The `vct#integrity` claim of a credential whose issued `vct` is
 * `issuedVct`: only while it is still the document the digest pins, as a
 * claim may have replaced the `vct`.
 */
export function vctIntegrityClaim(
    issuedVct: unknown,
    resolved: { vct: string; vctIntegrity?: string },
): { "vct#integrity"?: string } {
    return resolved.vctIntegrity && issuedVct === resolved.vct
        ? { "vct#integrity": resolved.vctIntegrity }
        : {};
}
