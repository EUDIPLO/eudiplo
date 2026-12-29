import { X509Certificate } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { decodeProtectedHeader, importX509, jwtVerify } from "jose";
import request from "supertest";
import { App } from "supertest/types";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { KeyChainService } from "../../src/crypto/key/key-chain.service.js";
import { IssuanceTestContext, setupIssuanceTestApp } from "../utils.js";

setGlobalDispatcher(
    new Agent({
        connect: {
            rejectUnauthorized: false,
        },
    }),
);

describe("Issuance - Metadata", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let ctx: IssuanceTestContext;

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp();
        app = ctx.app;
        authToken = ctx.authToken;
    });

    afterAll(async () => {
        await app?.close();
    });

    test("get issuer metadata", async () => {
        const tenantId = "root";

        const res = await request(app.getHttpServer())
            .get(`/.well-known/openid-credential-issuer/issuers/${tenantId}`)
            .trustLocalhost()
            .set("Accept", "application/json")
            .expect(200);
        expect(res.body).toBeDefined();
        expect(res.body.credential_issuer).toBeDefined();
        expect(res.body.credential_issuer).toBe(
            `http://localhost:3000/issuers/${tenantId}`,
        );
    });

    describe("signed issuer metadata", () => {
        const metadataPath =
            "/.well-known/openid-credential-issuer/issuers/root";
        const getMetadata = (accept?: string) => {
            const call = request(app.getHttpServer())
                .get(metadataPath)
                .trustLocalhost();
            return accept ? call.set("Accept", accept) : call;
        };
        const storeSignedMetadata = (signedMetadata: unknown) =>
            request(app.getHttpServer())
                .post("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ signedMetadata });
        const createKeyChain = async (body: object) =>
            (
                await request(app.getHttpServer())
                    .post("/key-chain")
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send(body)
                    .expect(201)
            ).body.id as string;
        const derOf = (pem: string) =>
            pem
                .match(
                    /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/,
                )![1]
                .replaceAll(/\s/g, "");
        const pemOf = (der: string) =>
            `-----BEGIN CERTIFICATE-----\n${der}\n-----END CERTIFICATE-----`;

        let signer: string;

        beforeAll(async () => {
            signer = await createKeyChain({
                usageType: "access",
                type: "internalChain",
                description: "signed metadata",
            });
        });

        /** The leaf of the tenant's default access key chain, base64 DER. */
        const defaultAccessLeaf = async () => {
            const { keyChainId } = (
                await request(app.getHttpServer())
                    .get("/key-chain/access/default")
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(200)
            ).body;
            const keyChain = await app
                .get(KeyChainService)
                .getEntity("root", keyChainId);
            return derOf(keyChain.activeCertificate);
        };

        test("signs with the default access key chain while signedMetadata is unset", async () => {
            const res = await getMetadata("application/jwt").expect(200);

            expect(res.headers["content-type"]).toMatch(/^application\/jwt/);
            expect(res.headers.vary).toMatch(/Accept/i);
            const header = decodeProtectedHeader(res.text);
            expect(header.typ).toBe("openidvci-issuer-metadata+jwt");
            const x5c = header.x5c as string[];
            expect(x5c[0]).toBe(await defaultAccessLeaf());
            const { payload } = await jwtVerify(
                res.text,
                await importX509(pemOf(x5c[0]), "ES256"),
                { subject: "http://localhost:3000/issuers/root" },
            );
            expect(payload.exp! - payload.iat!).toBe(86400);
        });

        test("refuses a key chain without usage type access or with a self-signed certificate", async () => {
            const attestation = await createKeyChain({
                usageType: "attestation",
                type: "internalChain",
            });
            const selfSigned = await createKeyChain({
                usageType: "access",
                type: "standalone",
            });

            const wrongUsage = await storeSignedMetadata({
                keyChainId: attestation,
            }).expect(400);
            expect(wrongUsage.body.message).toContain(
                'needs a key chain with usage type "access"',
            );
            const notCaIssued = await storeSignedMetadata({
                keyChainId: selfSigned,
            }).expect(400);
            expect(notCaIssued.body.message).toContain("self-signed");
            const missing = await storeSignedMetadata({
                keyChainId: "missing",
            }).expect(400);
            expect(missing.body.message).toContain(
                "does not exist in this tenant",
            );
            await storeSignedMetadata({
                keyChainId: signer,
                lifetimeSeconds: 10,
            }).expect(400);
        });

        describe("with signedMetadata set", () => {
            beforeAll(async () => {
                await storeSignedMetadata({
                    keyChainId: signer,
                    lifetimeSeconds: 3600,
                }).expect(201);
            });

            test("signs the metadata with the chosen key chain, verifiable against its chain", async () => {
                const unsigned = (
                    await getMetadata("application/json").expect(200)
                ).body;

                const res = await getMetadata("application/jwt").expect(200);

                expect(res.headers["content-type"]).toMatch(
                    /^application\/jwt/,
                );
                expect(res.headers.vary).toMatch(/Accept/i);
                const header = decodeProtectedHeader(res.text);
                expect(header.typ).toBe("openidvci-issuer-metadata+jwt");
                expect(header.alg).toBe("ES256");

                // x5c: the leaf of the key chain, without the trust anchor.
                const keyChain = await app
                    .get(KeyChainService)
                    .getEntity("root", signer);
                const x5c = header.x5c as string[];
                expect(x5c[0]).toBe(derOf(keyChain.activeCertificate));
                const root = new X509Certificate(keyChain.rootCertificate!);
                expect(x5c).not.toContain(derOf(keyChain.rootCertificate!));
                const leaf = new X509Certificate(pemOf(x5c[0]));
                expect(leaf.verify(root.publicKey)).toBe(true);
                expect(leaf.issuer).not.toBe(leaf.subject);

                const { payload } = await jwtVerify(
                    res.text,
                    await importX509(pemOf(x5c[0]), "ES256"),
                    {
                        typ: "openidvci-issuer-metadata+jwt",
                        subject: unsigned.credential_issuer,
                        issuer: unsigned.credential_issuer,
                    },
                );
                expect(payload.exp! - payload.iat!).toBe(3600);
                expect(
                    Math.abs(payload.iat! - Math.floor(Date.now() / 1000)),
                ).toBeLessThan(60);
                const { iss, sub, iat, exp, ...parameters } = payload;
                expect(parameters).toEqual(unsigned);
            });

            test.each([
                [undefined, "json"],
                ["*/*", "json"],
                ["application/json", "json"],
                ["application/jwt;q=0.5, application/json", "json"],
                ["application/json;q=0.5, application/jwt", "jwt"],
                ["application/jwt, application/json", "jwt"],
            ])("answers Accept %s with %s", async (accept, type) => {
                const res = await getMetadata(accept).expect(200);
                expect(res.headers["content-type"]).toMatch(
                    new RegExp(`^application/${type}`),
                );
            });

            test("refuses to delete the signing key chain while it is named", async () => {
                const refused = await request(app.getHttpServer())
                    .delete(`/key-chain/${signer}`)
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(409);
                expect(refused.body).toMatchObject({
                    errorCode: "KEY_CHAIN_IN_USE",
                    references: [{ kind: "IssuanceConfig" }],
                });
            });
        });

        test("answers a wallet that accepts only a JWT without the reason signing failed", async () => {
            const signing = vi
                .spyOn(app.get(KeyChainService), "signJWT")
                .mockRejectedValue(
                    new Error("connect ECONNREFUSED 10.0.0.5:8200"),
                );
            try {
                const res = await getMetadata("application/jwt").expect(500);
                expect(signing).toHaveBeenCalled();
                expect(res.body).toMatchObject({
                    error: "well_known_error",
                    error_description:
                        "Failed to retrieve issuer metadata for tenant root",
                });
                expect(res.text).not.toContain("10.0.0.5");
            } finally {
                signing.mockRestore();
            }
        });

        test("serves unsigned JSON when signing is turned off", async () => {
            await storeSignedMetadata({
                enabled: false,
                keyChainId: signer,
            }).expect(201);

            const res = await getMetadata("application/jwt").expect(200);
            expect(res.headers["content-type"]).toMatch(/^application\/json/);
            expect(res.body.credential_issuer).toBe(
                "http://localhost:3000/issuers/root",
            );
        });

        test("goes back to the default access key chain when signedMetadata is cleared", async () => {
            await storeSignedMetadata(null).expect(201);

            const res = await getMetadata("application/jwt").expect(200);
            expect(res.headers["content-type"]).toMatch(/^application\/jwt/);
            const x5c = decodeProtectedHeader(res.text).x5c as string[];
            expect(x5c[0]).toBe(await defaultAccessLeaf());
        });
    });

    test("metadata omits notification endpoint when disabled", async () => {
        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                notificationEndpointEnabled: false,
                authorizationServers: [
                    {
                        id: "issuer-built-in",
                        type: "built-in",
                        enabled: true,
                    },
                ],
            })
            .expect(201);

        const res = await request(app.getHttpServer())
            .get("/.well-known/openid-credential-issuer/issuers/root")
            .trustLocalhost()
            .set("Accept", "application/json")
            .expect(200);

        expect(res.body.notification_endpoint).toBeUndefined();
    });

    test("disabled notification endpoint is rejected", async () => {
        await request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                notificationEndpointEnabled: false,
                authorizationServers: [
                    {
                        id: "issuer-built-in",
                        type: "built-in",
                        enabled: true,
                    },
                ],
            })
            .expect(201);

        await request(app.getHttpServer())
            .post("/issuers/root/vci/notification")
            .trustLocalhost()
            .send({
                notification_id: "does-not-matter",
                event: "credential_accepted",
            })
            .expect(404);
    });

    test("create oid4vci offer", async () => {
        const res = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
            })
            .expect(201);

        expect(res.body).toBeDefined();
        const session = res.body.session;

        // Check if the session exists
        await request(app.getHttpServer())
            .get(`/session/${session}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200)
            .expect((res) => {
                expect(res.body.id).toBe(session);
            });
    });

    test("ask for an invalid oid4vci offer", async () => {
        await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
            })
            .expect(400);
    });
});
