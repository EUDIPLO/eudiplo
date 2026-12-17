/**
 * Client credentials of an `Authorization: Basic` header, as RFC 6749
 * Section 2.3.1 defines them: the client ID and secret are form-encoded,
 * joined by the first colon (RFC 7617 Section 2) and base64-encoded.
 *
 * - `absent`: no header, or another scheme.
 * - `malformed`: the Basic scheme, but no credentials, no colon or an
 *   invalid percent-encoding.
 */
export type BasicClientCredentials =
    | { kind: "absent" }
    | { kind: "malformed" }
    | { kind: "present"; clientId: string; clientSecret: string };

/**
 * Reads the client credentials of an `Authorization` header. The scheme name
 * is case-insensitive (RFC 9110 Section 11.1). No regular expression: a
 * backtracking pattern over whitespace would take quadratic time on a crafted
 * header.
 */
export function parseBasicClientCredentials(
    authorization: string | undefined,
): BasicClientCredentials {
    if (!authorization || authorization.length < 6) return { kind: "absent" };
    if (authorization.slice(0, 5).toLowerCase() !== "basic") {
        return { kind: "absent" };
    }
    if (authorization[5].trim() !== "") return { kind: "absent" };
    const encoded = authorization.slice(6).trim();
    if (!encoded) return { kind: "malformed" };
    const decoded = Buffer.from(encoded, "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator < 0) return { kind: "malformed" };
    try {
        return {
            kind: "present",
            clientId: decodeFormComponent(decoded.slice(0, separator)),
            clientSecret: decodeFormComponent(decoded.slice(separator + 1)),
        };
    } catch {
        return { kind: "malformed" };
    }
}

/** `application/x-www-form-urlencoded` decoding of one component. */
function decodeFormComponent(value: string): string {
    return decodeURIComponent(value.replaceAll("+", " "));
}
