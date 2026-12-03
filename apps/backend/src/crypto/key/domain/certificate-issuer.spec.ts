import { webcrypto } from "node:crypto";
import * as x509 from "@peculiar/x509";
import { beforeAll, describe, expect, it } from "vitest";
import {
    isSelfSignedDer,
    keyChainCertificateIssuer,
} from "./certificate-issuer.js";

const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
const crypto = webcrypto as Crypto;
const keys = () =>
    crypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ]) as Promise<CryptoKeyPair>;
const validity = {
    notBefore: new Date(Date.now() - 60_000),
    notAfter: new Date(Date.now() + 3_600_000),
};

describe("certificate issuer", () => {
    let selfSigned: x509.X509Certificate;
    let issued: x509.X509Certificate;

    beforeAll(async () => {
        const caKeys = await keys();
        selfSigned = await x509.X509CertificateGenerator.createSelfSigned(
            {
                serialNumber: "01",
                name: "CN=CA",
                ...validity,
                signingAlgorithm: algorithm,
                keys: caKeys,
            },
            crypto,
        );
        issued = await x509.X509CertificateGenerator.create(
            {
                serialNumber: "02",
                subject: "CN=Leaf",
                issuer: selfSigned.subject,
                ...validity,
                signingAlgorithm: algorithm,
                publicKey: (await keys()).publicKey,
                signingKey: caKeys.privateKey,
            },
            crypto,
        );
    });

    it("classifies the active certificate of a key chain", () => {
        expect(
            keyChainCertificateIssuer({ activeCertificate: issued.toString() }),
        ).toBe("ca");
        expect(
            keyChainCertificateIssuer({
                activeCertificate: selfSigned.toString(),
            }),
        ).toBe("self");
        expect(
            keyChainCertificateIssuer({
                activeCertificate: issued.toString(),
                rootCertificate: selfSigned.toString(),
            }),
        ).toBe("ca");
        expect(keyChainCertificateIssuer({ activeCertificate: "x" })).toBe(
            "unreadable",
        );
        expect(keyChainCertificateIssuer({})).toBe("unreadable");
    });

    it("tells a self-signed x5c entry apart and treats garbage as not self-signed", () => {
        expect(isSelfSignedDer(selfSigned.toString("base64"))).toBe(true);
        expect(isSelfSignedDer(issued.toString("base64"))).toBe(false);
        expect(isSelfSignedDer("garbage")).toBe(false);
    });
});
