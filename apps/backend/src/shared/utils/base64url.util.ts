/**
 * Text that is not base64url without padding (RFC 7515 Section 2, the
 * alphabet of RFC 4648 Section 5).
 */
export class MalformedBase64UrlError extends Error {
    override readonly name = "MalformedBase64UrlError";
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/**
 * Decodes base64url without padding (RFC 7515 Section 2) and refuses text
 * that is not: Node's `Buffer.from(text, "base64url")` skips characters
 * outside the alphabet, padding and whitespace, which RFC 4648 Section 3.3
 * requires a decoder to reject, and reads the `+` and `/` of standard base64.
 *
 * A length that leaves one character over (4n + 1) encodes no whole byte
 * and is refused too.
 *
 * @param text The base64url text
 * @param what What the text is, for the error message
 * @returns The decoded bytes
 * @throws MalformedBase64UrlError when the text is empty or not base64url
 */
export function decodeBase64UrlStrict(text: string, what: string): Buffer {
    if (
        typeof text !== "string" ||
        !BASE64URL.test(text) ||
        text.length % 4 === 1
    ) {
        throw new MalformedBase64UrlError(
            `${what} is not base64url without padding`,
        );
    }
    return Buffer.from(text, "base64url");
}
