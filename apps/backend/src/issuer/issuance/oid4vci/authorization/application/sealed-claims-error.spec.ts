import { describe, expect, it } from "vitest";
import {
    CredentialClaimsResolutionError,
    CredentialClaimsSourceFailed,
} from "../../../../configuration/credentials/domain/credential-claims.js";
import {
    SubjectBindingRejected,
    SubjectBindingSessionMismatch,
} from "../../../../configuration/credentials/domain/subject-binding.js";
import { claimsUnavailable } from "./sealed-claims-error.js";

describe("claimsUnavailable", () => {
    it("is true for the failures the credential endpoint reports", () => {
        expect(
            claimsUnavailable(
                new CredentialClaimsResolutionError("claims_unavailable", "x"),
            ),
        ).toBe(true);
        expect(
            claimsUnavailable(new CredentialClaimsSourceFailed("HTTP 500")),
        ).toBe(true);
        expect(
            claimsUnavailable(
                Object.create(SubjectBindingRejected.prototype) as Error,
            ),
        ).toBe(true);
        expect(
            claimsUnavailable(
                Object.create(SubjectBindingSessionMismatch.prototype) as Error,
            ),
        ).toBe(true);
    });

    it("is false for any other error", () => {
        expect(claimsUnavailable(new Error("database down"))).toBe(false);
        expect(claimsUnavailable(undefined)).toBe(false);
    });
});
