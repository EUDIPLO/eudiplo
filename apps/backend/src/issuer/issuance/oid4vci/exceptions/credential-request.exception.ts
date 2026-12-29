import { HttpException, HttpStatus } from "@nestjs/common";
import { sanitizeErrorDescription } from "./token-error.exception.js";

/**
 * OID4VCI Credential Request Error Codes as defined in:
 * https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html#name-credential-request-errors
 */
export type CredentialRequestErrorCode =
    | "invalid_credential_request"
    | "unknown_credential_configuration"
    | "unknown_credential_identifier"
    | "invalid_proof"
    | "invalid_nonce"
    | "invalid_encryption_parameters"
    | "credential_request_denied";

/**
 * Exception for OID4VCI Credential Request errors.
 *
 * According to the OID4VCI specification (Section 8.3.1.2), the response
 * MUST use HTTP status code 400 and contain `error` and optionally `error_description`.
 *
 * Error codes:
 * - `invalid_credential_request`: The Credential Request is missing a required parameter,
 *   includes an unsupported parameter or parameter value, repeats the same parameter,
 *   or is otherwise malformed.
 * - `unknown_credential_configuration`: Requested Credential Configuration is unknown.
 * - `unknown_credential_identifier`: Requested Credential identifier is unknown.
 * - `invalid_proof`: The `proofs` parameter in the Credential Request is invalid:
 *   (1) if the field is missing, or (2) one of the provided key proofs is invalid,
 *   or (3) if at least one of the key proofs does not contain a `c_nonce` value.
 * - `invalid_nonce`: The `proofs` parameter in the Credential Request uses an invalid nonce.
 * - `invalid_encryption_parameters`: Encryption parameters are either invalid or missing
 *   when the Credential Issuer requires encrypted responses.
 * - `credential_request_denied`: The Credential Request has not been accepted.
 *   The Wallet SHOULD treat this error as unrecoverable.
 */
export class CredentialRequestException extends HttpException {
    constructor(
        error: CredentialRequestErrorCode,
        errorDescription?: string,
        options?: ErrorOptions,
    ) {
        const response: {
            error: CredentialRequestErrorCode;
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
        super(response, HttpStatus.BAD_REQUEST, options);
        // Nest would name the class instead, and the logs with it.
        if (errorDescription) this.message = errorDescription;
    }
}

/**
 * The issuer failed to handle a valid credential request, for example
 * because its signing service did not answer. This is no credential request
 * error of OID4VCI 1.0 Section 8.3.1.2, which are errors of the request and
 * answered with HTTP 400; `credential_request_denied` in particular tells
 * the wallet not to try again. The response is HTTP 500 with `server_error`
 * (RFC 6749 Section 4.1.2.1), and the wallet can send the request again with
 * a fresh nonce.
 */
export class CredentialIssuerServerError extends HttpException {
    constructor(errorDescription: string) {
        super(
            { error: "server_error", error_description: errorDescription },
            HttpStatus.INTERNAL_SERVER_ERROR,
        );
    }
}
