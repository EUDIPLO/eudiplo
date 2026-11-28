import * as x509 from "@peculiar/x509";
import { beforeAll, describe, expect, it } from "vitest";
import {
    certificateChainValidityEnd,
    signingCertificateNotAfter,
} from "./certificate-validity.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const now = new Date("2026-11-27T00:00:00Z");

async function certificate(notAfter: Date): Promise<string> {
    const keys = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
    );
    const cert = await x509.X509CertificateGenerator.createSelfSigned({
        serialNumber: "01",
        name: "CN=Test",
        notBefore: new Date(now.getTime() - DAY_MS),
        notAfter,
        signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
        keys,
    });
    return cert.toString("pem");
}

describe("certificate validity", () => {
    let leaf: string;
    let ca: string;
    let expiredCa: string;

    beforeAll(async () => {
        x509.cryptoProvider.set(crypto);
        leaf = await certificate(new Date(now.getTime() + 365 * DAY_MS));
        ca = await certificate(new Date(now.getTime() + 100 * DAY_MS));
        expiredCa = await certificate(new Date(now.getTime() - 1000));
    });

    describe("certificateChainValidityEnd", () => {
        it("is the earliest notAfter of the chain", () => {
            expect(certificateChainValidityEnd([leaf, ca, undefined])).toEqual(
                new Date(now.getTime() + 100 * DAY_MS),
            );
        });

        it("is undefined without a certificate", () => {
            expect(certificateChainValidityEnd([null, ""])).toBeUndefined();
        });
    });

    describe("signingCertificateNotAfter", () => {
        it("gives the configured validity without a CA", () => {
            expect(signingCertificateNotAfter(now, 30)).toEqual(
                new Date(now.getTime() + 30 * DAY_MS),
            );
        });

        it("ends no later than the CA certificate", () => {
            expect(signingCertificateNotAfter(now, 365, ca)).toEqual(
                new Date(now.getTime() + 100 * DAY_MS),
            );
            expect(signingCertificateNotAfter(now, 30, ca)).toEqual(
                new Date(now.getTime() + 30 * DAY_MS),
            );
        });

        it("is not shortened by a CA certificate that has already expired", () => {
            expect(signingCertificateNotAfter(now, 30, expiredCa)).toEqual(
                new Date(now.getTime() + 30 * DAY_MS),
            );
        });
    });
});
