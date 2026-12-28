import { describe, expect, it } from "vitest";
import { certificateNotBefore } from "../../../../crypto/key/cert/certificate-builder.service.js";
import {
    clampCredentialValidityToCertificate,
    roundedCredentialValidity,
} from "./credential-time.util.js";

const at = (iso: string) => new Date(iso).getTime();
const sec = (iso: string) => at(iso) / 1000;
const DAY = 24 * 60 * 60;

describe("roundedCredentialValidity", () => {
    const now = at("2026-10-01T15:18:42Z");

    it.each([
        ["undefined", undefined],
        ["null", null],
    ])("rounds to the hour with granularity %s", (_label, granularity) => {
        expect(roundedCredentialValidity(300, granularity, now)).toEqual({
            issuedAt: sec("2026-10-01T15:00:00Z"),
            expiresAt: sec("2026-10-01T16:00:00Z"),
        });
    });

    it("rounds to the granularity of the configuration", () => {
        expect(roundedCredentialValidity(300, 60, now)).toEqual({
            issuedAt: sec("2026-10-01T15:18:00Z"),
            expiresAt: sec("2026-10-01T15:24:00Z"),
        });
    });

    it("does not round with granularity 1", () => {
        expect(roundedCredentialValidity(300, 1, now)).toEqual({
            issuedAt: sec("2026-10-01T15:18:42Z"),
            expiresAt: sec("2026-10-01T15:23:42Z"),
        });
    });
});

describe("clampCredentialValidityToCertificate", () => {
    const certificate = {
        notBefore: new Date("2026-10-01T12:21:58Z"),
        notAfter: new Date("2027-10-01T12:21:58Z"),
    };

    it("moves the issuance time up to a certificate created within the hour", () => {
        const now = at("2026-10-01T12:30:00Z");
        const result = clampCredentialValidityToCertificate(
            roundedCredentialValidity(DAY, undefined, now),
            certificate,
            now,
        );
        expect(result.issuedAt).toBe(sec("2026-10-01T12:21:58Z"));
        expect(result.expiresAt).toBe(sec("2026-10-02T13:00:00Z"));
    });

    it("keeps the rounded validity when it lies within the certificate", () => {
        const now = at("2026-10-01T14:30:00Z");
        const rounded = roundedCredentialValidity(DAY, undefined, now);
        expect(
            clampCredentialValidityToCertificate(rounded, certificate, now),
        ).toEqual(rounded);
    });

    it("clamps to the certificate with a small granularity too", () => {
        const now = at("2026-10-01T12:22:10Z");
        const result = clampCredentialValidityToCertificate(
            roundedCredentialValidity(300, 60, now),
            certificate,
            now,
        );
        expect(result.issuedAt).toBe(sec("2026-10-01T12:22:00Z"));
        expect(result.expiresAt).toBe(sec("2026-10-01T12:28:00Z"));

        const early = at("2026-10-01T12:21:59Z");
        expect(
            clampCredentialValidityToCertificate(
                roundedCredentialValidity(300, 60, early),
                certificate,
                early,
            ).issuedAt,
        ).toBe(sec("2026-10-01T12:21:58Z"));
    });

    it("caps the expiry at the certificate expiry", () => {
        const now = at("2027-09-30T12:00:00Z");
        const result = clampCredentialValidityToCertificate(
            roundedCredentialValidity(365 * DAY, undefined, now),
            certificate,
            now,
        );
        expect(result.expiresAt).toBe(sec("2027-10-01T12:21:58Z"));
    });

    it("throws when the certificate is not yet valid", () => {
        const now = at("2026-10-01T12:00:00Z");
        expect(() =>
            clampCredentialValidityToCertificate(
                roundedCredentialValidity(DAY, undefined, now),
                certificate,
                now,
            ),
        ).toThrow(/not valid at issuance time/);
    });

    it("throws when the certificate has expired", () => {
        const now = at("2027-10-01T13:00:00Z");
        expect(() =>
            clampCredentialValidityToCertificate(
                roundedCredentialValidity(DAY, undefined, now),
                certificate,
                now,
            ),
        ).toThrow(/not valid at issuance time/);
    });

    it("never clamps for certificates generated with an hour-aligned notBefore", () => {
        const created = new Date("2026-10-01T12:21:58Z");
        const generated = {
            notBefore: certificateNotBefore(created),
            notAfter: new Date("2027-10-01T12:21:58Z"),
        };
        const now = at("2026-10-01T12:30:00Z");
        const rounded = roundedCredentialValidity(DAY, undefined, now);
        expect(
            clampCredentialValidityToCertificate(rounded, generated, now),
        ).toEqual(rounded);
    });
});
