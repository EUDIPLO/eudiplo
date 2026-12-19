import { describe, expect, it } from "vitest";
import {
    chainCa,
    constraintBreakingChain,
} from "../../../test/trust/certificate-chain.fixture.js";
import { CertificatePathConstraintViolation } from "../../shared/utils/certificate-path-constraints.util.js";
import {
    AttestationCertificateNotValid,
    AttestationCertificatePathConstraintViolation,
    assertAttestationPathConstraints,
    assertAttestationPathValidAt,
} from "./attestation-certificate-validity.js";

describe("assertAttestationPathValidAt", () => {
    const now = new Date("2026-07-01T00:00:00Z");
    const valid = {
        notBefore: new Date("2026-01-01T00:00:00Z"),
        notAfter: new Date("2027-01-01T00:00:00Z"),
    };
    const expired = {
        notBefore: new Date("2025-01-01T00:00:00Z"),
        notAfter: new Date("2026-01-01T00:00:00Z"),
    };

    it("reports the first certificate outside its period, from the signing certificate up", () => {
        expect(() =>
            assertAttestationPathValidAt([valid, expired, expired], 2, now),
        ).toThrow(
            "Intermediate certificate has expired (notAfter 2026-01-01T00:00:00.000Z, checked at 2026-07-01T00:00:00.000Z)",
        );
    });

    it("checks no certificate above the listed one", () => {
        expect(() =>
            assertAttestationPathValidAt([valid, expired], 0, now),
        ).not.toThrow();
    });

    it("writes a date that is not a number as invalid", () => {
        const invalid = new Date(Number.NaN);
        let error: unknown;
        try {
            assertAttestationPathValidAt(
                [valid, { notBefore: invalid, notAfter: invalid }],
                1,
                now,
            );
        } catch (e) {
            error = e;
        }

        expect(error).toBeInstanceOf(AttestationCertificateNotValid);
        expect(error).toMatchObject({
            position: "trust list",
            validity: "not_yet_valid",
            message:
                "Trust list certificate is not yet valid (notBefore invalid, checked at 2026-07-01T00:00:00.000Z)",
        });
    });
});

describe("assertAttestationPathConstraints", () => {
    it("names the certificate by its place and keeps the violation as cause", async () => {
        const root = await chainCa("CN=Wallet Provider CA");
        const { chain } = await constraintBreakingChain(root, "not a CA");

        let error: unknown;
        try {
            assertAttestationPathConstraints([...chain, root.cert], 2);
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(
            AttestationCertificatePathConstraintViolation,
        );
        expect(error).toMatchObject({ position: "intermediate" });
        expect((error as Error).cause).toBeInstanceOf(
            CertificatePathConstraintViolation,
        );
        expect((error as Error).message).not.toContain("CN=");
    });

    it("reports the listed certificate as trust list certificate", async () => {
        const root = await chainCa("CN=Wallet Provider CA");
        const { chain } = await constraintBreakingChain(root, "not a CA");

        // The CA:FALSE certificate listed as the path end.
        expect(() => assertAttestationPathConstraints(chain, 1)).toThrow(
            "Trust list certificate breaks a certificate path constraint",
        );
    });

    it("checks no certificate above the listed one", async () => {
        const root = await chainCa("CN=Wallet Provider CA");
        const { chain } = await constraintBreakingChain(root, "not a CA");

        expect(() =>
            assertAttestationPathConstraints([...chain, root.cert], 0),
        ).not.toThrow();
    });
});
