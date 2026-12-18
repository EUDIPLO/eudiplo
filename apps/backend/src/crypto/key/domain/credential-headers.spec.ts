import { createHash } from "node:crypto";
import * as x509 from "@peculiar/x509";
import { describe, expect, it } from "vitest";
import {
    certificateChainUrl,
    certificateDers,
    certificateThumbprint,
    joseCredentialHeaders,
    normalizedCredentialHeaders,
    presentedChain,
    presentedX5chain,
    servedCertificateChain,
} from "./credential-headers.js";
import type { RetiredSigningKey } from "./retired-keys.js";

/** A PEM block around arbitrary bytes; the functions only hash its body. */
const pem = (bytes: number[]) =>
    `-----BEGIN CERTIFICATE-----\n${Buffer.from(bytes).toString("base64")}\n-----END CERTIFICATE-----`;
const leaf = pem([1, 2, 3]);
const intermediate = pem([4, 5, 6]);
const root = pem([7, 8, 9]);
const oldLeaf = pem([10, 11, 12]);
const thumbprintOf = (bytes: number[]) =>
    createHash("sha256").update(Buffer.from(bytes)).digest("base64url");

const retired = (certificate: string): RetiredSigningKey => ({
    publicJwk: { kty: "EC" },
    certificate,
    retiredAt: "2026-01-01T00:00:00Z",
    expiresAt: "2027-01-01T00:00:00Z",
});

describe("credential headers", () => {
    it("keeps only the flags that are set", () => {
        expect(normalizedCredentialHeaders(undefined)).toBeUndefined();
        expect(normalizedCredentialHeaders(null)).toBeUndefined();
        expect(
            normalizedCredentialHeaders({ x5u: false, thumbprint: false }),
        ).toBeUndefined();
        expect(
            normalizedCredentialHeaders({ x5u: false, thumbprint: true }),
        ).toEqual({ thumbprint: true });
        // x5u counts only with the thumbprint that binds it.
        expect(
            normalizedCredentialHeaders({ x5u: true, thumbprint: false }),
        ).toBeUndefined();
        expect(normalizedCredentialHeaders({ protectedX5chain: true })).toEqual(
            { protectedX5chain: true },
        );
        expect(
            normalizedCredentialHeaders({ protectedX5chain: false }),
        ).toBeUndefined();
        // protectedX5chain stays when x5u is dropped for lack of a thumbprint.
        expect(
            normalizedCredentialHeaders({ x5u: true, protectedX5chain: true }),
        ).toEqual({ protectedX5chain: true });
    });

    it("hashes the DER of the certificate into a base64url thumbprint", () => {
        expect(
            certificateThumbprint(Buffer.from([1, 2, 3]).toString("base64")),
        ).toBe(thumbprintOf([1, 2, 3]));
        expect(thumbprintOf([1, 2, 3])).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it("leaves the trailing root CA certificate out of the chain", () => {
        expect(presentedChain([leaf, root], root)).toEqual([leaf]);
        expect(presentedChain([leaf, intermediate], root)).toEqual([
            leaf,
            intermediate,
        ]);
        // A chain of nothing but the root stays as it is.
        expect(presentedChain([root], root)).toEqual([root]);
        expect(presentedChain([leaf, root], undefined)).toEqual([leaf, root]);
    });

    it("adds x5u and x5t#S256 of the leaf as the settings say", () => {
        const x5c = [Buffer.from([1, 2, 3]).toString("base64")];
        const url = (thumbprint: string) => `https://issuer/x/${thumbprint}`;
        expect(joseCredentialHeaders(undefined, x5c, url)).toEqual({});
        expect(
            joseCredentialHeaders({ x5u: true, thumbprint: true }, x5c, url),
        ).toEqual({
            x5u: `https://issuer/x/${thumbprintOf([1, 2, 3])}`,
            "x5t#S256": thumbprintOf([1, 2, 3]),
        });
        expect(joseCredentialHeaders({ thumbprint: true }, x5c, url)).toEqual({
            "x5t#S256": thumbprintOf([1, 2, 3]),
        });
        // x5u is bound to the signature only through the thumbprint.
        expect(joseCredentialHeaders({ x5u: true }, x5c, url)).toEqual({});
        expect(joseCredentialHeaders({ x5u: true }, [], url)).toEqual({});
    });

    it("gives the DER bytes of each certificate, in order", () => {
        expect(certificateDers([leaf, intermediate])).toEqual([
            new Uint8Array([1, 2, 3]),
            new Uint8Array([4, 5, 6]),
        ]);
    });

    it("compares the root by its certificate block, ignoring text around it", () => {
        expect(
            presentedChain(
                [leaf, root],
                `Bag Attributes\nsubject=CN=x\n${root}`,
            ),
        ).toEqual([leaf]);
    });

    it("builds the chain URL under the tenant's issuer path", () => {
        expect(certificateChainUrl("https://h/", "t 1", "kc/1", "abc")).toBe(
            "https://h/issuers/t%201/key-chains/kc%2F1/certificates/abc",
        );
    });

    describe("served chain", () => {
        const source = {
            activeCertificate: `${leaf}\n${root}`,
            rootCertificate: root,
            retiredKeys: [retired(`${oldLeaf}\n${root}`)],
        };

        it("serves the active chain without the trust anchor", () => {
            expect(
                servedCertificateChain(source, thumbprintOf([1, 2, 3])),
            ).toEqual([leaf]);
        });

        it("serves the chain of a retired key it still holds", () => {
            expect(
                servedCertificateChain(source, thumbprintOf([10, 11, 12])),
            ).toEqual([oldLeaf]);
        });

        it("serves nothing for another or a malformed thumbprint", () => {
            expect(
                servedCertificateChain(source, thumbprintOf([4, 5, 6])),
            ).toBeUndefined();
            expect(servedCertificateChain(source, "../../etc")).toBeUndefined();
            // The root CA certificate is never a leaf that signed.
            expect(
                servedCertificateChain(
                    { ...source, retiredKeys: [] },
                    thumbprintOf([7, 8, 9]),
                ),
            ).toBeUndefined();
        });
    });
});

describe("presentedX5chain", () => {
    async function certificates() {
        x509.cryptoProvider.set(crypto);
        const algorithm = { name: "ECDSA", namedCurve: "P-256" };
        const keys = () =>
            crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
        const [rootKeys, intermediateKeys, leafKeys] = await Promise.all([
            keys(),
            keys(),
            keys(),
        ]);
        const validity = {
            notBefore: new Date(Date.now() - 60_000),
            notAfter: new Date(Date.now() + 86_400_000),
            signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
        };
        const root = await x509.X509CertificateGenerator.createSelfSigned({
            serialNumber: "01",
            name: "CN=Root",
            keys: rootKeys,
            ...validity,
        });
        const intermediate = await x509.X509CertificateGenerator.create({
            serialNumber: "02",
            subject: "CN=Intermediate",
            issuer: root.subjectName,
            publicKey: intermediateKeys.publicKey,
            signingKey: rootKeys.privateKey,
            ...validity,
        });
        const leaf = await x509.X509CertificateGenerator.create({
            serialNumber: "03",
            subject: "CN=Leaf",
            issuer: intermediate.subjectName,
            publicKey: leafKeys.publicKey,
            signingKey: intermediateKeys.privateKey,
            ...validity,
        });
        return {
            root: root.toString("pem"),
            intermediate: intermediate.toString("pem"),
            leaf: leaf.toString("pem"),
        };
    }

    it("leaves out the key chain's CA certificate when it is self-issued", async () => {
        const { root, leaf } = await certificates();
        expect(presentedX5chain([leaf, root], root)).toEqual([leaf]);
    });

    it("keeps the key chain's CA certificate when it is an intermediate CA", async () => {
        const { intermediate, leaf } = await certificates();
        expect(presentedX5chain([leaf, intermediate], intermediate)).toEqual([
            leaf,
            intermediate,
        ]);
    });

    it("keeps a chain whose last certificate is not the key chain's CA", async () => {
        const { root, intermediate, leaf } = await certificates();
        expect(presentedX5chain([leaf, intermediate], root)).toEqual([
            leaf,
            intermediate,
        ]);
    });
});
