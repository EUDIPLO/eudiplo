import * as x509 from "@peculiar/x509";
import { beforeAll, describe, expect, it } from "vitest";
import { crlCheckEnds, crlChecksBelow } from "./issuer-path-crl-checks.js";

const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };

async function certificate(name: string, ca: boolean) {
    const keys = (await crypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ])) as CryptoKeyPair;
    return x509.X509CertificateGenerator.createSelfSigned({
        name: `CN=${name}`,
        keys,
        signingAlgorithm: algorithm,
        extensions: ca
            ? [new x509.BasicConstraintsExtension(true, undefined, true)]
            : [],
    });
}

describe("CRL checks of an issuer path", () => {
    let leaf: x509.X509Certificate;
    let otherPin: x509.X509Certificate;
    let intermediate: x509.X509Certificate;
    let root: x509.X509Certificate;

    beforeAll(async () => {
        x509.cryptoProvider.set(crypto);
        [leaf, otherPin, intermediate, root] = await Promise.all([
            certificate("Signer", false),
            certificate("Other Signer", false),
            certificate("Intermediate CA", true),
            certificate("Root CA", true),
        ]);
    });

    describe("crlCheckEnds", () => {
        it("takes every listed CA when the signing certificate is not listed", () => {
            expect(
                crlCheckEnds(leaf, [intermediate, otherPin, root], "leaf"),
            ).toEqual([intermediate, root]);
        });

        it("takes only the CAs listed before the signing certificate", () => {
            expect(
                crlCheckEnds(leaf, [intermediate, leaf, root], "leaf"),
            ).toEqual([intermediate]);
            expect(crlCheckEnds(leaf, [leaf, root], "leaf")).toEqual([]);
        });

        it("takes a signing certificate that is a listed CA itself and the CAs after it", () => {
            expect(
                crlCheckEnds(intermediate, [intermediate, root], "leaf"),
            ).toEqual([intermediate, root]);
        });

        it("takes every listed certificate in pathEnd mode", () => {
            expect(crlCheckEnds(leaf, [leaf, root], "pathEnd")).toEqual([
                leaf,
                root,
            ]);
        });
    });

    describe("crlChecksBelow", () => {
        it("pairs each certificate below the topmost end with the next one", () => {
            expect(
                crlChecksBelow(
                    [leaf, intermediate, root],
                    [intermediate, root],
                ),
            ).toEqual([
                { cert: leaf, issuer: intermediate },
                { cert: intermediate, issuer: root },
            ]);
            expect(
                crlChecksBelow([leaf, intermediate, root], [intermediate]),
            ).toEqual([{ cert: leaf, issuer: intermediate }]);
        });

        it("checks nothing without an end in the path, or when the signing certificate is the end", () => {
            expect(crlChecksBelow([leaf, intermediate], [root])).toEqual([]);
            expect(crlChecksBelow([leaf], [leaf])).toEqual([]);
        });
    });
});
