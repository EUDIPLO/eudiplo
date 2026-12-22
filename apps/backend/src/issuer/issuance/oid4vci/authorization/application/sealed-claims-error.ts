import {
    CredentialClaimsResolutionError,
    CredentialClaimsSourceFailed,
} from "../../../../configuration/credentials/domain/credential-claims.js";
import {
    SubjectBindingRejected,
    SubjectBindingSessionMismatch,
} from "../../../../configuration/credentials/domain/subject-binding.js";

/**
 * Whether resolving the claims a refresh token would carry
 * (`refreshTokenClaims: "token"`) failed for a reason the credential
 * endpoint reports: a source without a value or unreachable, or a subject
 * binding that refuses. The token is then issued without a refresh token,
 * the grant stays valid, and the credential request answers with the
 * reason. Any other failure is an error of EUDIPLO and passes through.
 */
export function claimsUnavailable(error: unknown): boolean {
    return (
        error instanceof CredentialClaimsResolutionError ||
        error instanceof CredentialClaimsSourceFailed ||
        error instanceof SubjectBindingRejected ||
        error instanceof SubjectBindingSessionMismatch
    );
}
