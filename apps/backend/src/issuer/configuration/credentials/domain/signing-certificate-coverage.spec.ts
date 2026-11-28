import { describe, expect, it } from "vitest";
import {
    CredentialOutlivesSigningCertificate,
    credentialExpiryWithinCertificate,
} from "./signing-certificate-coverage.js";

const end = new Date("2027-01-01T00:00:00Z");
const endSeconds = end.getTime() / 1000;
// A fixed time before the end, so the tests do not depend on the clock.
const now = endSeconds - 30 * 24 * 60 * 60;
const options = (configured: boolean) => ({
    configured,
    keyChainId: "attestation",
    now,
});

describe("credentialExpiryWithinCertificate", () => {
    it("keeps an expiry the certificate chain covers", () => {
        expect(
            credentialExpiryWithinCertificate(endSeconds, end, options(true)),
        ).toBe(endSeconds);
    });

    it("refuses a configured expiry after the certificate chain instead of shortening it", () => {
        expect(() =>
            credentialExpiryWithinCertificate(
                endSeconds + 1,
                end,
                options(true),
            ),
        ).toThrow(CredentialOutlivesSigningCertificate);
    });

    it("names the key chain and both dates in the error", () => {
        expect(() =>
            credentialExpiryWithinCertificate(
                endSeconds + 3600,
                end,
                options(true),
            ),
        ).toThrow(
            /2027-01-01T01:00:00.000Z.*"attestation".*2027-01-01T00:00:00.000Z/,
        );
    });

    it("caps a default or derived expiry at the certificate chain", () => {
        expect(
            credentialExpiryWithinCertificate(
                endSeconds + 3600,
                end,
                options(false),
            ),
        ).toBe(endSeconds);
    });

    it("refuses a default expiry when the certificate chain has already expired", () => {
        expect(() =>
            credentialExpiryWithinCertificate(endSeconds + 3600, end, {
                ...options(false),
                now: endSeconds,
            }),
        ).toThrow(CredentialOutlivesSigningCertificate);
    });

    it("keeps the expiry without a certificate to check against", () => {
        expect(
            credentialExpiryWithinCertificate(
                endSeconds + 3600,
                undefined,
                options(true),
            ),
        ).toBe(endSeconds + 3600);
    });
});
