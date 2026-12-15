import * as x509 from "@peculiar/x509";
import { describe, expect, it, vi } from "vitest";
import { CrlCertificatePathRevocation } from "./crl-certificate-path-revocation.js";

describe("CrlCertificatePathRevocation", () => {
    const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };

    async function selfSigned(name: string, serialNumber: string) {
        const keys = (await crypto.subtle.generateKey(algorithm, true, [
            "sign",
            "verify",
        ])) as CryptoKeyPair;
        return x509.X509CertificateGenerator.createSelfSigned({
            serialNumber,
            name,
            notBefore: new Date(Date.now() - 60_000),
            notAfter: new Date(Date.now() + 3_600_000),
            keys,
            signingAlgorithm: algorithm,
        });
    }

    it("checks the certificate with the issuer as the only CA its CRL may come from", async () => {
        const cert = await selfSigned("CN=Signer", "0a");
        const issuer = await selfSigned("CN=Issuing CA", "01");
        const status = {
            isValid: false,
            revokedAt: new Date(),
            reason: "keyCompromise",
        };
        const checkCertificateRevocation = vi.fn().mockResolvedValue(status);

        await expect(
            new CrlCertificatePathRevocation({
                checkCertificateRevocation,
            }).checkRevocation(cert, issuer),
        ).resolves.toBe(status);
        expect(checkCertificateRevocation).toHaveBeenCalledWith(
            cert.toString("base64"),
            [issuer.toString("base64")],
        );
    });
});
