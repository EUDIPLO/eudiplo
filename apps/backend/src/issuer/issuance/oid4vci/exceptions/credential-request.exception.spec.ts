import { describe, expect, it } from "vitest";
import { rejectionReason } from "../../../../event-register/domain/event-reasons.js";
import {
    type CredentialRequestErrorCode,
    CredentialRequestException,
} from "./credential-request.exception.js";

/** A record, so that a new code does not compile without an entry here. */
const CODES: Record<CredentialRequestErrorCode, true> = {
    invalid_credential_request: true,
    unknown_credential_configuration: true,
    unknown_credential_identifier: true,
    invalid_proof: true,
    invalid_nonce: true,
    invalid_encryption_parameters: true,
    credential_request_denied: true,
};

describe("CredentialRequestException", () => {
    it.each(Object.keys(CODES))(
        "%s has its own reason in the event register",
        (code) => {
            expect(rejectionReason(code)).not.toBe("The request was refused");
        },
    );

    it("has the description as its message, for the logs", () => {
        expect(
            new CredentialRequestException("invalid_nonce", "It has expired")
                .message,
        ).toBe("It has expired");
    });

    it("limits the description to the allowed characters, but not its message", () => {
        const description = 'bad "proof"\n\tline';
        const error = new CredentialRequestException(
            "invalid_proof",
            description,
        );
        expect(error.getResponse()).toEqual({
            error: "invalid_proof",
            error_description: "bad proof line",
        });
        expect(error.message).toBe(description);
    });
});
