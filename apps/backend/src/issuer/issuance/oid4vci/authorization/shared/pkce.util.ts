import { tokenErrorResponse } from "../../exceptions/token-error.exception.js";
import { OAuthError } from "../domain/oauth-error.js";
import { assertS256CodeChallenge, checkPkce } from "../domain/pkce.js";

/**
 * Require PKCE with `S256` on a pushed authorization request to the chained
 * authorization servers, mapped to their HTTP errors.
 */
export function assertPkceCodeChallenge(
    codeChallenge?: string,
    codeChallengeMethod?: string,
): void {
    try {
        assertS256CodeChallenge(codeChallenge, codeChallengeMethod);
    } catch (error) {
        if (error instanceof OAuthError) {
            throw tokenErrorResponse(error);
        }
        throw error;
    }
}

/**
 * PKCE check at the token endpoint of the chained authorization servers
 * (RFC 7636 Section 4.6), answered with RFC 6749 Section 5.2 token errors.
 */
export function verifyPkceCodeChallenge(
    codeChallenge?: string,
    codeChallengeMethod?: string,
    codeVerifier?: string,
): void {
    // The authorization request is rejected without an S256 challenge, so a
    // session without one must never be redeemable.
    if (!codeChallenge || codeChallengeMethod !== "S256") {
        throw tokenErrorResponse(
            new OAuthError("invalid_grant", "PKCE with S256 is required"),
        );
    }
    const result = checkPkce(codeChallenge, codeChallengeMethod, codeVerifier);
    if (result === "mismatch") {
        throw tokenErrorResponse(
            new OAuthError("invalid_grant", "Invalid code_verifier"),
        );
    }
    if (result === "missing_verifier") {
        throw tokenErrorResponse(
            new OAuthError("invalid_request", "code_verifier is required"),
        );
    }
}
