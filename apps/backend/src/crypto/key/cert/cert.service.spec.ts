import { readFileSync } from "node:fs";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import * as x509 from "@peculiar/x509";
import { describe, expect, it, vi } from "vitest";
import type { CertificateInfo } from "./cert.service.js";
import { CertService } from "./cert.service.js";

const CERT_WITH_DNS_SAN = `-----BEGIN CERTIFICATE-----
MIIBbDCCARKgAwIBAgIJAOOoODRto2cKMAoGCCqGSM49BAMCMB8xHTAbBgNVBAMM
FHZlcmlmaWVyLmV4YW1wbGUuY29tMB4XDTI2MDkyMjEwNDM1MFoXDTM2MDkxOTEw
NDM1MFowHzEdMBsGA1UEAwwUdmVyaWZpZXIuZXhhbXBsZS5jb20wWTATBgcqhkjO
PQIBBggqhkjOPQMBBwNCAAT1AqdckLj7o4uelHb+626saovJ7d+vv6WoEl1u3Tas
HuyyRvx0Vu8gGGqzDlbe83jTF/1olt+Cb/guGQ0L59WwozcwNTAzBgNVHREELDAq
ghR2ZXJpZmllci5leGFtcGxlLmNvbYISYmFja3VwLmV4YW1wbGUuY29tMAoGCCqG
SM49BAMCA0gAMEUCIGtziyKJrWj8lXvunU/rLcNalJ6f1i4sTwBg6L9kP9acAiEA
rC7lqxI8o1f4AhtcHBjqYl+BeJC1FC9vWw69QjwkbaM=
-----END CERTIFICATE-----`;

const certService = new CertService({} as never, {} as never);
const certificateInfo = (pem: string) => ({ crt: [pem] }) as CertificateInfo;

describe("CertService.getCertDnsName", () => {
    it("returns the first DNS Subject Alternative Name", () => {
        expect(
            certService.getCertDnsName(certificateInfo(CERT_WITH_DNS_SAN)),
        ).toBe("verifier.example.com");
    });

    it("prefers the DNS name that equals the given host, whatever its case and position", () => {
        const cert = certificateInfo(CERT_WITH_DNS_SAN);
        expect(certService.getCertDnsName(cert, "Backup.Example.com")).toBe(
            "backup.example.com",
        );
        // No name of the certificate equals the host: the first one.
        expect(certService.getCertDnsName(cert, "other.example.com")).toBe(
            "verifier.example.com",
        );
    });

    it("rejects a certificate without a DNS Subject Alternative Name", () => {
        const certWithoutSan = readFileSync(
            new URL("../../../../test/cert.pem", import.meta.url),
            "utf8",
        );

        expect(() =>
            certService.getCertDnsName(certificateInfo(certWithoutSan)),
        ).toThrow(BadRequestException);
    });
});

describe("CertService.validateCertificate", () => {
    it("passes the rest of the chain and the root CA to the CRL check", async () => {
        const checkCertificateRevocation = vi
            .fn()
            .mockResolvedValue({ isValid: true });
        const service = new CertService(
            {} as never,
            {} as never,
            {
                checkCertificateRevocation,
            } as never,
        );

        await service.validateCertificate({
            crt: [CERT_WITH_DNS_SAN, "intermediate"],
            keyChain: { rootCertificate: "root" },
        } as CertificateInfo);

        expect(checkCertificateRevocation).toHaveBeenCalledWith(
            CERT_WITH_DNS_SAN,
            ["intermediate", "root"],
        );
    });
});

describe("CertService.validateCertificate with EUDIPLO's own CRL", () => {
    async function leafNaming(urls: string[]): Promise<string> {
        x509.cryptoProvider.set(crypto);
        const keys = await crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" },
            true,
            ["sign", "verify"],
        );
        const cert = await x509.X509CertificateGenerator.createSelfSigned({
            serialNumber: "01",
            name: "CN=Leaf",
            keys,
            notBefore: new Date(Date.now() - 60_000),
            notAfter: new Date(Date.now() + 86_400_000),
            signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
            extensions: [new x509.CRLDistributionPointsExtension(urls)],
        });
        return cert.toString("pem");
    }

    const OWN = "https://issuer.example/issuers/t/key-chains/k/crl";

    function serviceWith(publishesCrl: boolean) {
        const checkCertificateRevocation = vi
            .fn()
            .mockResolvedValue({ isValid: true });
        const service = new CertService(
            { publishesCrl: () => publishesCrl } as never,
            { getOrThrow: () => "https://issuer.example" } as never,
            { checkCertificateRevocation } as never,
        );
        return { service, checkCertificateRevocation };
    }

    it("does not fetch the CRL EUDIPLO publishes for the key chain itself", async () => {
        const { service, checkCertificateRevocation } = serviceWith(true);
        const result = await service.validateCertificate({
            tenantId: "t",
            crt: [await leafNaming([OWN])],
            keyChain: { id: "k" },
        } as CertificateInfo);
        expect(result.isValid).toBe(true);
        expect(checkCertificateRevocation).not.toHaveBeenCalled();
    });

    it.each([
        ["another CRL as well", [OWN, "http://ca.example/ca.crl"], true],
        [
            "the URL of another key chain",
            ["https://issuer.example/issuers/t/key-chains/x/crl"],
            true,
        ],
        [
            "its own URL while EUDIPLO no longer publishes that CRL",
            [OWN],
            false,
        ],
    ])(
        "checks the CRL when the leaf names %s",
        async (_label, urls, publishes) => {
            const { service, checkCertificateRevocation } =
                serviceWith(publishes);
            await service.validateCertificate({
                tenantId: "t",
                crt: [await leafNaming(urls)],
                keyChain: { id: "k" },
            } as CertificateInfo);
            expect(checkCertificateRevocation).toHaveBeenCalledOnce();
        },
    );
});

describe("CertService.addCertificate", () => {
    it("stores the certificate chain and keeps the key chain description", async () => {
        const update = vi.fn().mockResolvedValue(undefined);
        const service = new CertService({ update } as never, {} as never);

        await expect(
            service.addCertificate("tenant", {
                crt: ["leaf", "intermediate"],
                keyId: "access",
            }),
        ).resolves.toBe("access");

        expect(update).toHaveBeenCalledWith("tenant", "access", {
            activeCertificate: "leaf\nintermediate",
        });
    });

    it("keeps an existing description over the default description", async () => {
        const update = vi.fn().mockResolvedValue(undefined);
        const getEntity = vi
            .fn()
            .mockResolvedValue({ description: "Shop access key" });
        const service = new CertService(
            { update, getEntity } as never,
            {} as never,
        );

        await service.addCertificate("tenant", {
            crt: ["leaf"],
            keyId: "access",
            defaultDescription: "Access certificate from registrar (ID: 1)",
        });

        expect(update).toHaveBeenCalledWith("tenant", "access", {
            activeCertificate: "leaf",
        });
    });

    it("refuses an unknown key chain without updating it", async () => {
        const update = vi.fn();
        const getEntity = vi
            .fn()
            .mockRejectedValue(new NotFoundException("Key chain x not found"));
        const service = new CertService(
            { update, getEntity } as never,
            {} as never,
        );

        await expect(
            service.addCertificate("tenant", {
                crt: ["leaf"],
                keyId: "x",
                defaultDescription: "Access certificate from registrar (ID: 1)",
            }),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(update).not.toHaveBeenCalled();
    });

    it.each([undefined, "", "  "])(
        "sets the default description on a key chain with description %j",
        async (description) => {
            const update = vi.fn().mockResolvedValue(undefined);
            const getEntity = vi.fn().mockResolvedValue({ description });
            const service = new CertService(
                { update, getEntity } as never,
                {} as never,
            );

            await service.addCertificate("tenant", {
                crt: ["leaf"],
                keyId: "access",
                defaultDescription: "Access certificate from registrar (ID: 1)",
            });

            expect(update).toHaveBeenCalledWith("tenant", "access", {
                activeCertificate: "leaf",
                description: "Access certificate from registrar (ID: 1)",
            });
        },
    );
});

describe("CertService.validityEnd", () => {
    const DAY_MS = 24 * 60 * 60 * 1000;

    async function certificate(notAfter: Date): Promise<string> {
        const x509 = await import("@peculiar/x509");
        x509.cryptoProvider.set(crypto);
        const keys = await crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" },
            true,
            ["sign", "verify"],
        );
        const cert = await x509.X509CertificateGenerator.createSelfSigned({
            serialNumber: "01",
            name: "CN=Test",
            notBefore: new Date(Date.now() - DAY_MS),
            notAfter,
            signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
            keys,
        });
        return cert.toString("pem");
    }

    const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

    it("ends with the key chain's root CA certificate when that ends before the leaf", async () => {
        const leafEnd = new Date(Date.now() + 365 * DAY_MS);
        const rootEnd = new Date(Date.now() + 100 * DAY_MS);
        const end = certService.validityEnd({
            crt: [await certificate(leafEnd)],
            keyChain: { rootCertificate: await certificate(rootEnd) },
        } as CertificateInfo);

        expect(seconds(end!)).toBe(seconds(rootEnd));
    });

    it("ends with the leaf when no certificate above it ends earlier", async () => {
        const leafEnd = new Date(Date.now() + 30 * DAY_MS);
        const end = certService.validityEnd({
            crt: [await certificate(leafEnd)],
            keyChain: {},
        } as CertificateInfo);

        expect(seconds(end!)).toBe(seconds(leafEnd));
    });

    it("is undefined without a certificate", () => {
        expect(
            certService.validityEnd({ crt: [] } as unknown as CertificateInfo),
        ).toBeUndefined();
    });
});
