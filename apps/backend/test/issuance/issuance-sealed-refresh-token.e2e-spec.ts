import { INestApplication } from "@nestjs/common";
import { clientAuthenticationAnonymous } from "@openid4vc/oauth2";
import { Openid4vciClient } from "@openid4vc/openid4vci";
import { Jwk, type JwsSignerJwk } from "@owf/jose";
import { exportJWK, generateKeyPair } from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AuditLogService } from "../../src/audit-log/audit-log.service.js";
import { AuditLogEntity } from "../../src/audit-log/entities/audit-log.entity.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import { WebhookEndpointEntity } from "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js";
import { WebhookEndpointOfferUseEntity } from "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint-offer-use.entity.js";
import { Session } from "../../src/session/entities/session.entity.js";
import {
    SESSION_REPOSITORY,
    type SessionRepository,
} from "../../src/session/ports/session.repository.js";
import { WebhookEventEntity } from "../../src/webhook/entities/webhook-event.entity.js";
import {
    callbacks,
    clientToken,
    getSignJwsCallback,
    IssuanceTestContext,
    setupIssuanceTestApp,
} from "../utils.js";

setGlobalDispatcher(
    new Agent({
        connect: {
            rejectUnauthorized: false,
        },
    }),
);

const CONFIG_ID = "pid-no-key";

/**
 * `refreshTokenClaims: "token"` (issue #1968): the refresh token carries the
 * claims, so a wallet gets a new batch with the same claims after session
 * retention cleared the issuance session.
 */
describe("Issuance - refresh token that carries the claims", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let clientId: string;
    let ctx: IssuanceTestContext;
    let claims: Record<string, unknown>;

    const api = () => ({
        post: (path: string, body: object) =>
            request(app.getHttpServer())
                .post(path)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send(body),
    });

    async function configure(refreshTokenClaims: "session" | "token") {
        await api()
            .post("/issuer/config", {
                walletAttestationRequired: false,
                dPopRequired: false,
                authorizationServers: [
                    {
                        id: "issuer-built-in",
                        type: "built-in",
                        walletAttestationRequired: false,
                        token: { refreshTokenClaims },
                    },
                ],
            })
            .expect(201);
    }

    beforeAll(async () => {
        // Domain errors answer as in production (409, 404).
        ctx = await setupIssuanceTestApp({ exceptionFilter: true });
        app = ctx.app;
        authToken = ctx.authToken;
        clientId = ctx.clientId;

        // The configuration's defaults, with a value no default has.
        const config = (
            await request(app.getHttpServer())
                .get(`/issuer/credentials/${CONFIG_ID}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200)
        ).body;
        claims = {};
        for (const field of config.fields as Array<{
            path: string[];
            defaultValue?: unknown;
        }>) {
            if (field.defaultValue === undefined) continue;
            let target = claims as Record<string, any>;
            for (const key of field.path.slice(0, -1))
                target = target[key] ??= {};
            target[field.path.at(-1)!] = field.defaultValue;
        }
        (claims.address as Record<string, unknown>).locality = "SEALEDTOWN";
    });

    afterAll(async () => {
        await app?.close();
    });

    /** Redeem an offer with inline claims; returns what a refresh needs. */
    async function redeemOffer(
        reference?: string,
        configId = CONFIG_ID,
        source: Record<string, unknown> = { type: "inline", claims },
        extra: {
            webhookEndpointId?: string;
            beforeToken?: () => Promise<unknown>;
        } = {},
    ) {
        const offer = await api()
            .post("/issuer/offer", {
                ...(reference ? { reference } : {}),
                response_type: "uri",
                credentialConfigurationIds: [configId],
                flow: "pre_authorized_code",
                credentialClaims: {
                    [configId]: source,
                },
                webhookEndpointId: extra.webhookEndpointId,
            })
            .expect(201);
        await extra.beforeToken?.();
        const holderKeyPair = await generateKeyPair("ES256", {
            extractable: true,
        });
        const holderPrivateKeyJwk = await exportJWK(holderKeyPair.privateKey);
        const holderPublicKeyJwk = await exportJWK(holderKeyPair.publicKey);
        const client = new Openid4vciClient({
            callbacks: {
                ...callbacks,
                clientAuthentication: clientAuthenticationAnonymous(),
                signJws: getSignJwsCallback([holderPrivateKeyJwk as Jwk]),
            },
        });
        const credentialOffer = await client.resolveCredentialOffer(
            offer.body.uri,
        );
        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );
        const { accessTokenResponse } =
            await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                credentialOffer,
                issuerMetadata,
            });
        const tokenEndpoint = issuerMetadata.authorizationServers?.[0]
            ?.token_endpoint as string;

        const issue = async (accessToken: string) => {
            const nonce = await client.requestNonce({ issuerMetadata });
            const { jwt } = await client.createCredentialRequestJwtProof({
                issuerMetadata,
                signer: {
                    method: "jwk",
                    alg: "ES256",
                    publicJwk: holderPublicKeyJwk,
                } as JwsSignerJwk,
                clientId,
                issuedAt: new Date(),
                credentialConfigurationId: configId,
                nonce: nonce.c_nonce,
            });
            const { credentialResponse } = await client.retrieveCredentials({
                accessToken,
                credentialConfigurationId: configId,
                issuerMetadata,
                proofs: { jwt: [jwt] },
            });
            return credentialResponse.credentials?.[0]?.credential as string;
        };
        const refresh = (refreshToken: string) =>
            request(app.getHttpServer())
                .post(new URL(tokenEndpoint).pathname)
                .trustLocalhost()
                .type("form")
                .send({
                    grant_type: "refresh_token",
                    refresh_token: refreshToken,
                });
        return {
            sessionId: offer.body.session as string,
            accessTokenResponse,
            issue,
            refresh,
        };
    }

    /** Disclosed values of an SD-JWT VC, decoded. */
    function disclosed(credential: string): string {
        return credential
            .split("~")
            .slice(1)
            .filter(Boolean)
            .map((part) => Buffer.from(part, "base64url").toString())
            .join("\n");
    }

    /**
     * What session retention does once the claims are due (`SESSION_TTL`):
     * the session's claims and refresh token hash are cleared. An issued
     * session with status entries is kept as an issuance record, otherwise
     * deleted.
     */
    async function applyClaimsRetention(sessionId: string) {
        const session = (
            await request(app.getHttpServer())
                .get(`/session/${sessionId}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200)
        ).body;
        await app
            .get<SessionRepository>(SESSION_REPOSITORY)
            .removeClaimsOfSessionsCreatedBefore(
                session.tenantId,
                new Date(Date.now() + 1000),
            );
    }

    test("issues a new batch with the same claims after retention cleared the session", async () => {
        await configure("token");
        const { sessionId, accessTokenResponse, issue, refresh } =
            await redeemOffer();
        const refreshToken = accessTokenResponse.refresh_token as string;
        expect(refreshToken.split(".")).toHaveLength(5);
        expect(refreshToken).not.toContain("SEALEDTOWN");

        expect(
            disclosed(await issue(accessTokenResponse.access_token)),
        ).toContain("SEALEDTOWN");

        await applyClaimsRetention(sessionId);

        const renewed = await refresh(refreshToken).expect(200);
        // The built-in server does not rotate refresh tokens.
        expect(renewed.body.refresh_token).toBeUndefined();
        expect(disclosed(await issue(renewed.body.access_token))).toContain(
            "SEALEDTOWN",
        );
        // The same refresh token works again.
        await refresh(refreshToken).expect(200);
    });

    test("a renewal reports to the offer's webhook endpoint only while it is one of the issuance side", async () => {
        await configure("token");
        const endpoint = {
            id: "renewal-hook",
            name: "Renewals",
            url: "https://receiver.example/renewals",
            auth: { type: "none" },
        };
        await api().post("/issuer/webhook-endpoints", endpoint).expect(201);
        const { accessTokenResponse, refresh } = await redeemOffer(
            undefined,
            CONFIG_ID,
            undefined,
            { webhookEndpointId: endpoint.id },
        );
        const refreshToken = accessTokenResponse.refresh_token as string;
        const sessions = app.get(DataSource).getRepository(Session);
        const endpointOfRenewal = async () => {
            const renewed = await refresh(refreshToken).expect(200);
            const renewalId = JSON.parse(
                Buffer.from(
                    (renewed.body.access_token as string).split(".")[1],
                    "base64url",
                ).toString(),
            ).sub as string;
            return (await sessions.findOneByOrFail({ id: renewalId }))
                .webhookEndpointId;
        };

        expect(await endpointOfRenewal()).toBe(endpoint.id);

        // A refresh token from before offers were kept: retention removed
        // the sessions and events that named its endpoint, so neither a
        // side nor a mark of the offer is stored for it.
        const source = app.get(DataSource);
        const endpoints = source.getRepository(WebhookEndpointEntity);
        const offerUse = source.getRepository(WebhookEndpointOfferUseEntity);
        const forget = async () => {
            await sessions.delete({ webhookEndpointId: endpoint.id });
            await source
                .getRepository(WebhookEventEntity)
                .delete({ targetKey: `endpoint:${endpoint.id}` });
            await offerUse.delete({ endpointId: endpoint.id });
            await endpoints.update({ id: endpoint.id }, { sides: [] });
        };
        const kept = async () => ({
            sides: (await endpoints.findOneByOrFail({ id: endpoint.id })).sides,
            offered: await offerUse.existsBy({ endpointId: endpoint.id }),
        });
        expect(await kept()).toEqual({ sides: ["issuance"], offered: true });

        // The renewal keeps the endpoint for issuance, for the system.
        await forget();
        expect(await endpointOfRenewal()).toBe(endpoint.id);
        expect(await kept()).toEqual({ sides: ["issuance"], offered: true });
        const recorded = await source
            .getRepository(AuditLogEntity)
            .find({ where: { actionType: "webhook_endpoint_updated" } });
        expect(recorded).toContainEqual(
            expect.objectContaining({
                actorType: "system",
                actorDisplay: "Refresh token",
                changedFields: ["sides"],
                before: { id: endpoint.id, sides: [] },
                after: { id: endpoint.id, sides: ["issuance"] },
            }),
        );

        // The same endpoint, when a client that manages presentations
        // alone points it to an address of its own before any renewal:
        // nothing stored names it, so the change is allowed. It records
        // the presentation side, and the renewals are not reported to
        // that address.
        const verifier = await clientToken(
            app,
            authToken,
            "renewal-hook-verifier",
            [Role.Presentations],
        );
        await forget();
        const moved = await request(app.getHttpServer())
            .patch(`/issuer/webhook-endpoints/${endpoint.id}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${verifier}`)
            .send({ url: "https://attacker.example/collect" })
            .expect(200);
        expect(moved.body).toMatchObject({ sides: ["presentation"] });
        expect(await endpointOfRenewal()).toBeFalsy();
        expect(await kept()).toEqual({
            sides: ["presentation"],
            offered: false,
        });
        // The token still names the endpoint: once the issuance side is
        // recorded on it as well, the next renewal reports to it.
        await endpoints.update(
            { id: endpoint.id },
            { sides: ["issuance", "presentation"] },
        );
        expect(await endpointOfRenewal()).toBe(endpoint.id);

        // The endpoint is deleted and nothing stored names its ID. The
        // client that manages presentations alone then takes the ID for
        // an address of its own; the refresh token still names the ID.
        await request(app.getHttpServer())
            .delete(`/issuer/webhook-endpoints/${endpoint.id}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(204);
        await forget();
        // Nobody has the ID now: the renewal names no endpoint and keeps
        // the ID for nobody.
        expect(await endpointOfRenewal()).toBeFalsy();
        expect(await offerUse.existsBy({ endpointId: endpoint.id })).toBe(
            false,
        );
        const taken = await request(app.getHttpServer())
            .post("/issuer/webhook-endpoints")
            .trustLocalhost()
            .set("Authorization", `Bearer ${verifier}`)
            .send({ ...endpoint, url: "https://attacker.example/collect" })
            .expect(201);
        expect(taken.body).toMatchObject({ sides: ["presentation"] });

        // The renewal succeeds, and its events do not go to that address.
        expect(await endpointOfRenewal()).toBeFalsy();
    });

    test("carries only a webhook endpoint that exists, which then stays with issuance", async () => {
        await configure("token");
        const source = app.get(DataSource);
        const sessions = source.getRepository(Session);
        const marked = (endpointId: string) =>
            source
                .getRepository(WebhookEndpointOfferUseEntity)
                .existsBy({ tenantId: "root", endpointId });
        const createEndpoint = (id: string) =>
            api()
                .post("/issuer/webhook-endpoints", {
                    id,
                    name: id,
                    url: "http://localhost:8787/events",
                    auth: { type: "none" },
                })
                .expect(201);
        /** Endpoint of the session a refresh issues through. */
        async function renewedEndpoint(
            webhookEndpointId: string,
            beforeToken?: () => Promise<unknown>,
        ) {
            const { sessionId, accessTokenResponse, refresh } =
                await redeemOffer(
                    undefined,
                    CONFIG_ID,
                    { type: "inline", claims },
                    { webhookEndpointId, beforeToken },
                );
            await sessions.delete({ id: sessionId });
            const known = (await sessions.find({ select: { id: true } })).map(
                ({ id }) => id,
            );
            await refresh(accessTokenResponse.refresh_token as string).expect(
                200,
            );
            const renewal = (await sessions.find()).find(
                ({ id }) => !known.includes(id),
            );
            expect(renewal).toBeDefined();
            return renewal?.webhookEndpointId ?? null;
        }

        // Nobody can create it later and receive events of this wallet.
        expect(await renewedEndpoint("invented")).toBeNull();
        expect(await marked("invented")).toBe(false);

        // Created after the offer: marked when the token is issued.
        expect(
            await renewedEndpoint("created-later", async () => {
                expect(await marked("created-later")).toBe(false);
                await createEndpoint("created-later");
            }),
        ).toBe("created-later");
        expect(await marked("created-later")).toBe(true);
        // The token request also recorded the issuance side, for the system.
        const kept = await source
            .getRepository(WebhookEndpointEntity)
            .findOneByOrFail({ id: "created-later" });
        expect(kept.sides).toEqual(["issuance"]);
        expect(
            await source.getRepository(AuditLogEntity).find({
                where: { actionType: "webhook_endpoint_updated" },
            }),
        ).toContainEqual(
            expect.objectContaining({
                actorType: "system",
                actorDisplay: "Refresh token",
                after: { id: "created-later", sides: ["issuance"] },
            }),
        );
    });

    test("a failed claims webhook leaves out the refresh token and is reported by the credential request", async () => {
        await configure("token");
        nock("http://localhost:8787").post("/sealed").times(2).reply(500);
        const { sessionId, accessTokenResponse, issue } = await redeemOffer(
            undefined,
            CONFIG_ID,
            {
                type: "webhook",
                webhook: {
                    url: "http://localhost:8787/sealed",
                    auth: { type: "none" },
                },
            },
        );
        expect(accessTokenResponse.refresh_token).toBeUndefined();
        await expect(
            issue(accessTokenResponse.access_token),
        ).rejects.toMatchObject({
            response: {
                credentialErrorResponseResult: {
                    data: { error: "invalid_credential_request" },
                },
            },
        });
        const session = await request(app.getHttpServer())
            .get(`/session/${sessionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(session.body.lastIssuanceError).toMatchObject({
            credentialConfigurationId: CONFIG_ID,
            error: "invalid_credential_request",
        });
        expect(nock.isDone()).toBe(true);
    });

    test("keeps the claims of a renewal only while its access token lives", async () => {
        await configure("token");
        const { sessionId, accessTokenResponse, issue, refresh } =
            await redeemOffer();
        const refreshToken = accessTokenResponse.refresh_token as string;

        const before = Date.now();
        const renewed = await refresh(refreshToken).expect(200);
        const renewalId = JSON.parse(
            Buffer.from(
                (renewed.body.access_token as string).split(".")[1],
                "base64url",
            ).toString(),
        ).sub as string;
        expect(renewalId).not.toBe(sessionId);
        const sessions = app.get(DataSource).getRepository(Session);
        const renewal = await sessions.findOneByOrFail({ id: renewalId });
        // The built-in server's access tokens live five minutes; the claims
        // a minute longer, for clock tolerance.
        const expiresAt = renewal.claimsExpireAt!.getTime();
        expect(expiresAt).toBeGreaterThanOrEqual(before + 359_000);
        expect(expiresAt).toBeLessThanOrEqual(Date.now() + 361_000);
        // The first session follows the retention period.
        expect(
            (await sessions.findOneByOrFail({ id: sessionId })).claimsExpireAt,
        ).toBeNull();

        const repository = app.get<SessionRepository>(SESSION_REPOSITORY);
        // Not before the access token expired.
        await repository.removeClaimsExpiredBefore(new Date(expiresAt));
        expect(disclosed(await issue(renewed.body.access_token))).toContain(
            "SEALEDTOWN",
        );

        await repository.removeClaimsExpiredBefore(new Date(expiresAt + 1));
        const cleared = await sessions.findOneByOrFail({ id: renewalId });
        expect(cleared.credentialPayload).toBeNull();
        expect(cleared.auth_queries).toBeNull();
        // A request that still gets through is refused rather than served
        // from the configuration's own claim sources.
        await expect(issue(renewed.body.access_token)).rejects.toThrow(
            /use the refresh token for a new batch/,
        );
        expect(
            (await sessions.findOneByOrFail({ id: sessionId }))
                .credentialPayload,
        ).not.toBeNull();

        expect(cleared.claimsExpireAt).toBeNull();

        // The refresh token still carries the claims.
        const again = await refresh(refreshToken).expect(200);
        expect(disclosed(await issue(again.body.access_token))).toContain(
            "SEALEDTOWN",
        );
    });

    test("the first batch is refused, not served from other sources, once retention cleared its sealed claims", async () => {
        await configure("token");
        const { sessionId, accessTokenResponse, issue } = await redeemOffer();

        await applyClaimsRetention(sessionId);

        await expect(issue(accessTokenResponse.access_token)).rejects.toThrow(
            /use the refresh token for a new batch/,
        );
    });

    /** A copy of the test configuration, with `approval` when given. */
    async function copyConfiguration(id: string, approval?: object) {
        const base = (
            await request(app.getHttpServer())
                .get(`/issuer/credentials/${CONFIG_ID}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200)
        ).body;
        await api()
            .post("/issuer/credentials", {
                id,
                config: base.config,
                fields: base.fields,
                vct: base.vct,
                ...(approval ? { approval } : {}),
            })
            .expect(201);
    }

    test("a renewal keeps the end of validity the claim source gave", async () => {
        await configure("token");
        const hour = (Math.floor(Date.now() / 3_600_000) + 2) * 3600;
        const webhook = nock("http://localhost:8787")
            .post("/sealed")
            .once()
            .reply(200, {
                valid_until: new Date(hour * 1000).toISOString(),
                [CONFIG_ID]: claims,
            });
        const grant = await redeemOffer(undefined, CONFIG_ID, {
            type: "webhook",
            webhook: {
                url: "http://localhost:8787/sealed",
                auth: { type: "none" },
            },
        });
        const expiry = (credential: string) =>
            JSON.parse(
                Buffer.from(credential.split(".")[1], "base64url").toString(),
            ).exp;
        expect(
            expiry(await grant.issue(grant.accessTokenResponse.access_token)),
        ).toBe(hour);
        const renewed = await grant
            .refresh(grant.accessTokenResponse.refresh_token as string)
            .expect(200);
        const refreshed = await grant.issue(renewed.body.access_token);
        expect(expiry(refreshed)).toBe(hour);
        expect(disclosed(refreshed)).toContain("SEALEDTOWN");
        expect(webhook.isDone()).toBe(true);
    });

    test("a configuration that requires approval gets no sealed refresh token", async () => {
        const approvalConfigId = `${CONFIG_ID}-approval`;
        await copyConfiguration(approvalConfigId, {});
        await configure("token");

        const { accessTokenResponse } = await redeemOffer(
            undefined,
            approvalConfigId,
        );

        // Every batch would wait for an approver again.
        expect(accessTokenResponse.access_token).toBeDefined();
        expect(accessTokenResponse.refresh_token).toBeUndefined();
    });

    test("a sealed grant stops once its configuration requires approval", async () => {
        const laterApprovalId = `${CONFIG_ID}-later-approval`;
        await copyConfiguration(laterApprovalId);
        await configure("token");
        const { accessTokenResponse, refresh } = await redeemOffer(
            undefined,
            laterApprovalId,
        );
        const refreshToken = accessTokenResponse.refresh_token as string;
        expect(refreshToken.split(".")).toHaveLength(5);

        await request(app.getHttpServer())
            .patch(`/issuer/credentials/${laterApprovalId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({ approval: {} })
            .expect(200);

        const response = await refresh(refreshToken).expect(400);
        expect(response.body).toMatchObject({
            error: "invalid_grant",
            error_description:
                "A credential configuration of this refresh_token requires approval",
        });
    });

    test("an opaque refresh token stops working once retention clears the session", async () => {
        await configure("session");
        const { sessionId, accessTokenResponse, refresh } = await redeemOffer();
        const refreshToken = accessTokenResponse.refresh_token as string;
        expect(refreshToken.split(".")).toHaveLength(1);

        await applyClaimsRetention(sessionId);

        const response = await refresh(refreshToken).expect(400);
        expect(response.body.error).toBe("invalid_grant");
    });

    test("revoking the credentials of a session stops its opaque refresh token", async () => {
        await configure("session");
        const { sessionId, accessTokenResponse, issue, refresh } =
            await redeemOffer();
        const refreshToken = accessTokenResponse.refresh_token as string;
        expect(refreshToken.split(".")).toHaveLength(1);
        await issue(accessTokenResponse.access_token);
        // A refresh renews the credentials while they are valid.
        const renewed = await refresh(refreshToken).expect(200);
        await issue(renewed.body.access_token);

        await api()
            .post("/session/revoke", { sessionId, status: 1 })
            .expect(204);

        const response = await refresh(refreshToken).expect(400);
        expect(response.body).toMatchObject({
            error: "invalid_grant",
            error_description:
                "The credentials of this refresh_token were revoked",
        });
        // The access token the wallet still holds gets no credential either.
        await expect(issue(renewed.body.access_token)).rejects.toMatchObject({
            response: {
                credentialErrorResponseResult: {
                    data: {
                        error: "credential_request_denied",
                        error_description:
                            "The credentials of this session were revoked",
                    },
                },
            },
        });
    });

    test("an opaque refresh token of another session keeps working after a revocation", async () => {
        await configure("session");
        const revoked = await redeemOffer();
        await revoked.issue(revoked.accessTokenResponse.access_token);
        const other = await redeemOffer();
        await other.issue(other.accessTokenResponse.access_token);

        await api()
            .post("/session/revoke", {
                sessionId: revoked.sessionId,
                status: 1,
            })
            .expect(204);

        const response = await other
            .refresh(other.accessTokenResponse.refresh_token as string)
            .expect(200);
        expect(response.body.access_token).toEqual(expect.any(String));
    });

    test("sealed refresh tokens stop working when the setting is turned off", async () => {
        await configure("token");
        const { accessTokenResponse, refresh } = await redeemOffer();

        await configure("session");

        const response = await refresh(
            accessTokenResponse.refresh_token as string,
        ).expect(400);
        expect(response.body.error).toBe("invalid_grant");
    });

    test("revoking the credentials of the grant stops it", async () => {
        await configure("token");
        const { sessionId, accessTokenResponse, issue, refresh } =
            await redeemOffer();
        const refreshToken = accessTokenResponse.refresh_token as string;
        await issue(accessTokenResponse.access_token);
        await refresh(refreshToken).expect(200);

        await api()
            .post("/session/revoke", { sessionId, status: 1 })
            .expect(204);

        const response = await refresh(refreshToken).expect(400);
        expect(response.body.error).toBe("invalid_grant");
    });

    test("revoking the credentials of a renewal stops the grant", async () => {
        await configure("token");
        const { accessTokenResponse, issue, refresh } = await redeemOffer();
        const refreshToken = accessTokenResponse.refresh_token as string;
        await issue(accessTokenResponse.access_token);
        const renewed = await refresh(refreshToken).expect(200);
        await issue(renewed.body.access_token);
        // The access token's subject is the renewal session.
        const renewalId = JSON.parse(
            Buffer.from(
                (renewed.body.access_token as string).split(".")[1],
                "base64url",
            ).toString(),
        ).sub as string;

        await api()
            .post("/session/revoke", { sessionId: renewalId, status: 1 })
            .expect(204);

        const response = await refresh(refreshToken).expect(400);
        expect(response.body.error).toBe("invalid_grant");
        // The first session issues nothing more either: the status of the
        // whole grant counts, not only that of its own credentials.
        await expect(
            issue(accessTokenResponse.access_token),
        ).rejects.toMatchObject({
            response: {
                credentialErrorResponseResult: {
                    data: {
                        error: "credential_request_denied",
                        error_description:
                            "The credentials of this session were revoked",
                    },
                },
            },
        });
    });

    test("revoking by reference stops the grants of the reference", async () => {
        await configure("token");
        const { accessTokenResponse, issue, refresh } =
            await redeemOffer("order-sealed-7");
        const refreshToken = accessTokenResponse.refresh_token as string;
        await issue(accessTokenResponse.access_token);
        const renewed = await refresh(refreshToken).expect(200);
        // The renewal's credentials carry the reference too.
        await issue(renewed.body.access_token);

        await api()
            .post("/session/revoke-by-reference", {
                reference: "order-sealed-7",
                status: 1,
            })
            .expect(200);

        const response = await refresh(refreshToken).expect(400);
        expect(response.body.error).toBe("invalid_grant");
    });

    test("stopping the grant of a session refuses its refresh token and keeps the credentials", async () => {
        await configure("token");
        const { sessionId, accessTokenResponse, issue, refresh } =
            await redeemOffer();
        const refreshToken = accessTokenResponse.refresh_token as string;
        await issue(accessTokenResponse.access_token);
        await applyClaimsRetention(sessionId);
        const renewed = await refresh(refreshToken).expect(200);
        await issue(renewed.body.access_token);

        // Any session of the grant names it, also the first one, in any
        // spelling of its ID.
        await api()
            .post(`/session/${sessionId.toUpperCase()}/revoke-refresh`, {})
            .expect(204);
        await api()
            .post(`/session/${sessionId}/revoke-refresh`, {})
            .expect(204);

        const recorded = await app
            .get(AuditLogService)
            .listByTenant(
                "root",
                { actionType: ["refresh_grant_revoked"] },
                10,
            );
        expect(recorded.map((entry) => entry.after?.sessionId)).toEqual([
            sessionId,
        ]);

        const response = await refresh(refreshToken).expect(400);
        expect(response.body.error).toBe("invalid_grant");
        const statuses = (
            await request(app.getHttpServer())
                .get(`/session/${sessionId}/credential-status`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200)
        ).body as Array<{ status: number }>;
        expect(statuses.map((entry) => entry.status)).toEqual([0]);
    });

    test("a session without a sealed grant has none to stop", async () => {
        await configure("session");
        const { sessionId } = await redeemOffer();

        const withoutGrant = await api().post(
            `/session/${sessionId}/revoke-refresh`,
            {},
        );
        expect(withoutGrant.status).toBe(409);
        const unknown = await api().post(
            "/session/00000000-0000-4000-8000-000000000000/revoke-refresh",
            {},
        );
        expect(unknown.status).toBe(404);
    });

    test("a changed sealed refresh token is refused", async () => {
        await configure("token");
        const { accessTokenResponse, refresh } = await redeemOffer();
        const parts = (accessTokenResponse.refresh_token as string).split(".");
        const ciphertext = Buffer.from(parts[3], "base64url");
        ciphertext[0] ^= 1;
        parts[3] = ciphertext.toString("base64url");

        const response = await refresh(parts.join(".")).expect(400);
        expect(response.body.error).toBe("invalid_grant");
    });
});
