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
