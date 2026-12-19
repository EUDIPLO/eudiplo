import * as x509 from "@peculiar/x509";
import { beforeAll, describe, expect, it } from "vitest";
import {
    eudiploPublishesCrl,
    keyChainCrlUrl,
} from "./crl-distribution-point.js";

describe("keyChainCrlUrl", () => {
    it("joins PUBLIC_URL without its trailing slash and encodes the IDs", () => {
        expect(keyChainCrlUrl("https://x.example/eudiplo/", "a b", "k/1")).toBe(
            "https://x.example/eudiplo/issuers/a%20b/key-chains/k%2F1/crl",
        );
    });
});

describe("eudiploPublishesCrl", () => {
    let keys: CryptoKeyPair;

    beforeAll(async () => {
        x509.cryptoProvider.set(crypto);
        keys = await crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" },
            true,
            ["sign", "verify"],
        );
    });

    async function ca(issuerAltNames?: x509.JsonGeneralNames): Promise<string> {
        const cert = await x509.X509CertificateGenerator.createSelfSigned({
            serialNumber: "01",
            name: "C=DE, CN=CA",
            notBefore: new Date(Date.now() - 60_000),
            notAfter: new Date(Date.now() + 86_400_000),
            signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
            keys,
            extensions: issuerAltNames
                ? [new x509.IssuerAlternativeNameExtension(issuerAltNames)]
                : [],
        });
        return cert.toString("pem");
    }

    it("is true when the CA names PUBLIC_URL as issuing authority, trailing slash aside", async () => {
        const pem = await ca([{ type: "url", value: "https://x.example/" }]);
        expect(eudiploPublishesCrl(pem, "https://x.example")).toBe(true);
    });

    it.each([
        ["another URL", [{ type: "url", value: "https://ca.example" }]],
        ["only an e-mail address", [{ type: "email", value: "ca@x.example" }]],
    ] as const)("is false for a CA that names %s", async (_label, names) => {
        const pem = await ca([...names]);
        expect(eudiploPublishesCrl(pem, "https://x.example")).toBe(false);
    });

    it("is false for a CA without IssuerAlternativeName or that does not parse", async () => {
        expect(eudiploPublishesCrl(await ca(), "https://x.example")).toBe(
            false,
        );
        expect(
            eudiploPublishesCrl("not a certificate", "https://x.example"),
        ).toBe(false);
    });
});
