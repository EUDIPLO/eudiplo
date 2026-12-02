import { describe, expect, it } from "vitest";
import { deferralCause } from "./deferred-transaction-event.js";

describe("deferralCause", () => {
    it("names the subject-binding check when it held the claims for review", () => {
        expect(deferralCause({ deferred: true, heldForReview: true })).toBe(
            "subject_binding",
        );
    });

    it("names the claims source when it deferred", () => {
        expect(deferralCause({ deferred: true })).toBe("claims_source");
    });

    it("names approval when nothing else deferred", () => {
        expect(deferralCause(undefined)).toBe("approval");
        expect(deferralCause({ deferred: false })).toBe("approval");
    });
});
