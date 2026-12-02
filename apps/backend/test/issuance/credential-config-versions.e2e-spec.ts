import "reflect-metadata";
import { createHash } from "node:crypto";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import type { INestApplication } from "@nestjs/common";
import { clientAuthenticationAnonymous } from "@openid4vc/oauth2";
import {
    type IssuerMetadataResult,
    Openid4vciClient,
} from "@openid4vc/openid4vci";
import type { Jwk, JwsSignerJwk } from "@owf/jose";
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
    setupIssuanceTestApp,
} from "../utils.js";
import { createCredentialConfigCopy } from "../utils-ec.js";

setGlobalDispatcher(new Agent({ connect: { rejectUnauthorized: false } }));

/** Unique per run: the E2E database outlives a run. */
const suffix = Date.now().toString(36);
const configId = `versioned-pid-${suffix}`;
const deferredId = `versioned-citizen-${suffix}`;
/** Signs the copies of the fixtures; the test tenant has it. */
const keyChainId = "c3f24b6e-9b71-4b62-8d37-5f1a2c9e47ad";

// The tests build on each other and run in order.
describe("Credential configuration versions and disabled flag (e2e)", () => {
    let app: INestApplication<App>;
    let ctx: IssuanceTestContext;
    const cleanup: (() => Promise<void>)[] = [];

    const auth = (test: request.Test) =>
        test.trustLocalhost().set("Authorization", `Bearer ${ctx.authToken}`);
    const api = {
        get: (path: string) => auth(request(app.getHttpServer()).get(path)),
        post: (path: string, body: object) =>
            auth(request(app.getHttpServer()).post(path)).send(body),
        patch: (path: string, body: object) =>
            auth(request(app.getHttpServer()).patch(path)).send(body),
    };

    const offer = (id: string, extra: object = {}) =>
        api.post("/issuer/offer", {
            response_type: "uri",
            credentialConfigurationIds: [id],
            flow: "pre_authorized_code",
            ...extra,
        });

    const publishedIds = async () =>
        Object.keys(
            (
                await request(app.getHttpServer())
                    .get("/.well-known/openid-credential-issuer/issuers/root")
                    .trustLocalhost()
                    .set("Accept", "application/json")
                    .expect(200)
            ).body.credential_configurations_supported,
        );

    /**
     * A wallet that resolved the offer and the issuer metadata; it redeems
     * the offer and requests credentials in separate steps.
     */
    async function startWallet(offerUri: string) {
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
        const credentialOffer = await client.resolveCredentialOffer(offerUri);
        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );
        return {
            issuerMetadata,
            token: async () =>
                (
                    await client.retrievePreAuthorizedCodeAccessTokenFromOffer({
                        credentialOffer,
                        issuerMetadata,
                    })
                ).accessTokenResponse,
            credential: async (accessToken: string, id: string) => {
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
                    credentialConfigurationId: id,
                    nonce: nonce.c_nonce,
                });
                return (
                    await client.retrieveCredentials({
                        accessToken,
                        credentialConfigurationId: id,
                        issuerMetadata,
                        proofs: { jwt: [jwt] },
                    })
                ).credentialResponse;
            },
        };
    }

    /** Redeems an offer and requests the credential with one key proof. */
    async function redeem(offerUri: string, id: string) {
        const wallet = await startWallet(offerUri);
        const accessTokenResponse = await wallet.token();
        const credentialResponse = await wallet.credential(
            accessTokenResponse.access_token,
            id,
        );
        return {
            credentialResponse,
            accessTokenResponse,
            issuerMetadata: wallet.issuerMetadata,
        };
    }

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp({
            extraRoles: [Role.AuditRead, Role.TenantAdmin],
            exceptionFilter: true,
        });
        app = ctx.app;
    });

    afterEach(() => {
        nock.cleanAll();
    });

    afterAll(async () => {
        for (const remove of cleanup) await remove();
        await app?.close();
    });

    test("stores a new version for each change of issued content, not for description or disabled", async () => {
        cleanup.push(
            await createCredentialConfigCopy(app, ctx.authToken, "pid-no-key", {
                id: configId,
                keyChainId,
            }),
        );
        await api
            .get(`/issuer/credentials/${configId}`)
            .expect(200)
            .expect((res) => {
                expect(res.body.version).toBe(1);
                expect(res.body.disabled).toBe(false);
            });

        // A version sent in the body is ignored: it is instance state.
        await api
            .patch(`/issuer/credentials/${configId}`, {
                description: "Only for operators",
                version: 42,
            })
            .expect(200)
            .expect((res) => expect(res.body.version).toBe(1));
        await api
            .patch(`/issuer/credentials/${configId}`, { lifeTime: 3600 })
            .expect(200)
            .expect((res) => expect(res.body.version).toBe(2));
        // Setting the same value again is no change.
        await api
            .patch(`/issuer/credentials/${configId}`, { lifeTime: 3600 })
            .expect(200)
            .expect((res) => expect(res.body.version).toBe(2));

        const versions = (
            await api
                .get(`/issuer/credentials/${configId}/versions`)
                .expect(200)
        ).body as { version: number; content: Record<string, unknown> }[];
        expect(versions.map((entry) => entry.version)).toEqual([1, 2]);
        expect(versions[0].content.lifeTime).toBe(604800);
        expect(versions[1].content.lifeTime).toBe(3600);
        expect(versions[1].content).not.toHaveProperty("description");
        await api
            .get(`/issuer/credentials/${configId}/versions/2`)
            .expect(200)
            .expect((res) => expect(res.body.content.lifeTime).toBe(3600));
        await api.get(`/issuer/credentials/${configId}/versions/3`).expect(404);
        await api
            .get(`/issuer/credentials/${configId}/versions/abc`)
            .expect(400);
        await api.get("/issuer/credentials/never-existed/versions").expect(404);
    });

    /** Imports one CredentialConfig document as a bundle (upsert). */
    async function importDocument(source: {
        $schema: string;
        metadata: { generation: number };
        spec: Record<string, unknown>;
    }) {
        // The generation of the stored configuration, which an import of
        // an unmanaged resource has to name.
        const generation: number = (
            await api
                .get(
                    `/config-bundles/resources/CredentialConfig/${configId}/document`,
                )
                .expect(200)
        ).body.metadata.generation;
        const document = { ...source, metadata: { generation } };
        const bundle = {
            manifest: {
                format: "eudiplo.config-bundle",
                formatVersion: 2,
                sourceVersion: "e2e",
                exportedAt: new Date(0).toISOString(),
                tenant: "e2e",
                resources: [
                    {
                        kind: "CredentialConfig",
                        id: configId,
                        $schema: document.$schema,
                        path: `issuance/credentials/${configId}.json`,
                        sha256: createHash("sha256")
                            .update(JSON.stringify(document))
                            .digest("hex"),
                        ownership: "unmanaged",
                        generation: document.metadata.generation,
                    },
                ],
                assets: [],
                requirements: [],
                warnings: [],
            },
            documents: [document],
            assets: [],
        };
        const plan = (
            await api
                .post("/config-bundles/plan?mode=upsert", bundle)
                .expect(201)
        ).body as { applicable: boolean; planFingerprint: string };
        expect(plan.applicable).toBe(true);
        await api
            .post(
                `/config-bundles/import?mode=upsert&planFingerprint=${plan.planFingerprint}`,
                bundle,
            )
            .expect(201);
    }

    test("exports disabled without the version, and a re-import keeps the version unless content changed", async () => {
        await api
            .patch(`/issuer/credentials/${configId}`, { disabled: true })
            .expect(200);
        const exported = (
            await api
                .get(
                    `/config-bundles/resources/CredentialConfig/${configId}/document`,
                )
                .expect(200)
        ).body;
        expect(exported.$schema).toBe(schemaUrl("CredentialConfig", 10));
        expect(exported.spec.disabled).toBe(true);
        expect(exported.spec).not.toHaveProperty("version");

        // The exported document stored again is no change.
        await importDocument(exported);
        await api
            .get(`/issuer/credentials/${configId}`)
            .expect(200)
            .expect((res) => {
                expect(res.body.version).toBe(2);
                expect(res.body.disabled).toBe(true);
            });

        // Without disabled, the stored state is kept, as for every optional
        // field; disabled: false enables it, still without a new version.
        const { disabled: _disabled, ...withoutFlag } = exported.spec;
        await importDocument({ ...exported, spec: withoutFlag });
        await api
            .get(`/issuer/credentials/${configId}`)
            .expect(200)
            .expect((res) => expect(res.body.disabled).toBe(true));
        await importDocument({
            ...exported,
            spec: { ...exported.spec, disabled: false },
        });
        await api
            .get(`/issuer/credentials/${configId}`)
            .expect(200)
            .expect((res) => {
                expect(res.body.version).toBe(2);
                expect(res.body.disabled).toBe(false);
            });
        await api
            .get(`/issuer/credentials/${configId}/versions`)
            .expect(200)
            .expect((res) => expect(res.body).toHaveLength(2));
        // The import made the configuration file-managed; the API changes
        // of the next tests need it detached.
        await api
            .post(
                `/config-bundles/resources/CredentialConfig/${configId}/detach`,
                {},
            )
            .expect((res) => expect([200, 201]).toContain(res.status));
    });

    let sessionId: string;
    let refreshToken: string;
    let tokenEndpoint: string;

    test("records the version on the session and in credential.prepared", async () => {
        const created = await offer(configId).expect(201);
        sessionId = created.body.session;
        const { credentialResponse, accessTokenResponse, issuerMetadata } =
            await redeem(created.body.uri, configId);
        expect(credentialResponse.credentials).toHaveLength(1);
        refreshToken = accessTokenResponse.refresh_token!;
        expect(refreshToken).toBeDefined();
        tokenEndpoint = new URL(
            issuerMetadata.authorizationServers?.[0]?.token_endpoint as string,
        ).pathname;

        await api
            .get(`/session/${sessionId}`)
            .expect(200)
            .expect((res) =>
                expect(res.body.credentialConfigVersions).toEqual([
                    { credentialConfigurationId: configId, version: 2 },
                ]),
            );
        const events = (
            await api.get(`/events?sessionId=${sessionId}`).expect(200)
        ).body as { type: string; details: Record<string, unknown> }[];
        expect(
            events.find((event) => event.type === "offer.created")?.details
                .credentialConfigVersions,
        ).toEqual([{ credentialConfigurationId: configId, version: 2 }]);
        expect(
            events.find((event) => event.type === "credential.prepared")
                ?.details.configurationVersion,
        ).toBe(2);
    });

    test("a disabled configuration refuses offers and refresh, leaves the metadata, and its issued credentials can still be revoked", async () => {
        expect(await publishedIds()).toContain(configId);
        // Offers of before the configuration was disabled: one the wallet
        // resolved but did not redeem, one it never fetched, and one it
        // redeemed.
        const resolved = await startWallet(
            (await offer(configId).expect(201)).body.uri,
        );
        const unseen: string = (await offer(configId).expect(201)).body.uri;
        const authorized = await startWallet(
            (await offer(configId).expect(201)).body.uri,
        );
        const accessToken = (await authorized.token()).access_token;

        await api
            .patch(`/issuer/credentials/${configId}`, { disabled: true })
            .expect(200)
            .expect((res) => {
                expect(res.body.disabled).toBe(true);
                expect(res.body.version).toBe(2);
            });

        expect(await publishedIds()).not.toContain(configId);
        await offer(configId)
            .expect(400)
            .expect((res) =>
                expect(res.body.message).toBe(
                    `Credential configuration '${configId}' is disabled and cannot be offered`,
                ),
            );

        // An offer may only name configurations the metadata lists
        // (OID4VCI 1.0 Section 4.1.1): it is no longer fetched or redeemed.
        await expect(startWallet(unseen)).rejects.toThrow(/404/);
        await expect(resolved.token()).rejects.toThrow();
        // A wallet that holds an access token still gets its credential.
        expect(
            (await authorized.credential(accessToken, configId)).credentials,
        ).toHaveLength(1);

        const refreshed = await request(app.getHttpServer())
            .post(tokenEndpoint)
            .trustLocalhost()
            .type("form")
            .send({ grant_type: "refresh_token", refresh_token: refreshToken })
            .expect(400);
        expect(refreshed.body.error).toBe("invalid_grant");
        expect(refreshed.body.error_description).toContain(configId);

        // Status changes of credentials already issued keep working.
        await api.post("/session/revoke", { sessionId, status: 1 }).expect(204);
        await api
            .get(`/session/${sessionId}/credential-status`)
            .expect(200)
            .expect((res) =>
                expect(res.body).toEqual([
                    expect.objectContaining({ status: 1 }),
                ]),
            );

        // Enabled again, it is offered and published again.
        await api
            .patch(`/issuer/credentials/${configId}`, { disabled: false })
            .expect(200);
        expect(await publishedIds()).toContain(configId);
        await offer(configId).expect(201);
    });

    test("a deferred transaction of a configuration disabled meanwhile still completes", async () => {
        cleanup.push(
            await createCredentialConfigCopy(app, ctx.authToken, "citizen", {
                id: deferredId,
                keyChainId,
            }),
        );
        nock("http://localhost:8787")
            .post("/deferred-versions", () => true)
            .reply(200, { deferred: true, interval: 1 });
        const created = await offer(deferredId, {
            credentialClaims: {
                [deferredId]: {
                    type: "webhook",
                    webhook: {
                        url: "http://localhost:8787/deferred-versions",
                        auth: { type: "none" },
                    },
                },
            },
        }).expect(201);
        const { credentialResponse, accessTokenResponse, issuerMetadata } =
            await redeem(created.body.uri, deferredId);
        const transactionId = credentialResponse.transaction_id!;
        expect(transactionId).toBeDefined();

        await api
            .patch(`/issuer/credentials/${deferredId}`, { disabled: true })
            .expect(200);
        // A change while disabled is a new version: the deferred credential
        // is issued with the configuration as it is at completion.
        await api
            .patch(`/issuer/credentials/${deferredId}`, { lifeTime: 7200 })
            .expect(200)
            .expect((res) => expect(res.body.version).toBe(2));

        await api
            .post(`/issuer/deferred/${transactionId}/complete`, {
                claims: { town: "Berlin" },
            })
            .expect(200);
        const fetched = await fetchDeferred(
            issuerMetadata,
            accessTokenResponse.access_token,
            transactionId,
        );
        expect(fetched.status).toBe(200);
        expect(fetched.body.credentials).toHaveLength(1);
        await api
            .get(`/session/${created.body.session}`)
            .expect(200)
            .expect((res) =>
                expect(res.body.credentialConfigVersions).toEqual([
                    { credentialConfigurationId: deferredId, version: 2 },
                ]),
            );
    });

    test("keeps the versions of a deleted configuration and continues them when the ID is created again", async () => {
        const removeDeferred = cleanup.pop()!;
        await removeDeferred();
        await api
            .get(`/issuer/credentials/${deferredId}/versions`)
            .expect(200)
            .expect((res) =>
                expect(
                    res.body.map((entry: { version: number }) => entry.version),
                ).toEqual([1, 2]),
            );
        cleanup.push(
            await createCredentialConfigCopy(app, ctx.authToken, "citizen", {
                id: deferredId,
                keyChainId,
            }),
        );
        await api
            .get(`/issuer/credentials/${deferredId}`)
            .expect(200)
            .expect((res) => expect(res.body.version).toBe(3));
    });

    async function fetchDeferred(
        issuerMetadata: IssuerMetadataResult,
        accessToken: string,
        transactionId: string,
    ) {
        const endpoint =
            issuerMetadata.credentialIssuer.deferred_credential_endpoint!;
        return request(app.getHttpServer())
            .post(new URL(endpoint).pathname)
            .trustLocalhost()
            .set("Authorization", `Bearer ${accessToken}`)
            .send({ transaction_id: transactionId });
    }
});
