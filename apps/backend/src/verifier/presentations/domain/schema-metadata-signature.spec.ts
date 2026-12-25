import { webcrypto } from "node:crypto";
import * as x509 from "@peculiar/x509";
import { base64url } from "jose";
import { describe, expect, it } from "vitest";
import { readSchemaMetadataSignature } from "./schema-metadata-signature.js";

/** A JWT header with a self-signed certificate; the rest is not read here. */
async function jwtWithCertificateOf(name: string): Promise<string> {
    const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
    const keys = await webcrypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ]);
    const certificate = await x509.X509CertificateGenerator.createSelfSigned(
        { serialNumber: "01", name, keys, signingAlgorithm: algorithm },
        webcrypto as Crypto,
    );
    const header = {
        alg: "ES256",
        x5c: [Buffer.from(certificate.rawData).toString("base64")],
    };
    return `${base64url.encode(JSON.stringify(header))}.e30.AA`;
}

describe("readSchemaMetadataSignature", () => {
    it.each([
        ["CN=Example Catalog, O=Example", "CN=Example Catalog, O=Example"],
        ["", ""],
    ])("reads the subject '%s'", async (name, subject) => {
        expect(
            readSchemaMetadataSignature(await jwtWithCertificateOf(name))
                .signerSubject,
        ).toBe(subject);
    });

    it("refuses a header that cannot be decoded", () => {
        expect(() => readSchemaMetadataSignature("AAAA.e30.AA")).toThrow(
            "Schema metadata JWT has no valid header",
        );
    });
});
