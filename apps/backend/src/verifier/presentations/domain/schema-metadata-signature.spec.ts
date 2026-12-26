import { webcrypto } from "node:crypto";
import * as x509 from "@peculiar/x509";
import { base64url } from "jose";
import { describe, expect, it } from "vitest";
import {
    readSchemaMetadataSignature,
    SchemaMetadataSignatureError,
} from "./schema-metadata-signature.js";

/** A JWT header with a self-signed certificate; the rest is not read here. */
async function jwtWithCertificateOf(
    name: string,
    change = (der: Buffer, _publicKey: Buffer) => der,
): Promise<string> {
    const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
    const keys = await webcrypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ]);
    const certificate = await x509.X509CertificateGenerator.createSelfSigned(
        { serialNumber: "01", name, keys, signingAlgorithm: algorithm },
        webcrypto as Crypto,
    );
    const der = change(
        Buffer.from(certificate.rawData),
        Buffer.from(await webcrypto.subtle.exportKey("raw", keys.publicKey)),
    );
    const header = {
        alg: "ES256",
        x5c: [der.toString("base64")],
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

    it("refuses a certificate whose key cannot be decoded", async () => {
        const jwt = await jwtWithCertificateOf("CN=Test", (der, publicKey) => {
            // Coordinates that are no point of the curve.
            const start = der.indexOf(publicKey);
            der.fill(0xff, start + 1, start + publicKey.length);
            return der;
        });
        expect(() => readSchemaMetadataSignature(jwt)).toThrow(
            SchemaMetadataSignatureError,
        );
    });
});
