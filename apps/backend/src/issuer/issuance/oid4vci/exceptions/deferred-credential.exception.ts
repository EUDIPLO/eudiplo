import { HttpException, HttpStatus } from "@nestjs/common";
import { sanitizeErrorDescription } from "./token-error.exception.js";

/**
 * OID4VCI Deferred Credential Error Codes as defined in:
 * https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html#name-deferred-credential-error-r
 */
export type DeferredCredentialErrorCode =
    "invalid_transaction_id" | "credential_request_denied";

/**
 * Exception for OID4VCI Deferred Credential errors (Section 9.3), answered
 * with HTTP 400:
 *
 * - `invalid_transaction_id`: The transaction_id is unknown, belongs to
 *   another session, has expired or was already used to obtain a Credential.
 *
 * - `credential_request_denied`: The Credential Issuer can no longer issue
 *   the Credential: the transaction was marked failed or an approver
 *   rejected it. The Wallet should stop polling for this transaction_id.
 *
 * A transaction that is still pending is not an error: Section 9.2 answers it
 * with HTTP 202, `transaction_id` and `interval`.
 *
 * The description can be text of an operator, so it is limited to the
 * characters Section 8.3.1.2 allows.
 */
export class DeferredCredentialException extends HttpException {
    constructor(error: DeferredCredentialErrorCode, errorDescription?: string) {
        const response: {
            error: DeferredCredentialErrorCode;
            error_description?: string;
        } = {
            error,
        };
        const sanitized = errorDescription
            ? sanitizeErrorDescription(errorDescription)
            : undefined;
        if (sanitized) {
            response.error_description = sanitized;
        }
        super(response, HttpStatus.BAD_REQUEST);
    }
}
