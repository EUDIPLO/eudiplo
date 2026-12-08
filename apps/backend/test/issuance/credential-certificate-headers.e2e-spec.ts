import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { clientAuthenticationAnonymous } from "@openid4vc/oauth2";
import { Openid4vciClient } from "@openid4vc/openid4vci";
import { cborEncode } from "@owf/cose";
import { Jwk, type JwsSignerJwk } from "@owf/jose";
import { IssuerSigned } from "@owf/mdoc";
import {
    compactVerify,
    decodeProtectedHeader,
    exportJWK,
    generateKeyPair,
    importX509,
} from "jose";
import request from "supertest";
import { App } from "supertest/types";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { KeyChainType } from "../../src/crypto/key/dto/key-chain-create.dto.js";
import { KeyUsageType } from "../../src/crypto/key/types/key-usage-type.js";
import {
    callbacks,
    getSignJwsCallback,
    IssuanceTestContext,
    setupIssuanceTestApp,
} from "../utils.js";
import {
    createCredentialConfigCopy,
    createKeyChain,
    deleteKeyChain,
    expectCoseSign1SignedWithX5chain,
    pemChainToX5c,
} from "../utils-ec.js";

setGlobalDispatcher(
    new Agent({
        connect: {
            rejectUnauthorized: false,
        },
    }),
);

/** RFC 9360 COSE header parameters. */
const COSE_X5CHAIN = 33;
const COSE_X5T = 34;
const COSE_X5U = 35;
/** SHA-256 in the COSE Algorithms registry. */
const COSE_SHA256 = -16;

const sha256 = (der: Buffer) => createHash("sha256").update(der).digest();

/**
 * Credentials of a key chain with `credentialHeaders` carry x5u and the
 * certificate thumbprint (issue #1765, item 1), and EUDIPLO serves the chain
 * the x5u points at, also after a rotation.
 */
describe("Issuance - certificate headers (x5u, x5t)", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let clientId: string;
    let ctx: IssuanceTestContext;
    let keyChainId: string;
    const sdJwtConfigId = `pid-x5u-${Date.now()}`;
    const mdocConfigId = `pid-mdoc-x5u-${Date.now()}`;
    const cleanups: (() => Promise<void>)[] = [];

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp();
        app = ctx.app;
        authToken = ctx.authToken;
        clientId = ctx.clientId;
        // An internal chain: the root CA certificate is the trust anchor,
        // which neither x5c nor the served chain carries.
        keyChainId = await createKeyChain(app, authToken, {
            usageType: KeyUsageType.Attestation,
            type: KeyChainType.InternalChain,
            credentialHeaders: { x5u: true, thumbprint: true },
        });
        cleanups.push(
            await createCredentialConfigCopy(app, authToken, "pid-no-key", {
                id: sdJwtConfigId,
                keyChainId,
            }),
            await createCredentialConfigCopy(
                app,
                authToken,
                "pid-mdoc-no-key",
                { id: mdocConfigId, keyChainId },
            ),
        );
    });

    afterAll(async () => {
        for (const cleanup of cleanups) await cleanup();
        if (keyChainId) await deleteKeyChain(app, authToken, keyChainId);
        await app?.close();
    });

    async function issue(credentialConfigurationId: string): Promise<string> {
        const offerResponse = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: [credentialConfigurationId],
                flow: "pre_authorized_code",
            })
            .expect(201);
        const holder = await generateKeyPair("ES256", { extractable: true });
        const client = new Openid4vciClient({
            callbacks: {
                ...callbacks,
                clientAuthentication: clientAuthenticationAnonymous(),
                signJws: getSignJwsCallback([
                    (await exportJWK(holder.privateKey)) as Jwk,
                ]),
            },
        });
        const credentialOffer = await client.resolveCredentialOffer(
            offerResponse.body.uri,
        );
        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );
        const { accessTokenResponse } =
            await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                credentialOffer,
                issuerMetadata,
            });
        const { c_nonce } = await client.requestNonce({ issuerMetadata });
        const { jwt: proofJwt } = await client.createCredentialRequestJwtProof({
            issuerMetadata,
            signer: {
                method: "jwk",
                alg: "ES256",
                publicJwk: await exportJWK(holder.publicKey),
            } as JwsSignerJwk,
            clientId,
            issuedAt: new Date(),
            credentialConfigurationId,
            nonce: c_nonce,
        });
        const response = await client.retrieveCredentials({
            accessToken: accessTokenResponse.access_token,
            credentialConfigurationId,
            issuerMetadata,
            proofs: { jwt: [proofJwt] },
        });
        return (response.credentialResponse.credentials?.[0] as any).credential;
    }

    /** GET of an x5u URL, which names this backend's PUBLIC_URL. */
    function fetchChain(url: string) {
        return request(app.getHttpServer())
            .get(new URL(url).pathname)
            .trustLocalhost();
    }

    function chainUrl(thumbprint: string): string {
        return `/issuers/root/key-chains/${keyChainId}/certificates/${thumbprint}`;
    }

    /** The x5u of an SD-JWT VC issued before the tests change the key chain. */
    let firstX5u: string;
    let firstThumbprint: string;
    let firstSdJwt: string;

    beforeAll(async () => {
        firstSdJwt = await issue(sdJwtConfigId);
        const header = decodeProtectedHeader(firstSdJwt.split("~")[0]);
        firstX5u = header.x5u!;
        firstThumbprint = header["x5t#S256"] as string;
    });

    test("SD-JWT VC carries x5c, x5u and x5t#S256, and verifies against the served chain", async () => {
        const jwt = firstSdJwt.split("~")[0];
        const header = decodeProtectedHeader(jwt);

        expect(header.x5c?.length).toBeGreaterThan(0);
        const thumbprint = sha256(
            Buffer.from(header.x5c![0], "base64"),
        ).toString("base64url");
        expect(header["x5t#S256"]).toBe(thumbprint);
        expect(header.x5u).toMatch(/^https?:\/\//);
        expect(new URL(header.x5u!).pathname).toBe(chainUrl(thumbprint));

        const served = await fetchChain(header.x5u!).expect(200);
        expect(served.headers["content-type"]).toContain(
            "application/pem-certificate-chain",
        );
        // The served chain is the chain of x5c, leaf first, without the
        // trust anchor.
        expect(pemChainToX5c(served.text)).toEqual(header.x5c);
        const leafPem = served.text.match(
            /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/,
        )![0];
        await expect(
            compactVerify(jwt, await importX509(leafPem, header.alg!)),
        ).resolves.toBeDefined();
    });

    test("mDOC carries x5t and x5u of the COSE chain in the protected header, and verifies", async () => {
        const credential = await issue(mdocConfigId);
        const issuerAuth =
            IssuerSigned.fromEncodedForOid4Vci(credential).issuerAuth;
        const protectedHeaders = issuerAuth.protectedHeaders.headers;
        const [hashAlg, hash] = protectedHeaders?.get(COSE_X5T) as [
            number,
            Uint8Array,
        ];
        expect(hashAlg).toBe(COSE_SHA256);
        const x5u = protectedHeaders?.get(COSE_X5U) as string;
        expect(new URL(x5u).pathname).toBe(
            `${chainUrl(Buffer.from(hash).toString("base64url"))}/cose`,
        );
        expect(issuerAuth.unprotectedHeaders.headers?.has(COSE_X5CHAIN)).toBe(
            true,
        );
        expectCoseSign1SignedWithX5chain(issuerAuth, "ES256");

        const served = await fetchChain(x5u)
            .buffer(true)
            .parse((res, done) => {
                const chunks: Buffer[] = [];
                res.on("data", (chunk: Buffer) => chunks.push(chunk));
                res.on("end", () => done(null, Buffer.concat(chunks)));
            })
            .expect(200);
        expect(served.headers["content-type"]).toContain(
            "application/cose-x509",
        );
        // RFC 9360, section 4.3: a CBOR sequence of byte strings, leaf
        // first, of the chain the PEM form serves.
        const pem = await fetchChain(x5u.replace(/\/cose$/, "")).expect(200);
        const ders = pemChainToX5c(pem.text).map((b64) =>
            Buffer.from(b64, "base64"),
        );
        expect(
            Buffer.from(served.body).equals(
                Buffer.concat(ders.map((der) => cborEncode(der))),
            ),
        ).toBe(true);
        const leaf = ders[0];
        expect(Buffer.from(hash).equals(sha256(leaf))).toBe(true);
        expect(Buffer.from(issuerAuth.certificate).equals(leaf)).toBe(true);
    });

    test("protectedX5chain moves the mDOC x5chain into the protected header", async () => {
        await request(app.getHttpServer())
            .put(`/key-chain/${keyChainId}`)
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                credentialHeaders: {
                    x5u: true,
                    thumbprint: true,
                    protectedX5chain: true,
                },
            })
            .expect(204);
        try {
            const shown = await request(app.getHttpServer())
                .get(`/key-chain/${keyChainId}`)
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(shown.body.credentialHeaders).toEqual({
                x5u: true,
                thumbprint: true,
                protectedX5chain: true,
            });
            const issuerAuth = IssuerSigned.fromEncodedForOid4Vci(
                await issue(mdocConfigId),
            ).issuerAuth;
            expect(issuerAuth.protectedHeaders.headers?.has(COSE_X5CHAIN)).toBe(
                true,
            );
            expect(issuerAuth.protectedHeaders.headers?.has(COSE_X5U)).toBe(
                true,
            );
            expect(
                issuerAuth.unprotectedHeaders.headers?.has(COSE_X5CHAIN),
            ).toBe(false);
            expectCoseSign1SignedWithX5chain(issuerAuth, "ES256");

            // SD-JWT VCs of the same key chain are unchanged: x5c is always
            // in their protected header.
            const header = decodeProtectedHeader(
                (await issue(sdJwtConfigId)).split("~")[0],
            );
            expect(header.x5c?.length).toBeGreaterThan(0);
        } finally {
            await request(app.getHttpServer())
                .put(`/key-chain/${keyChainId}`)
                .set("Authorization", `Bearer ${authToken}`)
                .send({ credentialHeaders: { x5u: true, thumbprint: true } })
                .expect(204);
        }
    });

    test("the chain of a rotated key stays resolvable", async () => {
        await request(app.getHttpServer())
            .post(`/key-chain/${keyChainId}/rotate`)
            .set("Authorization", `Bearer ${authToken}`)
            .expect(204);
        await fetchChain(firstX5u).expect(200);
        await fetchChain(`${firstX5u}/cose`).expect(200);

        const credential = await issue(sdJwtConfigId);
        const header = decodeProtectedHeader(credential.split("~")[0]);
        expect(header["x5t#S256"]).not.toBe(firstThumbprint);
        await fetchChain(header.x5u!).expect(200);
    });

    test("serves nothing for unknown thumbprints and key chains that sign no credentials", async () => {
        await request(app.getHttpServer())
            .get(chainUrl("A".repeat(43)))
            .expect(404);
        await request(app.getHttpServer())
            .get(chainUrl("not-a-thumbprint"))
            .expect(404);
        // An unknown key chain answers as an unknown thumbprint does.
        const unknownChain = await request(app.getHttpServer())
            .get(
                `/issuers/root/key-chains/${randomUUID()}/certificates/${"A".repeat(43)}`,
            )
            .expect(404);
        const unknownThumbprint = await request(app.getHttpServer())
            .get(chainUrl("A".repeat(43)))
            .expect(404);
        expect(unknownChain.body.message).toBe(unknownThumbprint.body.message);
        const accessKeyChainId = await createKeyChain(app, authToken, {
            usageType: KeyUsageType.Access,
        });
        try {
            const keyChain = await request(app.getHttpServer())
                .get(`/key-chain/${accessKeyChainId}`)
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            const leaf = new X509Certificate(
                keyChain.body.activeCertificate.pem,
            );
            await request(app.getHttpServer())
                .get(
                    `/issuers/root/key-chains/${accessKeyChainId}/certificates/${sha256(leaf.raw).toString("base64url")}`,
                )
                .expect(404);
        } finally {
            await deleteKeyChain(app, authToken, accessKeyChainId);
        }
    });

    test("an update turns the headers off, and the response shows them", async () => {
        const before = await request(app.getHttpServer())
            .get(`/key-chain/${keyChainId}`)
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(before.body.credentialHeaders).toEqual({
            x5u: true,
            thumbprint: true,
        });
        await request(app.getHttpServer())
            .put(`/key-chain/${keyChainId}`)
            .set("Authorization", `Bearer ${authToken}`)
            .send({ credentialHeaders: {} })
            .expect(204);
        const credential = await issue(sdJwtConfigId);
        const header = decodeProtectedHeader(credential.split("~")[0]);
        expect(header.x5c?.length).toBeGreaterThan(0);
        expect(header).not.toHaveProperty("x5u");
        expect(header).not.toHaveProperty("x5t#S256");
        // What was issued with x5u still resolves.
        await fetchChain(firstX5u).expect(200);
        // Turn them on again for the tests that run after this one.
        await request(app.getHttpServer())
            .put(`/key-chain/${keyChainId}`)
            .set("Authorization", `Bearer ${authToken}`)
            .send({ credentialHeaders: { x5u: true, thumbprint: true } })
            .expect(204);
    });

    test("refuses the headers on a key chain that signs no credentials, on create and update", async () => {
        await request(app.getHttpServer())
            .post("/key-chain")
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                type: KeyChainType.Standalone,
                usageType: KeyUsageType.Access,
                credentialHeaders: { thumbprint: true },
            })
            .expect(400);
        const accessKeyChainId = await createKeyChain(app, authToken, {
            usageType: KeyUsageType.Access,
        });
        try {
            await request(app.getHttpServer())
                .put(`/key-chain/${accessKeyChainId}`)
                .set("Authorization", `Bearer ${authToken}`)
                .send({ credentialHeaders: { thumbprint: true } })
                .expect(400);
            // Turning them off is always allowed and stores nothing.
            await request(app.getHttpServer())
                .put(`/key-chain/${accessKeyChainId}`)
                .set("Authorization", `Bearer ${authToken}`)
                .send({ credentialHeaders: {} })
                .expect(204);
            const keyChain = await request(app.getHttpServer())
                .get(`/key-chain/${accessKeyChainId}`)
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(keyChain.body).not.toHaveProperty("credentialHeaders");
        } finally {
            await deleteKeyChain(app, authToken, accessKeyChainId);
        }
    });

    test("refuses x5u without the thumbprint that binds it", async () => {
        await request(app.getHttpServer())
            .put(`/key-chain/${keyChainId}`)
            .set("Authorization", `Bearer ${authToken}`)
            .send({ credentialHeaders: { x5u: true } })
            .expect(400);
    });

    test("an import keeps the headers", async () => {
        const { privateKey } = await generateKeyPair("ES256", {
            extractable: true,
        });
        const imported = await request(app.getHttpServer())
            .post("/key-chain/import")
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                key: await exportJWK(privateKey),
                usageType: KeyUsageType.Attestation,
                credentialHeaders: { thumbprint: true },
            })
            .expect(201);
        const importedId: string = imported.body.id;
        try {
            const keyChain = await request(app.getHttpServer())
                .get(`/key-chain/${importedId}`)
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200);
            expect(keyChain.body.credentialHeaders).toEqual({
                thumbprint: true,
            });
        } finally {
            await deleteKeyChain(app, authToken, importedId);
        }
    });
});
