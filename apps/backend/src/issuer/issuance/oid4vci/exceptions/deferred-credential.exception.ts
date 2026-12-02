import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * OID4VCI Deferred Credential Error Codes as defined in:
 * https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html#name-deferred-credential-error-r
 */
export type DeferredCredentialErrorCode =
    | "invalid_transaction_id"
    | "credential_request_denied";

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
 */
export class DeferredCredentialException extends HttpException {
    constructor(error: DeferredCredentialErrorCode, errorDescription?: string) {
        const response: {
            error: DeferredCredentialErrorCode;
            error_description?: string;
        } = {
            error,
        };
        if (errorDescription) {
            response.error_description = errorDescription;
        }
        super(response, HttpStatus.BAD_REQUEST);
    }
}
