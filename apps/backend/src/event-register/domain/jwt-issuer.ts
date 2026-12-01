/**
 * The `iss` claim of a compact JWS, read without verifying it, or `null`.
 * For the event register only, to name the provider of an attestation the
 * caller has already checked (or is reporting as failed).
 */
export function unverifiedJwtIssuer(jwt: string | undefined): string | null {
    const payload = jwt?.split(".")[1];
    if (!payload) return null;
    try {
        const claims = JSON.parse(
            Buffer.from(payload, "base64url").toString("utf8"),
        ) as { iss?: unknown };
        return typeof claims.iss === "string" ? claims.iss.slice(0, 512) : null;
    } catch {
        return null;
    }
}
