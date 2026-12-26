import { type KeyObject, X509Certificate } from "node:crypto";
import { compactVerify, decodeProtectedHeader } from "jose";

/**
 * Accepted `alg` values of a schema metadata JWT, each with the key it needs:
 * a curve (OpenSSL name) for ECDSA (RFC 7518, Section 3.4), or RSA.
 */
const KEY_OF_ALGORITHM: Readonly<Record<string, string>> = {
    ES256: "prime256v1",
    ES384: "secp384r1",
    ES512: "secp521r1",
    RS256: "rsa",
};

/** The JWT header names no usable signature; the message says why. */
export class SchemaMetadataSignatureError extends Error {}

export interface SchemaMetadataSignature {
    /** Subject of the certificate, on one line; empty when it has none. */
    signerSubject: string;
    /** Whether `signature` (base64url) over `data` is valid. */
    verify(data: string, signature: string): Promise<boolean>;
}

/**
 * Reads who signed a schema metadata JWT from the first certificate of its
 * `x5c` header. That certificate comes with the JWT and is checked against
 * nothing: a valid signature shows that the holder of its key signed the JWT,
 * not who the holder is.
 *
 * @throws SchemaMetadataSignatureError when the header has no readable
 * certificate, or an `alg` that is not accepted or does not fit its key
 */
export function readSchemaMetadataSignature(
    signedJwt: string,
): SchemaMetadataSignature {
    const { alg, x5c } = readHeader(signedJwt);
    if (typeof alg !== "string" || !Object.hasOwn(KEY_OF_ALGORITHM, alg)) {
        throw new SchemaMetadataSignatureError(
            `Schema metadata JWT must be signed with one of ${Object.keys(KEY_OF_ALGORITHM).join(", ")}`,
        );
    }

    const { certificate, publicKey } = readCertificate(
        Array.isArray(x5c) ? x5c[0] : undefined,
    );
    if (keyName(publicKey) !== KEY_OF_ALGORITHM[alg]) {
        throw new SchemaMetadataSignatureError(
            "The alg header of the schema metadata JWT does not match the key of its certificate",
        );
    }

    return {
        // Node puts one attribute on each line.
        signerSubject: (certificate.subject ?? "").replaceAll("\n", ", "),
        verify: async (data, signature) => {
            try {
                await compactVerify(`${data}.${signature}`, publicKey, {
                    algorithms: [alg],
                });
                return true;
            } catch {
                return false;
            }
        },
    };
}

function readHeader(signedJwt: string): { alg?: unknown; x5c?: unknown } {
    try {
        return decodeProtectedHeader(signedJwt);
    } catch {
        throw new SchemaMetadataSignatureError(
            "Schema metadata JWT has no valid header",
        );
    }
}

function readCertificate(encoded: unknown): {
    certificate: X509Certificate;
    publicKey: KeyObject;
} {
    if (typeof encoded !== "string") {
        throw new SchemaMetadataSignatureError(
            "Schema metadata JWT does not contain x5c certificate chain in header",
        );
    }
    try {
        const certificate = new X509Certificate(Buffer.from(encoded, "base64"));
        // The getter decodes the key, and throws when it cannot.
        return { certificate, publicKey: certificate.publicKey };
    } catch {
        throw new SchemaMetadataSignatureError(
            "The x5c header of the schema metadata JWT does not start with a certificate that has a readable key",
        );
    }
}

function keyName(key: KeyObject): string | undefined {
    return key.asymmetricKeyType === "ec"
        ? key.asymmetricKeyDetails?.namedCurve
        : key.asymmetricKeyType;
}
