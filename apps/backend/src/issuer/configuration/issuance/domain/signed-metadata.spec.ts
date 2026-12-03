import { webcrypto } from "node:crypto";
import * as x509 from "@peculiar/x509";
import { beforeAll, describe, expect, it } from "vitest";
import {
    SIGNED_METADATA_DEFAULT_LIFETIME_SECONDS,
    signedMetadataPayload,
    signedMetadataX5c,
} from "../../../issuance/oid4vci/domain/signed-metadata-jwt.js";
import {
    signedMetadataKeyChainRefusal,
    signedMetadataKeyChainUsageRefusal,
} from "./signed-metadata.js";

const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
const crypto = webcrypto as Crypto;

function keyPair(): Promise<CryptoKeyPair> {
    return crypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ]) as Promise<CryptoKeyPair>;
}

const validity = () => ({
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + 3_600_000),
});

describe("signedMetadataKeyChainRefusal", () => {
    let selfSigned: string;
    let issued: string;
    let caPem: string;

    beforeAll(async () => {
        const caKeys = await keyPair();
        const ca = await x509.X509CertificateGenerator.createSelfSigned(
            {
                serialNumber: "01",
                name: "CN=Access CA",
                ...validity(),
                signingAlgorithm: algorithm,
                keys: caKeys,
                extensions: [
                    new x509.BasicConstraintsExtension(true, undefined, true),
                ],
            },
            crypto,
        );
        caPem = ca.toString("pem");
        const leafKeys = await keyPair();
        issued = (
            await x509.X509CertificateGenerator.create(
                {
                    serialNumber: "02",
                    subject: "CN=Issuer",
                    issuer: ca.subject,
                    ...validity(),
                    signingAlgorithm: algorithm,
                    publicKey: leafKeys.publicKey,
                    signingKey: caKeys.privateKey,
                },
                crypto,
            )
        ).toString("pem");
        selfSigned = (
            await x509.X509CertificateGenerator.createSelfSigned(
                {
                    serialNumber: "03",
                    name: "CN=Issuer",
                    ...validity(),
                    signingAlgorithm: algorithm,
                    keys: await keyPair(),
                },
                crypto,
            )
        ).toString("pem");
    });

    it("accepts an access key chain whose certificate a CA issued", () => {
        expect(
            signedMetadataKeyChainRefusal("access", {
                usageType: "access",
                activeCertificate: `${issued}\n${caPem}`,
            }),
        ).toBeUndefined();
    });

    it("accepts an internal chain with its own root", () => {
        expect(
            signedMetadataKeyChainRefusal("access", {
                usageType: "access",
                activeCertificate: issued,
                rootCertificate: caPem,
            }),
        ).toBeUndefined();
    });

    it("refuses a missing key chain", () => {
        expect(signedMetadataKeyChainRefusal("gone", null)).toBe(
            'Key chain "gone" does not exist in this tenant.',
        );
    });

    it.each(["attestation", "trustList", "authorizationServer"])(
        "refuses usage type %s",
        (usageType) => {
            expect(
                signedMetadataKeyChainRefusal("k", {
                    usageType,
                    activeCertificate: issued,
                }),
            ).toContain('needs a key chain with usage type "access"');
        },
    );

    it("refuses a self-signed certificate (HAIP 1.0 Section 4.1)", () => {
        expect(
            signedMetadataKeyChainRefusal("k", {
                usageType: "access",
                activeCertificate: selfSigned,
            }),
        ).toContain("self-signed");
    });

    it("refuses a key chain without a readable certificate", () => {
        for (const activeCertificate of [undefined, "", "not a pem"]) {
            expect(
                signedMetadataKeyChainRefusal("k", {
                    usageType: "access",
                    activeCertificate,
                }),
            ).toContain("no readable certificate");
        }
    });

    it("keeps a trailing self-signed trust anchor out of x5c", () => {
        const der = (pem: string) =>
            pem.replace(/-----(BEGIN|END) CERTIFICATE-----|\s/g, "");
        expect(signedMetadataX5c([der(issued), der(caPem)])).toEqual([
            der(issued),
        ]);
        expect(signedMetadataX5c([der(issued)])).toEqual([der(issued)]);
        // The leaf always stays, even when it is self-signed.
        expect(signedMetadataX5c([der(selfSigned)])).toEqual([der(selfSigned)]);
    });

    it("checks only the usage type for the import plan", () => {
        expect(
            signedMetadataKeyChainUsageRefusal("k", "access"),
        ).toBeUndefined();
        expect(signedMetadataKeyChainUsageRefusal("k", undefined)).toContain(
            'usage type "access"',
        );
    });
});

describe("signedMetadataPayload", () => {
    const metadata = {
        credential_issuer: "https://issuer.example/issuers/t",
        credential_endpoint: "https://issuer.example/issuers/t/vci/credential",
        credential_configurations_supported: { pid: { format: "dc+sd-jwt" } },
    };
    const now = new Date("2026-12-01T10:00:00.500Z");
    const iat = Math.floor(now.getTime() / 1000);

    it("carries every metadata parameter as a top-level claim", () => {
        expect(signedMetadataPayload(metadata, now)).toEqual({
            ...metadata,
            iss: metadata.credential_issuer,
            sub: metadata.credential_issuer,
            iat,
            exp: iat + SIGNED_METADATA_DEFAULT_LIFETIME_SECONDS,
        });
    });

    it("sets exp from the configured lifetime", () => {
        expect(signedMetadataPayload(metadata, now, 600).exp).toBe(iat + 600);
    });
});
