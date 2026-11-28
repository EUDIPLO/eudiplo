import { describe, expect, it } from "vitest";
import {
    StatusListSigningCertificateExpired,
    statusListTokenExpiry,
} from "./status-list-token-expiry.js";

describe("statusListTokenExpiry", () => {
    const now = 1_800_000_000;

    it("expires after the ttl when the certificate outlives it", () => {
        expect(
            statusListTokenExpiry(now, 3600, new Date((now + 7200) * 1000)),
        ).toBe(now + 3600);
    });

    it("expires with the certificate chain when that ends first", () => {
        expect(
            statusListTokenExpiry(now, 3600, new Date((now + 600) * 1000)),
        ).toBe(now + 600);
    });

    it("refuses to sign when the certificate chain has expired", () => {
        expect(() =>
            statusListTokenExpiry(now, 3600, new Date(now * 1000)),
        ).toThrow(StatusListSigningCertificateExpired);
        expect(() =>
            statusListTokenExpiry(now, 3600, new Date((now - 60) * 1000)),
        ).toThrow(/Rotate the key chain or renew its certificate/);
    });

    it("expires after the ttl without a certificate to check against", () => {
        expect(statusListTokenExpiry(now, 3600, undefined)).toBe(now + 3600);
    });
});
