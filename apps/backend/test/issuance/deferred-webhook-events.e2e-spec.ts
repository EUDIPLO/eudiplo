import { INestApplication } from "@nestjs/common";
import { getRepositoryToken } from "@nestjs/typeorm";
import { clientAuthenticationAnonymous } from "@openid4vc/oauth2";
import {
    type IssuerMetadataResult,
    Openid4vciClient,
} from "@openid4vc/openid4vci";
import { Jwk, type JwsSignerJwk } from "@owf/jose";
import { exportJWK, generateKeyPair } from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import type { Repository } from "typeorm";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { CredentialConfig } from "../../src/issuer/configuration/credentials/entities/credential.entity.js";
import { SessionStore } from "../../src/session/application/session-store.js";
import {
    callbacks,
    getSignJwsCallback,
    setupIssuanceTestApp,
} from "../utils.js";

setGlobalDispatcher(new Agent({ connect: { rejectUnauthorized: false } }));

const receiver = "http://localhost:8791";
const DEFERRED_EVENTS = [
    "deferred.pending",
    "deferred.completed",
    "deferred.failed",
    "deferred.approved",
    "deferred.rejected",
    "deferred.delivered",
];

interface DeferredRequest {
    session: string;
    transactionId: string;
    accessToken: string;
    issuerMetadata: IssuerMetadataResult;
}

/**
 * Issue #1765, item 4 (PRO-8): every deferral, whatever its cause, tells the
 * subscribed webhook the `transaction_id` through `deferred.pending`, and the
 * transaction's later changes through the other `deferred.*` events.
 */
describe("Issuance - deferred transaction webhook events", () => {
    let app: INestApplication<App>;
    let adminToken: string;
    let walletClientId: string;
    let credentialConfigs: Repository<CredentialConfig>;
    let tenantId: string;
    const approvalConfig = `citizen-approval-events-${Date.now()}`;

    const as = (token: string) => ({
        get: (path: string) =>
            request(app.getHttpServer())
                .get(path)
                .trustLocalhost()
                .set("Authorization", `Bearer ${token}`),
        post: (path: string, body: object = {}) =>
            request(app.getHttpServer())
                .post(path)
                .trustLocalhost()
                .set("Authorization", `Bearer ${token}`)
                .send(body),
    });

    /** The stored events of the webhook endpoint for the session. */
    async function eventsOf(endpoint: string, session: string) {
        const page = await as(adminToken)
            .get(`/webhook-events?webhookEndpointId=${endpoint}&limit=500`)
            .expect(200);
        return (page.body.events as { session: string; body: any }[])
            .filter((event) => event.session === session)
            .map((event) => event.body);
    }

    async function requestCredential(
        configId: string,
        offer: Record<string, unknown>,
        beforeWallet?: (session: string) => Promise<void>,
    ): Promise<DeferredRequest> {
        const created = await as(adminToken)
            .post("/issuer/offer", {
                flow: "pre_authorized_code",
                response_type: "uri",
                credentialConfigurationIds: [configId],
                ...offer,
            })
            .expect(201);
        await beforeWallet?.(created.body.session);
        const holder = await generateKeyPair("ES256", { extractable: true });
        const privateJwk = await exportJWK(holder.privateKey);
        const publicJwk = await exportJWK(holder.publicKey);
        const client = new Openid4vciClient({
            callbacks: {
                ...callbacks,
                clientAuthentication: clientAuthenticationAnonymous(),
                signJws: getSignJwsCallback([privateJwk as Jwk]),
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
            signer: { method: "jwk", alg: "ES256", publicJwk } as JwsSignerJwk,
            clientId: walletClientId,
            issuedAt: new Date(),
            credentialConfigurationId: configId,
            nonce: nonce.c_nonce,
        });
        const response = await client.retrieveCredentials({
            accessToken: accessTokenResponse.access_token,
            credentialConfigurationId: configId,
            issuerMetadata,
            proofs: { jwt: [jwt] },
        });
        const transactionId = response.credentialResponse.transaction_id;
        expect(transactionId).toBeDefined();
        return {
            session: created.body.session,
            transactionId: transactionId!,
            accessToken: accessTokenResponse.access_token,
            issuerMetadata,
        };
    }

    async function poll(deferred: DeferredRequest) {
        const path = new URL(
            deferred.issuerMetadata.credentialIssuer
                .deferred_credential_endpoint!,
        ).pathname;
        return request(app.getHttpServer())
            .post(path)
            .trustLocalhost()
            .set("Authorization", `Bearer ${deferred.accessToken}`)
            .send({ transaction_id: deferred.transactionId });
    }

    /** The `deferred.pending` body every cause produces. */
    const pendingBody = (
        deferred: DeferredRequest,
        configId: string,
        cause: string,
        reference: string,
    ) => ({
        event_id: expect.any(String),
        sequence: expect.any(Number),
        occurredAt: expect.any(String),
        type: "deferred.pending",
        status: "pending",
        transaction_id: deferred.transactionId,
        session: deferred.session,
        reference,
        credentialConfigurationId: configId,
        cause,
        interval: expect.any(Number),
        expiresAt: expect.any(String),
        changedAt: expect.any(String),
    });

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp({
            extraRoles: [Role.IssuanceApprove],
        });
        app = ctx.app;
        adminToken = ctx.authToken;
        walletClientId = ctx.clientId;
        credentialConfigs = app.get<Repository<CredentialConfig>>(
            getRepositoryToken(CredentialConfig),
        );
        ({ tenantId } = await credentialConfigs.findOneByOrFail({
            id: "citizen",
        }));

        await as(adminToken)
            .post("/issuer/webhook-endpoints", {
                id: "deferred-events",
                name: "Deferred events",
                url: `${receiver}/deferred`,
                auth: { type: "none" },
                events: DEFERRED_EVENTS,
            })
            .expect(201);
        // An endpoint that does not subscribe to the deferred events.
        await as(adminToken)
            .post("/issuer/webhook-endpoints", {
                id: "notifications-only",
                name: "Notifications only",
                url: `${receiver}/notifications`,
                auth: { type: "none" },
            })
            .expect(201);

        const citizen = (
            await as(adminToken).get("/issuer/credentials/citizen").expect(200)
        ).body;
        await as(adminToken)
            .post("/issuer/credentials", {
                id: approvalConfig,
                config: citizen.config,
                fields: citizen.fields,
                vct: citizen.vct,
                keyBinding: true,
                approval: {},
                webhookEndpointId: "deferred-events",
            })
            .expect(201);
    });

    afterEach(async () => {
        nock.cleanAll();
        await credentialConfigs.update(
            { tenantId, id: "citizen" },
            { subjectBinding: null, webhookEndpointId: null },
        );
    });

    afterAll(async () => {
        await app?.close();
    });

    test("deferral by the claims source: pending, completed and delivered, each once", async () => {
        nock(receiver).persist().post(/.*/).reply(200);
        nock("http://localhost:8787")
            .post("/deferred-events")
            .reply(200, { deferred: true, interval: 3 });

        const deferred = await requestCredential("citizen", {
            reference: "order-provider",
            webhookEndpointId: "deferred-events",
            credentialClaims: {
                citizen: {
                    type: "webhook",
                    webhook: {
                        url: "http://localhost:8787/deferred-events",
                        auth: { type: "none" },
                    },
                },
            },
        });

        // Stored before the wallet received the transaction_id.
        expect(await eventsOf("deferred-events", deferred.session)).toEqual([
            {
                ...pendingBody(
                    deferred,
                    "citizen",
                    "claims_source",
                    "order-provider",
                ),
                interval: 3,
            },
        ]);

        await as(adminToken)
            .post(`/issuer/deferred/${deferred.transactionId}/complete`, {
                claims: { town: "Berlin" },
            })
            .expect(200);
        expect((await poll(deferred)).status).toBe(200);

        const events = await eventsOf("deferred-events", deferred.session);
        expect(events.map((event) => event.type)).toEqual([
            "deferred.pending",
            "deferred.completed",
            "deferred.delivered",
        ]);
        expect(events[1]).toMatchObject({
            status: "ready",
            transaction_id: deferred.transactionId,
        });
        expect(events[2]).toMatchObject({
            status: "retrieved",
            transaction_id: deferred.transactionId,
        });
        // No claim values in any body.
        expect(JSON.stringify(events)).not.toContain("Berlin");
    });

    test("deferral by the subject-binding check goes to the configuration's endpoint, not the offer's", async () => {
        nock(receiver).persist().post(/.*/).reply(200);
        await credentialConfigs.update(
            { tenantId, id: "citizen" },
            {
                webhookEndpointId: "deferred-events",
                subjectBinding: {
                    credentialQueryId: "pid",
                    onMismatch: "defer",
                    fields: [
                        {
                            presented: ["address", "locality"],
                            source: ["town"],
                        },
                    ],
                },
            },
        );
        const deferred = await requestCredential(
            "citizen",
            {
                reference: "order-binding",
                webhookEndpointId: "notifications-only",
                credentialClaims: {
                    citizen: {
                        type: "webhook",
                        webhook: {
                            url: "http://localhost:8787/binding-events",
                            auth: { type: "none" },
                        },
                    },
                },
            },
            // The claims source answers with claims that do not match the
            // PID presented before issuance.
            async (session) => {
                nock("http://localhost:8787")
                    .post("/binding-events")
                    .reply(200, { session, citizen: { town: "Berlin" } });
                await app.get(SessionStore).updateForTenant(tenantId, session, {
                    credentials: [
                        {
                            id: "pid",
                            values: [{ address: { locality: "München" } }],
                        },
                    ] as any,
                });
            },
        );

        expect(await eventsOf("deferred-events", deferred.session)).toEqual([
            pendingBody(
                deferred,
                "citizen",
                "subject_binding",
                "order-binding",
            ),
        ]);
        expect(await eventsOf("notifications-only", deferred.session)).toEqual(
            [],
        );

        await as(adminToken)
            .post(`/issuer/deferred/${deferred.transactionId}/reject`, {
                reason: "subject_mismatch",
                text: "not sent to the webhook",
            })
            .expect(200);
        const events = await eventsOf("deferred-events", deferred.session);
        expect(events.map((event) => event.type)).toEqual([
            "deferred.pending",
            "deferred.rejected",
        ]);
        expect(events[1]).toMatchObject({
            status: "rejected",
            reason: "subject_mismatch",
        });
        expect(JSON.stringify(events)).not.toContain("not sent");
    });

    test("deferral for approval: pending, then completed and approved, each once", async () => {
        nock(receiver).persist().post(/.*/).reply(200);
        const deferred = await requestCredential(approvalConfig, {
            reference: "order-approval",
            credentialClaims: {
                [approvalConfig]: {
                    type: "inline",
                    claims: { town: "Hamburg" },
                },
            },
        });

        expect(await eventsOf("deferred-events", deferred.session)).toEqual([
            pendingBody(deferred, approvalConfig, "approval", "order-approval"),
        ]);

        const detail = await as(adminToken)
            .get(`/issuer/deferred/${deferred.transactionId}`)
            .expect(200);
        await as(adminToken)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest: detail.body.datasetDigest,
            })
            .expect(200);

        const events = await eventsOf("deferred-events", deferred.session);
        expect(events.map((event) => event.type)).toEqual([
            "deferred.pending",
            "deferred.completed",
            "deferred.approved",
        ]);
        expect(events[2]).toMatchObject({
            status: "ready",
            approvalsGiven: 1,
            approvalsRequired: 1,
        });
        expect(JSON.stringify(events)).not.toContain("Hamburg");
    });

    test("an operator's failure sends deferred.failed once, with its reason", async () => {
        nock(receiver).persist().post(/.*/).reply(200);
        nock("http://localhost:8787")
            .post("/failing")
            .reply(200, { deferred: true });
        const deferred = await requestCredential("citizen", {
            webhookEndpointId: "deferred-events",
            credentialClaims: {
                citizen: {
                    type: "webhook",
                    webhook: {
                        url: "http://localhost:8787/failing",
                        auth: { type: "none" },
                    },
                },
            },
        });
        await as(adminToken)
            .post(`/issuer/deferred/${deferred.transactionId}/fail`, {
                error: 'Document "check"\nfailed',
            })
            .expect(200);

        const events = await eventsOf("deferred-events", deferred.session);
        expect(events.map((event) => event.type)).toEqual([
            "deferred.pending",
            "deferred.failed",
        ]);
        expect(events[1]).toMatchObject({
            status: "failed",
            transaction_id: deferred.transactionId,
            // As it was sent, unlike the error_description of the wallet.
            reason: 'Document "check"\nfailed',
        });
    });

    test("a webhook that does not list the deferred events gets none", async () => {
        nock(receiver).persist().post(/.*/).reply(200);
        nock("http://localhost:8787")
            .post("/unsubscribed")
            .reply(200, { deferred: true });
        const deferred = await requestCredential("citizen", {
            webhookEndpointId: "notifications-only",
            credentialClaims: {
                citizen: {
                    type: "webhook",
                    webhook: {
                        url: "http://localhost:8787/unsubscribed",
                        auth: { type: "none" },
                    },
                },
            },
        });
        expect(await eventsOf("notifications-only", deferred.session)).toEqual(
            [],
        );
    });
});
