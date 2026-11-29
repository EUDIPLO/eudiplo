import * as x509 from "@peculiar/x509";
import { beforeAll, describe, expect, it } from "vitest";
import { signerSubjectWarnings } from "./trust-list-signer-subject.js";

describe("signerSubjectWarnings", () => {
    let keys: CryptoKeyPair;
    const pem = async (name: string) =>
        (
            await x509.X509CertificateGenerator.createSelfSigned({
                name,
                keys,
                signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
            })
        ).toString("pem");

    beforeAll(async () => {
        x509.cryptoProvider.set(globalThis.crypto);
        keys = (await globalThis.crypto.subtle.generateKey(
            { name: "ECDSA", namedCurve: "P-256" },
            true,
            ["sign", "verify"],
        )) as CryptoKeyPair;
    });

    it("names a country and organization that differ from the scheme", async () => {
        expect(
            signerSubjectWarnings(
                await pem("CN=Signer, O=Other, C=DE"),
                "EU",
                "Operator",
            ),
        ).toEqual([
            "The subject of the signing certificate names country DE, not the scheme territory EU (ETSI TS 119 602 clause 6.8.0).",
            'The subject of the signing certificate names organization "Other", not the scheme operator "Operator" (ETSI TS 119 602 clause 6.8.0).',
        ]);
        expect(
            signerSubjectWarnings(await pem("CN=Signer"), "EU", "Operator"),
        ).toEqual([
            expect.stringContaining("names country none"),
            expect.stringContaining("names organization none"),
        ]);
    });

    it("says nothing when the subject names the territory and the operator", async () => {
        expect(
            signerSubjectWarnings(
                await pem("CN=Signer, O=Operator, C=EU"),
                "EU",
                "Operator",
            ),
        ).toEqual([]);
    });

    it("says why it could not compare a missing or unreadable certificate", () => {
        expect(signerSubjectWarnings(undefined, "EU", "Operator")).toEqual([
            expect.stringContaining("has no certificate"),
        ]);
        expect(
            signerSubjectWarnings(
                "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----",
                "EU",
                "Operator",
            ),
        ).toEqual([expect.stringContaining("could not be read")]);
    });
});
