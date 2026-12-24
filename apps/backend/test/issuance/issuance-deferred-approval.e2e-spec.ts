import { INestApplication } from "@nestjs/common";
import { clientAuthenticationAnonymous } from "@openid4vc/oauth2";
import {
    type IssuerMetadataResult,
    Openid4vciClient,
} from "@openid4vc/openid4vci";
import { digest } from "@owf/crypto";
import { Jwk, type JwsSignerJwk } from "@owf/jose";
import { SdJwtVcInstance } from "@sd-jwt/sd-jwt-vc";
import { exportJWK, generateKeyPair } from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { DEFERRED_TRANSACTION_REPOSITORY } from "../../src/issuer/issuance/oid4vci/ports/deferred-transaction.repository.js";
import {
    callbacks,
    clientToken,
    getSignJwsCallback,
    setupIssuanceTestApp,
} from "../utils.js";

setGlobalDispatcher(
    new Agent({
        connect: {
            rejectUnauthorized: false,
        },
    }),
);

interface DeferredRequest {
    transactionId: string;
    accessToken: string;
    issuerMetadata: IssuerMetadataResult;
}

/**
 * Deferred issuance with approval (#1748): a credential configuration with
 * `approval` defers every credential until people with `issuance:approve`
 * approve the dataset they reviewed, named by its digest.
 */
describe("Issuance - deferred issuance with approval", () => {
    let app: INestApplication<App>;
    let adminToken: string;
    let walletClientId: string;
    let offerOnly: string;
    let approverA: string;
    let approverB: string;
    const single = `citizen-approval-${Date.now()}`;
    const fourEyes = `citizen-four-eyes-${Date.now()}`;
    const webhookDeferred = `citizen-approval-webhook-${Date.now()}`;

    const sdjwt = new SdJwtVcInstance({ hasher: digest, hashAlg: "sha-256" });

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

    /** Offers `configId` and requests its credential as a wallet. */
    async function requestCredential(
        configId: string,
        claims: Record<string, unknown> | "webhook" | "defaults",
    ): Promise<DeferredRequest> {
        const offer = await as(adminToken)
            .post("/issuer/offer", {
                flow: "pre_authorized_code",
                response_type: "uri",
                credentialConfigurationIds: [configId],
                credentialClaims:
                    claims === "defaults"
                        ? undefined
                        : {
                              [configId]:
                                  claims === "webhook"
                                      ? {
                                            type: "webhook",
                                            webhook: {
                                                url: "http://localhost:8787/deferred-approval",
                                                auth: { type: "none" },
                                            },
                                        }
                                      : { type: "inline", claims },
                          },
            })
            .expect(201);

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
        const nonce = await client.requestNonce({ issuerMetadata });
        const { jwt } = await client.createCredentialRequestJwtProof({
            issuerMetadata,
            signer: {
                method: "jwk",
                alg: "ES256",
                publicJwk,
            } as JwsSignerJwk,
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
        expect(response.credentialResponse.credential).toBeUndefined();
        const transactionId = response.credentialResponse.transaction_id;
        expect(transactionId).toBeDefined();
        return {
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

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp({
            extraRoles: [Role.TenantAdmin],
        });
        app = ctx.app;
        adminToken = ctx.authToken;
        walletClientId = ctx.clientId;

        const citizen = (
            await as(adminToken).get("/issuer/credentials/citizen").expect(200)
        ).body;
        for (const [id, approval] of [
            [single, {}],
            [fourEyes, { fourEyes: true }],
            [webhookDeferred, {}],
        ] as const) {
            await as(adminToken)
                .post("/issuer/credentials", {
                    id,
                    config: citizen.config,
                    fields: citizen.fields,
                    vct: citizen.vct,
                    keyBinding: true,
                    approval,
                })
                .expect(201);
        }

        offerOnly = await clientToken(app, adminToken, "offer-only", [
            Role.IssuanceOffer,
        ]);
        approverA = await clientToken(app, adminToken, "approver-a", [
            Role.IssuanceApprove,
        ]);
        approverB = await clientToken(app, adminToken, "approver-b", [
            Role.IssuanceApprove,
        ]);
    });

    afterEach(() => {
        nock.cleanAll();
    });

    afterAll(async () => {
        await app?.close();
    });

    test("lists, filters and approves a pending transaction; issuance:offer alone cannot approve; a stale digest is refused", async () => {
        const deferred = await requestCredential(single, { town: "Berlin" });

        // The wallet waits while the approval is pending.
        const pending = await poll(deferred);
        expect(pending.status).toBe(202);
        expect(pending.body).toMatchObject({
            transaction_id: deferred.transactionId,
        });

        const page = await as(approverA)
            .get(
                `/issuer/deferred?awaitingApproval=true&credentialConfigurationId=${single}`,
            )
            .expect(200);
        expect(page.body.total).toBe(1);
        const listed = page.body.items[0];
        expect(listed).toMatchObject({
            transactionId: deferred.transactionId,
            credentialConfigurationId: single,
            status: "pending",
            awaitingApproval: true,
            approvalsRequired: 1,
            approvals: [],
            checks: { keyProof: "verified" },
        });
        expect(listed.claims).toBeUndefined();
        expect(listed.datasetDigest).toEqual(expect.any(String));

        // Other filters exclude it.
        const other = await as(approverA)
            .get("/issuer/deferred?credentialConfigurationId=unknown")
            .expect(200);
        expect(other.body.total).toBe(0);
        const tooOld = await as(approverA)
            .get(
                `/issuer/deferred?credentialConfigurationId=${single}&minAgeSeconds=3600`,
            )
            .expect(200);
        expect(tooOld.body.total).toBe(0);
        const recent = await as(approverA)
            .get(
                `/issuer/deferred?credentialConfigurationId=${single}&maxAgeSeconds=3600&status=pending`,
            )
            .expect(200);
        expect(recent.body.total).toBe(1);
        await as(approverA)
            .get("/issuer/deferred?awaitingApproval=true&status=ready")
            .expect(400);
        await as(approverA)
            .get("/issuer/deferred?minAgeSeconds=60&maxAgeSeconds=10")
            .expect(400);

        const detail = await as(approverA)
            .get(`/issuer/deferred/${deferred.transactionId}`)
            .expect(200);
        expect(detail.body.claims).toEqual({ town: "Berlin" });

        await as(offerOnly)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest: listed.datasetDigest,
            })
            .expect(403);

        const stale = await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest: "not-the-digest",
            })
            .expect(409);
        expect(stale.body.message).toContain("dataset changed");

        const approved = await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest: listed.datasetDigest,
            })
            .expect(200);
        expect(approved.body.status).toBe("ready");
        expect(approved.body.approvals).toEqual([
            expect.objectContaining({
                approver: "client:approver-a",
                datasetDigest: listed.datasetDigest,
            }),
        ]);

        const delivered = await poll(deferred);
        expect(delivered.status).toBe(200);
        const claims = await sdjwt.getClaims(
            delivered.body.credentials[0].credential as string,
        );
        expect(claims.town).toBe("Berlin");

        const audit = await as(adminToken)
            .get(
                "/admin/audit-logs/search?actionType=deferred_transaction_approved",
            )
            .expect(200);
        expect(audit.body.items).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    actorId: "approver-a",
                    after: expect.objectContaining({
                        transactionId: deferred.transactionId,
                        datasetDigest: listed.datasetDigest,
                    }),
                }),
            ]),
        );

        // The event register records the decision and the issuance, without
        // claim values or the approver.
        const events = await as(adminToken)
            .get(`/events?sessionId=${listed.sessionId}`)
            .expect(200);
        const approvedEvent = events.body.find(
            (event: { type: string }) => event.type === "deferred.approved",
        );
        expect(approvedEvent.details).toEqual({
            transactionId: deferred.transactionId,
            credentialConfigurationId: single,
            // Keyed, unlike the one of the approval API.
            datasetDigest: expect.stringMatching(/^hmac-sha-256:[0-9a-f]{64}$/),
            approvalsGiven: 1,
            approvalsRequired: 1,
        });
        expect(JSON.stringify(events.body)).not.toContain(listed.datasetDigest);
        expect(
            events.body.map((event: { type: string }) => event.type),
        ).toContain("deferred.completed");
        expect(JSON.stringify(events.body)).not.toContain("Berlin");
    });

    test("with four eyes, one approval leaves the transaction pending; neither the same approver nor the offer creator gives the second", async () => {
        const deferred = await requestCredential(fourEyes, { town: "Bonn" });
        const { datasetDigest } = (
            await as(approverA)
                .get(`/issuer/deferred/${deferred.transactionId}`)
                .expect(200)
        ).body;

        const first = await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest,
            })
            .expect(200);
        expect(first.body).toMatchObject({
            status: "pending",
            approvalsRequired: 2,
            awaitingApproval: true,
        });
        expect((await poll(deferred)).status).toBe(202);

        await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest,
            })
            .expect(409);
        // The tenant client created the offer; tenant:admin includes
        // issuance:approve, but not for the second approval.
        const creator = await as(adminToken)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest,
            })
            .expect(409);
        expect(creator.body.message).toContain("created the offer");

        const second = await as(approverB)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest,
            })
            .expect(200);
        expect(second.body.status).toBe("ready");
        expect((await poll(deferred)).status).toBe(200);
    });

    test("a rejection reaches the wallet as credential_request_denied and is recorded with its reason", async () => {
        const deferred = await requestCredential(single, { town: "Köln" });

        await as(offerOnly)
            .post(`/issuer/deferred/${deferred.transactionId}/reject`, {
                reason: "subject_mismatch",
            })
            .expect(403);
        await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/reject`, {
                reason: "not-a-reason",
            })
            .expect(400);

        const rejected = await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/reject`, {
                reason: "subject_mismatch",
                text: "Surname differs from the PID",
            })
            .expect(200);
        expect(rejected.body).toMatchObject({
            status: "rejected",
            rejectionReason: "subject_mismatch",
            rejectionText: "Surname differs from the PID",
            decidedBy: "client:approver-a",
            awaitingApproval: false,
        });

        const denied = await poll(deferred);
        expect(denied.status).toBe(400);
        expect(denied.body.error).toBe("credential_request_denied");
        expect(denied.body.error_description).not.toContain("Surname");

        // Decided transactions are no longer pending.
        await as(approverB)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest: "anything",
            })
            .expect(404);
        const listed = await as(approverA)
            .get(`/issuer/deferred?status=rejected`)
            .expect(200);
        expect(
            listed.body.items.map(
                (item: { transactionId: string }) => item.transactionId,
            ),
        ).toContain(deferred.transactionId);

        const audit = await as(adminToken)
            .get(
                "/admin/audit-logs/search?actionType=deferred_transaction_rejected",
            )
            .expect(200);
        expect(audit.body.items).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    actorId: "approver-a",
                    after: expect.objectContaining({
                        transactionId: deferred.transactionId,
                        reason: "subject_mismatch",
                        text: "Surname differs from the PID",
                    }),
                }),
            ]),
        );

        const events = await as(adminToken)
            .get(`/events?sessionId=${rejected.body.sessionId}`)
            .expect(200);
        const recorded = events.body.find(
            (event: { type: string }) => event.type === "deferred.rejected",
        );
        expect(recorded).toMatchObject({
            outcome: "failure",
            details: {
                transactionId: deferred.transactionId,
                reason: "subject_mismatch",
            },
        });
        expect(JSON.stringify(recorded)).not.toContain("Surname");
    });

    test("claims completed for a transaction deferred by the webhook wait for approval, and new claims need a new approval", async () => {
        nock("http://localhost:8787")
            .post("/deferred-approval", () => true)
            .reply(200, { deferred: true, interval: 1 });
        const deferred = await requestCredential(webhookDeferred, "webhook");

        const waiting = await as(approverA)
            .get(`/issuer/deferred/${deferred.transactionId}`)
            .expect(200);
        expect(waiting.body).toMatchObject({
            awaitingApproval: false,
            datasetDigest: null,
            claims: null,
        });
        await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest: "none",
            })
            .expect(409);

        const completed = await as(offerOnly)
            .post(`/issuer/deferred/${deferred.transactionId}/complete`, {
                claims: { town: "Essen" },
            })
            .expect(200);
        expect(completed.body.status).toBe("pending");
        const first = (
            await as(approverA)
                .get(`/issuer/deferred/${deferred.transactionId}`)
                .expect(200)
        ).body;
        expect(first.awaitingApproval).toBe(true);

        // An end of validity in the past, or one that is no date-time, is a
        // mistake of the caller.
        for (const valid_until of ["2020-01-01T00:00:00Z", "2099-01-01"])
            await as(offerOnly)
                .post(`/issuer/deferred/${deferred.transactionId}/complete`, {
                    claims: { town: "Dortmund" },
                    valid_until,
                })
                .expect(400);

        // Claims changed after review: the reviewed digest is stale.
        const validUntil = new Date(
            (Math.floor(Date.now() / 3_600_000) + 2) * 3_600_000,
        ).toISOString();
        await as(offerOnly)
            .post(`/issuer/deferred/${deferred.transactionId}/complete`, {
                claims: { town: "Dortmund" },
                valid_until: validUntil,
            })
            .expect(200);
        await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest: first.datasetDigest,
            })
            .expect(409);

        const current = (
            await as(approverA)
                .get(`/issuer/deferred/${deferred.transactionId}`)
                .expect(200)
        ).body;
        expect(current.claims).toEqual({ town: "Dortmund" });
        expect(current.claimsValidUntil).toBe(validUntil);
        await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest: current.datasetDigest,
            })
            .expect(200);
        const delivered = await poll(deferred);
        expect(delivered.status).toBe(200);
        const claims = await sdjwt.getClaims(
            delivered.body.credentials[0].credential as string,
        );
        expect(claims.town).toBe("Dortmund");
        expect(claims.exp).toBe(Date.parse(validUntil) / 1000);
    });

    test("valid_until of the claim source is reviewed with the claims and ends the credential", async () => {
        const hour = (Math.floor(Date.now() / 3_600_000) + 2) * 3_600_000;
        const answer = (valid_until: string) =>
            nock("http://localhost:8787")
                .post("/deferred-approval", () => true)
                .reply(200, { valid_until, [single]: { town: "Kiel" } });

        answer(new Date(hour).toISOString());
        const deferred = await requestCredential(single, "webhook");
        const detail = (
            await as(approverA)
                .get(`/issuer/deferred/${deferred.transactionId}`)
                .expect(200)
        ).body;
        expect(detail.claimsValidUntil).toBe(new Date(hour).toISOString());
        await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest: detail.datasetDigest,
            })
            .expect(200);
        const delivered = await poll(deferred);
        const claims = await sdjwt.getClaims(
            delivered.body.credentials[0].credential as string,
        );
        expect(claims.exp).toBe(hour / 1000);
        // Removed with the claims.
        const issued = await as(approverA)
            .get(`/issuer/deferred/${deferred.transactionId}`)
            .expect(200);
        expect(issued.body.claimsValidUntil).toBeNull();

        // An end that has passed is refused, not put up for review.
        answer("2020-01-01T00:00:00Z");
        await expect(
            requestCredential(single, "webhook"),
        ).rejects.toMatchObject({
            response: {
                credentialErrorResponseResult: {
                    data: { error: "credential_request_denied" },
                },
            },
        });
    });

    test("new claims drop the approvals given, so two approvals of the new dataset are needed", async () => {
        nock("http://localhost:8787")
            .post("/deferred-approval", () => true)
            .reply(200, { deferred: true, interval: 1 });
        const deferred = await requestCredential(fourEyes, "webhook");
        await as(offerOnly)
            .post(`/issuer/deferred/${deferred.transactionId}/complete`, {
                claims: { town: "Kiel" },
            })
            .expect(200);
        const first = (
            await as(approverA)
                .get(`/issuer/deferred/${deferred.transactionId}`)
                .expect(200)
        ).body;
        await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest: first.datasetDigest,
            })
            .expect(200);

        await as(offerOnly)
            .post(`/issuer/deferred/${deferred.transactionId}/complete`, {
                claims: { town: "Lübeck" },
            })
            .expect(200);
        const current = (
            await as(approverB)
                .get(`/issuer/deferred/${deferred.transactionId}`)
                .expect(200)
        ).body;
        expect(current.approvals).toEqual([]);
        const second = await as(approverB)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest: current.datasetDigest,
            })
            .expect(200);
        expect(second.body).toMatchObject({ status: "pending" });
        expect(second.body.approvals).toHaveLength(1);
    });

    test("without claims in the offer, the configuration's defaults wait as the dataset and are issued", async () => {
        const deferred = await requestCredential(single, "defaults");
        const detail = (
            await as(approverA)
                .get(`/issuer/deferred/${deferred.transactionId}`)
                .expect(200)
        ).body;
        expect(detail.claims).toEqual({ town: "BERLIN" });
        await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest: detail.datasetDigest,
            })
            .expect(200);
        const delivered = await poll(deferred);
        expect(delivered.status).toBe(200);
        const claims = await sdjwt.getClaims(
            delivered.body.credentials[0].credential as string,
        );
        expect(claims.town).toBe("BERLIN");
    });

    test("a transaction that waits for claims from your systems can be rejected too", async () => {
        nock("http://localhost:8787")
            .post("/deferred-approval", () => true)
            .reply(200, { deferred: true, interval: 1 });
        // citizen needs no approval; its webhook defers.
        const deferred = await requestCredential("citizen", "webhook");
        const waiting = (
            await as(approverA)
                .get(`/issuer/deferred/${deferred.transactionId}`)
                .expect(200)
        ).body;
        expect(waiting).toMatchObject({
            approvalsRequired: 0,
            awaitingApproval: false,
        });
        await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/reject`, {
                reason: "attributes_not_verified",
            })
            .expect(200);
        const denied = await poll(deferred);
        expect(denied.body.error).toBe("credential_request_denied");
    });

    test("an issuance that lands after a rejection does not overwrite it", async () => {
        const deferred = await requestCredential(single, { town: "Mainz" });
        const { datasetDigest, revision } = {
            ...(
                await as(approverA)
                    .get(`/issuer/deferred/${deferred.transactionId}`)
                    .expect(200)
            ).body,
            revision: 0,
        };
        await as(approverB)
            .post(`/issuer/deferred/${deferred.transactionId}/reject`, {
                reason: "suspected_fraud",
            })
            .expect(200);
        // The repository refuses a ready state for a transaction no longer
        // pending at the revision the approval read.
        const repository = app.get(DEFERRED_TRANSACTION_REPOSITORY);
        await expect(
            repository.markReady(
                "root",
                deferred.transactionId,
                "credential",
                revision,
            ),
        ).resolves.toBeNull();
        await as(approverA)
            .post(`/issuer/deferred/${deferred.transactionId}/approve`, {
                datasetDigest,
            })
            .expect(404);
        expect((await poll(deferred)).body.error).toBe(
            "credential_request_denied",
        );
    });

    test("a client limited to other credential configurations neither sees nor decides the transaction", async () => {
        const deferred = await requestCredential(single, { town: "Ulm" });
        const limited = await clientToken(app, adminToken, "approver-limited", [
            Role.IssuanceApprove,
        ]);
        // Limit the client to the four-eyes configuration only.
        await request(app.getHttpServer())
            .patch("/client/approver-limited")
            .trustLocalhost()
            .set("Authorization", `Bearer ${adminToken}`)
            .send({ allowedIssuanceConfigs: [fourEyes] })
            .expect(200);
        const path = `/issuer/deferred/${deferred.transactionId}`;
        await as(limited).get(path).expect(404);
        const { datasetDigest } = (await as(approverA).get(path).expect(200))
            .body;
        await as(limited)
            .post(`${path}/approve`, { datasetDigest })
            .expect(404);
        await as(limited)
            .post(`${path}/reject`, { reason: "other" })
            .expect(404);
        const listed = await as(limited)
            .get(`/issuer/deferred?credentialConfigurationId=${single}`)
            .expect(200);
        expect(listed.body.total).toBe(0);
    });

    test("complete refuses claims that do not match the configuration before they wait for approval", async () => {
        nock("http://localhost:8787")
            .post("/deferred-approval", () => true)
            .reply(200, { deferred: true, interval: 1 });
        const deferred = await requestCredential(webhookDeferred, "webhook");
        await as(offerOnly)
            .post(`/issuer/deferred/${deferred.transactionId}/complete`, {
                claims: { town: 42 },
            })
            .expect(409);
        const detail = (
            await as(approverA)
                .get(`/issuer/deferred/${deferred.transactionId}`)
                .expect(200)
        ).body;
        expect(detail).toMatchObject({ datasetDigest: null, claims: null });
    });
});
