import "reflect-metadata";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { clientAuthenticationAnonymous } from "@openid4vc/oauth2";
import { Openid4vciClient } from "@openid4vc/openid4vci";
import { digest } from "@owf/crypto";
import type { Jwk, JwsSignerJwk } from "@owf/jose";
import { SdJwtVcInstance } from "@sd-jwt/sd-jwt-vc";
import { exportJWK, generateKeyPair } from "jose";
import request from "supertest";
import type { App } from "supertest/types";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
    callbacks,
    getSignJwsCallback,
    type IssuanceTestContext,
    readConfig,
    setupIssuanceTestApp,
} from "../utils.js";

setGlobalDispatcher(new Agent({ connect: { rejectUnauthorized: false } }));

/** Unique per run: the E2E database outlives a run. */
const suffix = Date.now().toString(36);

/**
 * The validity period (`nbf`) and the `vct#integrity` of issued SD-JWT VCs
 * (ETSI TS 119 472-1 EAA-5.2.7.1 and EAA-5.2.1.2).
 */
describe("SD-JWT VC validity and type metadata integrity", () => {
    let app: INestApplication<App>;
    let ctx: IssuanceTestContext;

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp();
        app = ctx.app;
    });

    afterAll(async () => {
        await app?.close();
    });

    const authed = (req: request.Test) =>
        req.trustLocalhost().set("Authorization", `Bearer ${ctx.authToken}`);

    /** Creates a copy of the pid-no-key configuration with this `vct`. */
    async function configuration(id: string, vct: unknown): Promise<string> {
        const base = readConfig<Record<string, any>>(
            resolve(
                __dirname,
                "../fixtures/haip/issuance/credentials/pid-no-key.json",
            ),
        );
        await authed(request(app.getHttpServer()).post("/issuer/credentials"))
            .send({ ...base, id, vct })
            .expect(201);
        return id;
    }

    /** Runs the pre-authorized code flow and returns the issued credential. */
    async function issue(credentialConfigurationId: string): Promise<string> {
        const created = await authed(
            request(app.getHttpServer()).post("/issuer/offer"),
        )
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
            created.body.uri,
        );
        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );
        const { accessTokenResponse } =
            await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                credentialOffer,
                issuerMetadata,
            });
        const nonce = await client.requestNonce({ issuerMetadata });
        const { jwt } = await client.createCredentialRequestJwtProof({
            issuerMetadata,
            signer: {
                method: "jwk",
                alg: "ES256",
                publicJwk: await exportJWK(holder.publicKey),
            } as JwsSignerJwk,
            clientId: ctx.clientId,
            issuedAt: new Date(),
            credentialConfigurationId,
            nonce: nonce.c_nonce,
        });
        const { credentialResponse } = await client.retrieveCredentials({
            accessToken: accessTokenResponse.access_token,
            credentialConfigurationId,
            issuerMetadata,
            proofs: { jwt: [jwt] },
        });
        return (credentialResponse.credentials?.[0] as { credential: string })
            .credential;
    }

    async function payloadOf(credential: string) {
        const decoded = await new SdJwtVcInstance({
            hasher: digest,
            hashAlg: "sha-256",
        }).decode(credential);
        return decoded.jwt?.payload as Record<string, any>;
    }

    test("sets nbf to the issuance time", async () => {
        const id = await configuration(`nbf-${suffix}`, "urn:eudi:pid:de:1");
        const payload = await payloadOf(await issue(id));
        const now = Math.floor(Date.now() / 1000);
        expect(payload.nbf).toBe(payload.iat);
        expect(payload.nbf).toBeLessThanOrEqual(now);
        expect(payload.exp).toBeGreaterThan(payload.nbf);
    });

    test("pins hosted type metadata with the digest of the served document", async () => {
        const id = await configuration(`vct-integrity-${suffix}`, {
            name: "Integrity Test",
            description: "Type metadata hosted by EUDIPLO – ünïcödé",
        });
        const credential = await issue(id);
        const payload = await payloadOf(credential);
        expect(payload.vct).toMatch(
            new RegExp(
                `^https?://[^/]+/issuers/[^/]+/credentials-metadata/vct/${id}$`,
            ),
        );

        const served = await request(app.getHttpServer())
            .get(new URL(payload.vct).pathname)
            .buffer(true)
            .parse((res, done) => {
                const chunks: Buffer[] = [];
                res.on("data", (chunk: Buffer) => chunks.push(chunk));
                res.on("end", () => done(null, Buffer.concat(chunks)));
            })
            .expect(200)
            .expect("Content-Type", /application\/json/);
        expect(payload["vct#integrity"]).toBe(
            `sha256-${createHash("sha256")
                .update(served.body as Buffer)
                .digest("base64")}`,
        );

        // A wallet library fetches the type metadata and checks the digest.
        // It names the SRI algorithm (`sha256`) to the hasher. The signature
        // is not under test here.
        const typeMetadata = await new SdJwtVcInstance({
            hasher: (data, alg) =>
                new Uint8Array(
                    createHash(alg.replace("-", ""))
                        .update(
                            typeof data === "string"
                                ? data
                                : new Uint8Array(data),
                        )
                        .digest(),
                ),
            hashAlg: "sha-256",
            verifier: async () => true,
        }).getVct(credential);
        expect(typeMetadata?.mergedTypeMetadata).toMatchObject({
            vct: payload.vct,
            name: "Integrity Test",
        });
    });

    test("hosts display, claims and TS12 SCA members of the type metadata", async () => {
        const vct = {
            name: "Payment credential",
            display: [{ locale: "en", name: "Payment card" }],
            claims: [
                {
                    path: ["given_name"],
                    display: [{ locale: "en", label: "Given name" }],
                },
            ],
            category: "urn:eu:europa:ec:eudi:sua:sca",
            transaction_data_types: {
                "urn:eudi:sca:payment:1": {
                    schema: "urn:eudi:sca:payment:1",
                    ui_labels: {
                        affirmative_action_label: [
                            { lang: "en", value: "Confirm payment" },
                        ],
                    },
                },
            },
        };
        const id = await configuration(`vct-sca-${suffix}`, vct);
        const payload = await payloadOf(await issue(id));

        const served = await request(app.getHttpServer())
            .get(new URL(payload.vct).pathname)
            .expect(200);
        expect(served.body).toEqual({ ...vct, vct: payload.vct });
        expect(payload["vct#integrity"]).toBe(
            `sha256-${createHash("sha256")
                .update(JSON.stringify(served.body))
                .digest("base64")}`,
        );
    });

    test("refuses TS12 transaction data types with both embedded and referenced labels", async () => {
        const base = readConfig<Record<string, any>>(
            resolve(
                __dirname,
                "../fixtures/haip/issuance/credentials/pid-no-key.json",
            ),
        );
        const response = await authed(
            request(app.getHttpServer()).post("/issuer/credentials"),
        )
            .send({
                ...base,
                id: `vct-sca-invalid-${suffix}`,
                vct: {
                    transaction_data_types: {
                        "urn:eudi:sca:payment:1": {
                            ui_labels_uri: "https://bank.example/labels.json",
                            ui_labels: {
                                affirmative_action_label: [
                                    { lang: "en", value: "Confirm" },
                                ],
                            },
                        },
                    },
                },
            })
            .expect(400);
        expect(JSON.stringify(response.body)).toContain(
            "Set either ui_labels or ui_labels_uri, not both.",
        );
    });

    test("refuses claim metadata whose sd contradicts the disclosable fields", async () => {
        const base = readConfig<Record<string, any>>(
            resolve(
                __dirname,
                "../fixtures/haip/issuance/credentials/pid-no-key.json",
            ),
        );
        const response = await authed(
            request(app.getHttpServer()).post("/issuer/credentials"),
        )
            .send({
                ...base,
                id: `vct-claims-sd-${suffix}`,
                vct: {
                    claims: [{ path: ["address", "country"], sd: "never" }],
                },
            })
            .expect(400);
        expect(JSON.stringify(response.body)).toContain(
            "sd is never, but the field with this path is disclosable.",
        );
    });

    test("leaves a vct URI without vct#integrity", async () => {
        const id = await configuration(
            `vct-uri-${suffix}`,
            "urn:eudi:pid:de:1",
        );
        const payload = await payloadOf(await issue(id));
        expect(payload.vct).toBe("urn:eudi:pid:de:1");
        expect(payload).not.toHaveProperty("vct#integrity");

        // EUDIPLO hosts no type metadata for it.
        const hosted = await request(app.getHttpServer())
            .get(`/issuers/root/credentials-metadata/vct/${id}`)
            .expect(409);
        expect(hosted.body.message).toContain("is a URI");
    });
});
