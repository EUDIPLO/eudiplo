import "reflect-metadata";
import { resolve } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { clientAuthenticationAnonymous } from "@openid4vc/oauth2";
import { Openid4vciClient } from "@openid4vc/openid4vci";
import { digest } from "@owf/crypto";
import type { Jwk, JwsSignerJwk } from "@owf/jose";
import { IssuerSigned } from "@owf/mdoc";
import { SdJwtVcInstance } from "@sd-jwt/sd-jwt-vc";
import { exportJWK, generateKeyPair } from "jose";
import nock from "nock";
import request from "supertest";
import type { App } from "supertest/types";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import {
    callbacks,
    getSignJwsCallback,
    type IssuanceTestContext,
    readConfig,
    setupIssuanceTestApp,
} from "../utils.js";

setGlobalDispatcher(new Agent({ connect: { rejectUnauthorized: false } }));

/** `lifeTime` of the pid-no-key and pid-mdoc-no-key fixtures: one week. */
const WEEK = 604800;
const DAY = 86400;
const SD_JWT = "pid-no-key";
const MDOC = "pid-mdoc-no-key";
/** Unique per run: the E2E database outlives a run. */
const suffix = Date.now().toString(36);

describe("Credential lifetime per offer", () => {
    let app: INestApplication<App>;
    let ctx: IssuanceTestContext;

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp({ extraRoles: [Role.AuditRead] });
        app = ctx.app;
    });

    afterAll(async () => {
        await app?.close();
    });

    const api = () => ({
        post: (path: string, body: unknown) =>
            request(app.getHttpServer())
                .post(path)
                .trustLocalhost()
                .set("Authorization", `Bearer ${ctx.authToken}`)
                .send(body as object),
        get: (path: string) =>
            request(app.getHttpServer())
                .get(path)
                .trustLocalhost()
                .set("Authorization", `Bearer ${ctx.authToken}`),
        patch: (path: string, body: unknown) =>
            request(app.getHttpServer())
                .patch(path)
                .trustLocalhost()
                .set("Authorization", `Bearer ${ctx.authToken}`)
                .send(body as object),
        delete: (path: string) =>
            request(app.getHttpServer())
                .delete(path)
                .trustLocalhost()
                .set("Authorization", `Bearer ${ctx.authToken}`),
    });

    const offer = (
        credentialConfigurationId: string,
        credentialLifetimeSeconds?: Record<string, number>,
    ) =>
        api().post("/issuer/offer", {
            response_type: "uri",
            credentialConfigurationIds: [credentialConfigurationId],
            flow: "pre_authorized_code",
            ...(credentialLifetimeSeconds ? { credentialLifetimeSeconds } : {}),
        });

    /** Runs the pre-authorized code flow and returns the issued credential. */
    async function redeem(
        uri: string,
        credentialConfigurationId: string,
    ): Promise<string> {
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
        const credentialOffer = await client.resolveCredentialOffer(uri);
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

    /** Seconds from now until the credential expires. */
    async function secondsValid(
        format: "sd-jwt" | "mdoc",
        credential: string,
    ): Promise<number> {
        const now = Date.now() / 1000;
        if (format === "sd-jwt") {
            const decoded = await new SdJwtVcInstance({
                hasher: digest,
                hashAlg: "sha-256",
            }).decode(credential);
            return (decoded.jwt?.payload?.exp as number) - now;
        }
        const { validUntil } =
            IssuerSigned.fromEncodedForOid4Vci(credential).issuerAuth
                .mobileSecurityObject.validityInfo;
        return validUntil.getTime() / 1000 - now;
    }

    async function preparedEvent(sessionId: string) {
        const response = await api()
            .get(`/events?sessionId=${sessionId}`)
            .expect(200);
        return (
            response.body as { type: string; details: Record<string, any> }[]
        ).find((event) => event.type === "credential.prepared");
    }

    describe.each([
        ["SD-JWT VC", SD_JWT, "sd-jwt"],
        ["mDOC", MDOC, "mdoc"],
    ] as const)("%s", (_label, configurationId, format) => {
        test.each([
            ["shorter", DAY, DAY, "offer"],
            ["equal", WEEK, WEEK, "configuration"],
        ] as const)(
            "issues a %s lifetime than lifeTime and records it",
            async (_case, requested, expected, source) => {
                const created = await offer(configurationId, {
                    [configurationId]: requested,
                }).expect(201);

                const session = await api()
                    .get(`/session/${created.body.session}`)
                    .expect(200);
                expect(session.body.credentialLifetimes).toEqual({
                    [configurationId]: requested,
                });

                const credential = await redeem(
                    created.body.uri,
                    configurationId,
                );
                const valid = await secondsValid(format, credential);
                // Rounded up to the hour at most.
                expect(valid).toBeGreaterThan(expected - 60);
                expect(valid).toBeLessThanOrEqual(expected + 3600);

                expect(
                    (await preparedEvent(created.body.session))?.details,
                ).toMatchObject({
                    credentialConfigurationId: configurationId,
                    lifetimeSeconds: expected,
                    lifetimeSource: source,
                });
            },
        );

        test("refuses a longer lifetime than lifeTime with 400 naming the field", async () => {
            const response = await offer(configurationId, {
                [configurationId]: WEEK + 1,
            }).expect(400);
            expect(response.body.message).toContain(
                `credentialLifetimeSeconds.${configurationId}`,
            );
        });

        test("issues lifeTime without an offer lifetime", async () => {
            const created = await offer(configurationId).expect(201);
            const valid = await secondsValid(
                format,
                await redeem(created.body.uri, configurationId),
            );
            expect(valid).toBeGreaterThan(WEEK - 60);
            expect(
                (await preparedEvent(created.body.session))?.details,
            ).toMatchObject({
                lifetimeSeconds: WEEK,
                lifetimeSource: "configuration",
            });
        });
    });

    describe("valid_until of the claim source", () => {
        const webhookOffer = (configurationId: string) =>
            api().post("/issuer/offer", {
                response_type: "uri",
                credentialConfigurationIds: [configurationId],
                flow: "pre_authorized_code",
                credentialClaims: {
                    [configurationId]: {
                        type: "webhook",
                        webhook: {
                            url: "http://localhost:8787/lifetime",
                            auth: { type: "none" },
                        },
                    },
                },
            });
        /** Answers with the configuration's own default values. */
        const answer = (configurationId: string, valid_until: string) => {
            const { fields } = readConfig<{
                fields: {
                    path: string[];
                    namespace?: string;
                    defaultValue?: unknown;
                }[];
            }>(
                resolve(
                    __dirname,
                    "../fixtures/haip/issuance/credentials",
                    `${configurationId}.json`,
                ),
            );
            const claims: Record<string, any> = {};
            for (const field of fields) {
                if (field.defaultValue === undefined) continue;
                let target = claims;
                for (const key of field.path.slice(0, -1))
                    target = target[key] ??= {};
                target[field.path.at(-1)!] = field.defaultValue;
            }
            nock("http://localhost:8787")
                .post("/lifetime")
                .reply(200, { valid_until, [configurationId]: claims });
        };

        afterEach(() => {
            nock.cleanAll();
        });

        test.each([
            [SD_JWT, "sd-jwt"],
            [MDOC, "mdoc"],
        ] as const)(
            "%s expires then, rounded down to the hour",
            async (configurationId, format) => {
                // In two to three hours, at half past.
                const hour = (Math.floor(Date.now() / 3_600_000) + 2) * 3600;
                const validUntil = hour + 1800;
                const created = await webhookOffer(configurationId).expect(201);
                answer(
                    configurationId,
                    new Date(validUntil * 1000).toISOString(),
                );
                const valid = await secondsValid(
                    format,
                    await redeem(created.body.uri, configurationId),
                );
                expect(Math.round(valid + Date.now() / 1000)).toBe(hour);
                expect(
                    (await preparedEvent(created.body.session))?.details,
                ).toMatchObject({
                    lifetimeSeconds: WEEK,
                    sourceValidUntil: new Date(validUntil * 1000).toISOString(),
                });
            },
        );

        test("never extends lifeTime", async () => {
            const created = await webhookOffer(SD_JWT).expect(201);
            answer(SD_JWT, "2099-01-01T00:00:00Z");
            const valid = await secondsValid(
                "sd-jwt",
                await redeem(created.body.uri, SD_JWT),
            );
            expect(valid).toBeGreaterThan(WEEK - 60);
            expect(valid).toBeLessThanOrEqual(WEEK + 3600);
        });

        test.each([
            ["in the past", "2020-01-01T00:00:00Z"],
            ["not a date-time", "2099-01-01"],
        ])("refuses a value %s", async (_label, value) => {
            const created = await webhookOffer(SD_JWT).expect(201);
            answer(SD_JWT, value);
            await expect(
                redeem(created.body.uri, SD_JWT),
            ).rejects.toMatchObject({
                response: {
                    credentialErrorResponseResult: {
                        data: {
                            error: "credential_request_denied",
                            error_description:
                                expect.stringContaining("valid_until"),
                        },
                    },
                },
            });
        });
    });

    describe("timeGranularity of the configuration", () => {
        const shortLived = (configurationId: string) => ({
            ...readConfig<Record<string, any>>(
                resolve(
                    __dirname,
                    "../fixtures/haip/issuance/credentials",
                    `${configurationId}.json`,
                ),
            ),
            id: `short-${configurationId}-${suffix}`,
            lifeTime: 300,
            timeGranularity: 1,
        });

        test.each([
            [SD_JWT, "sd-jwt"],
            [MDOC, "mdoc"],
        ] as const)(
            "%s with 1 expires after a lifeTime of five minutes, not at the full hour",
            async (configurationId, format) => {
                const config = shortLived(configurationId);
                await api().post("/issuer/credentials", config).expect(201);
                try {
                    const created = await offer(config.id).expect(201);
                    const valid = await secondsValid(
                        format,
                        await redeem(created.body.uri, config.id),
                    );
                    expect(valid).toBeGreaterThan(240);
                    expect(valid).toBeLessThanOrEqual(300);
                } finally {
                    await api().delete(`/issuer/credentials/${config.id}`);
                }
            },
        );

        test("is stored, cleared with null and refused above an hour", async () => {
            const config = shortLived(SD_JWT);
            const path = `/issuer/credentials/${config.id}`;
            await api().post("/issuer/credentials", config).expect(201);
            try {
                expect((await api().get(path)).body.timeGranularity).toBe(1);

                const refused = await api()
                    .patch(path, { timeGranularity: 3601 })
                    .expect(400);
                expect(JSON.stringify(refused.body)).toContain(
                    "timeGranularity",
                );

                // Left out, it stays; null brings back the full hour.
                await api().patch(path, { lifeTime: 600 }).expect(200);
                expect((await api().get(path)).body.timeGranularity).toBe(1);
                await api().patch(path, { timeGranularity: null }).expect(200);
                expect((await api().get(path)).body.timeGranularity).toBeNull();
            } finally {
                await api().delete(path);
            }
        });
    });

    test("refuses a lifetime for a configuration the offer does not name", async () => {
        const response = await offer(SD_JWT, { [MDOC]: DAY }).expect(400);
        expect(JSON.stringify(response.body)).toContain(
            "credentialLifetimeSeconds",
        );
    });

    describe("mDOC portrait", () => {
        const portraitConfig = (format: string | undefined) => {
            const base = readConfig<Record<string, any>>(
                resolve(
                    __dirname,
                    "../fixtures/haip/issuance/credentials",
                    `${MDOC}.json`,
                ),
            );
            const id = `portrait-${format ?? "text"}-${suffix}`;
            return {
                ...base,
                id,
                fields: [
                    ...base.fields,
                    {
                        namespace: "eu.europa.ec.eudi.pid.1",
                        path: ["portrait"],
                        type: "string",
                        ...(format ? { format } : {}),
                        // The first bytes of a JPEG (SOI and APP0 markers).
                        defaultValue: "/9j/4AAQ",
                    },
                ],
            };
        };

        test("refuses a portrait field that is not of format byte", async () => {
            const response = await api()
                .post("/issuer/credentials", portraitConfig(undefined))
                .expect(400);
            expect(JSON.stringify(response.body)).toContain(
                "eu.europa.ec.eudi.pid.1/portrait carries an image",
            );
        });

        test("issues a portrait of format byte as a byte string", async () => {
            const config = portraitConfig("byte");
            await api().post("/issuer/credentials", config).expect(201);
            try {
                const created = await offer(config.id).expect(201);
                const credential = await redeem(created.body.uri, config.id);
                const portrait = IssuerSigned.fromEncodedForOid4Vci(
                    credential,
                ).getPrettyClaims("eu.europa.ec.eudi.pid.1")!.portrait;
                expect(portrait).toBeInstanceOf(Uint8Array);
                expect(Array.from(portrait as Uint8Array)).toEqual([
                    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10,
                ]);

                // An update that turns the portrait into text is refused.
                const text = config.fields.map(
                    (field: Record<string, unknown>) =>
                        (field.path as string[])[0] === "portrait"
                            ? { ...field, format: undefined }
                            : field,
                );
                const refused = await api()
                    .patch(`/issuer/credentials/${config.id}`, {
                        fields: text,
                    })
                    .expect(400);
                expect(JSON.stringify(refused.body)).toContain(
                    "eu.europa.ec.eudi.pid.1/portrait carries an image",
                );
            } finally {
                await api().delete(`/issuer/credentials/${config.id}`);
            }
        });
    });
});
