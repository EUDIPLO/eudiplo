import { INestApplication } from "@nestjs/common";
import { getRepositoryToken } from "@nestjs/typeorm";
import { clientAuthenticationAnonymous } from "@openid4vc/oauth2";
import {
    Openid4vciClient,
    type Openid4vciRetrieveCredentialsError,
} from "@openid4vc/openid4vci";
import { digest } from "@owf/crypto";
import { Jwk, type JwsSignerJwk } from "@owf/jose";
import { SdJwtVcInstance } from "@sd-jwt/sd-jwt-vc";
import { exportJWK, generateKeyPair } from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import type { Repository } from "typeorm";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import type { SubjectBinding } from "../../src/issuer/configuration/credentials/dto/subject-binding.dto.js";
import { CredentialConfig } from "../../src/issuer/configuration/credentials/entities/credential.entity.js";
import { SessionStore } from "../../src/session/application/session-store.js";
import {
    callbacks,
    getSignJwsCallback,
    IssuanceTestContext,
    setupIssuanceTestApp,
} from "../utils.js";

setGlobalDispatcher(new Agent({ connect: { rejectUnauthorized: false } }));

/**
 * Issue #1747: the claims of the attribute provider (here an offer webhook)
 * and of a deferred completion are compared with the PID presented in the
 * session before the credential is issued.
 */
describe("Issuance - subject binding", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let clientId: string;
    let ctx: IssuanceTestContext;
    let credentialConfigs: Repository<CredentialConfig>;
    let tenantId: string;

    const sdjwt = new SdJwtVcInstance({ hasher: digest, hashAlg: "sha-256" });

    const rule = (overrides: Partial<SubjectBinding> = {}): SubjectBinding => ({
        credentialQueryId: "pid",
        fields: [
            {
                presented: ["address", "locality"],
                source: ["town"],
                normalize: ["case", "diacritics", "whitespace"],
            },
        ],
        ...overrides,
    });

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp({
            extraRoles: [Role.IssuanceApprove],
        });
        app = ctx.app;
        authToken = ctx.authToken;
        clientId = ctx.clientId;
        credentialConfigs = app.get<Repository<CredentialConfig>>(
            getRepositoryToken(CredentialConfig),
        );
        ({ tenantId } = await credentialConfigs.findOneByOrFail({
            id: "citizen",
        }));
    });

    afterEach(async () => {
        nock.cleanAll();
        await credentialConfigs.update(
            { tenantId, id: "citizen" },
            { subjectBinding: null },
        );
    });

    afterAll(async () => {
        await app?.close();
    });

    async function useRule(subjectBinding: SubjectBinding) {
        await credentialConfigs.update(
            { tenantId, id: "citizen" },
            { subjectBinding },
        );
    }

    /**
     * Creates an offer whose claims come from the mocked webhook, and stores
     * a presented PID on its session as a presentation before issuance does.
     */
    async function offerWithPresentedPid(
        answer: (session: string) => Record<string, unknown>,
    ) {
        const offer = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                flow: "pre_authorized_code",
                response_type: "uri",
                credentialConfigurationIds: ["citizen"],
                credentialClaims: {
                    citizen: {
                        type: "webhook",
                        webhook: {
                            url: "http://localhost:8787/claims",
                            auth: { type: "none" },
                        },
                    },
                },
            })
            .expect(201);
        nock("http://localhost:8787")
            .post("/claims", () => true)
            .reply(200, answer(offer.body.session));
        await app
            .get(SessionStore)
            .updateForTenant(tenantId, offer.body.session, {
                credentials: [
                    {
                        id: "pid",
                        values: [{ address: { locality: "MÜNCHEN" } }],
                    },
                ] as any,
            });
        return offer;
    }

    async function requestCredential(
        offer: any,
        proofCount = 1,
        rawProofs?: (jwts: string[]) => string[],
    ) {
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
        const nonce = await client.requestNonce({ issuerMetadata });
        // Each proof differs: the same proof twice is refused as such.
        const jwts: string[] = [];
        for (let i = 0; i < proofCount; i++) {
            const { jwt } = await client.createCredentialRequestJwtProof({
                issuerMetadata,
                signer: {
                    method: "jwk",
                    alg: "ES256",
                    publicJwk: holderPublicKeyJwk,
                } as JwsSignerJwk,
                clientId,
                issuedAt: new Date(Date.now() - i * 1000),
                credentialConfigurationId: "citizen",
                nonce: nonce.c_nonce,
            });
            jwts.push(jwt);
        }
        if (rawProofs) {
            // Past the wallet library, which sends no more proofs than the
            // published batch_size.
            const response = await request(app.getHttpServer())
                .post(
                    new URL(issuerMetadata.credentialIssuer.credential_endpoint)
                        .pathname,
                )
                .trustLocalhost()
                .set(
                    "Authorization",
                    `Bearer ${accessTokenResponse.access_token}`,
                )
                .send({
                    credential_configuration_id: "citizen",
                    proofs: { jwt: rawProofs(jwts) },
                });
            throw Object.assign(new Error("credential request refused"), {
                response: {
                    credentialErrorResponseResult: { data: response.body },
                },
            });
        }
        const result = await client.retrieveCredentials({
            accessToken: accessTokenResponse.access_token,
            credentialConfigurationId: "citizen",
            issuerMetadata,
            proofs: { jwt: jwts },
        });
        /** Polls the Deferred Credential Endpoint as the wallet does. */
        const poll = async (transactionId: string) => {
            const endpoint =
                issuerMetadata.credentialIssuer.deferred_credential_endpoint;
            if (!endpoint) throw new Error("no deferred_credential_endpoint");
            return request(app.getHttpServer())
                .post(new URL(endpoint).pathname)
                .trustLocalhost()
                .set(
                    "Authorization",
                    `Bearer ${accessTokenResponse.access_token}`,
                )
                .send({ transaction_id: transactionId });
        };
        return { ...result, poll };
    }

    async function credentialError(
        offer: any,
        proofCount = 1,
        rawProofs?: (jwts: string[]) => string[],
    ) {
        const error = await requestCredential(
            offer,
            proofCount,
            rawProofs,
        ).then(
            () => {
                throw new Error("Expected the credential request to fail");
            },
            (e: Openid4vciRetrieveCredentialsError) => e,
        );
        return error.response.credentialErrorResponseResult?.data;
    }

    async function sessionOf(offer: any) {
        const response = await request(app.getHttpServer())
            .get(`/session/${offer.body.session}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        return response.body;
    }

    test("issues when the source claims match the presented PID and records digests only", async () => {
        await useRule(rule());
        const offer = await offerWithPresentedPid((session) => ({
            session,
            citizen: { town: " Munchen " },
        }));

        const response = await requestCredential(offer);
        const credential = (response.credentialResponse.credentials?.[0] as any)
            .credential as string;
        expect((await sdjwt.getClaims<any>(credential)).town).toBe(" Munchen ");

        const { subjectBindings } = await sessionOf(offer);
        expect(subjectBindings.citizen).toMatchObject({
            credentialConfigurationId: "citizen",
            stage: "credential_request",
            outcome: "match",
            action: "issue",
            credentialQueryId: "pid",
            fields: [
                {
                    presented: ["address", "locality"],
                    source: ["town"],
                    result: "match",
                    presentedDigest: expect.any(String),
                    sourceDigest: expect.any(String),
                },
            ],
        });
        const serialized = JSON.stringify(subjectBindings).toLowerCase();
        expect(serialized).not.toContain("munchen");
        expect(serialized).not.toContain("münchen");
    });

    test("rejects a mismatch with the differing field in the reason", async () => {
        await useRule(rule());
        const offer = await offerWithPresentedPid((session) => ({
            session,
            citizen: { town: "Berlin" },
        }));

        const error = await credentialError(offer);
        expect(error).toMatchObject({
            error: "credential_request_denied",
            error_description: "Subject binding mismatch",
        });
        expect((await sessionOf(offer)).subjectBindings.citizen).toMatchObject({
            outcome: "mismatch",
            action: "reject",
        });
    });

    test("rejects a response for another session, with and without a rule", async () => {
        for (const subjectBinding of [rule(), null]) {
            await credentialConfigs.update(
                { tenantId, id: "citizen" },
                { subjectBinding },
            );
            const offer = await offerWithPresentedPid(() => ({
                session: "another-session",
                citizen: { town: "München" },
            }));
            expect(await credentialError(offer)).toMatchObject({
                error: "credential_request_denied",
                error_description:
                    "The claim source answer is for another session",
            });
        }
    });

    test("requires the session in the response when the configuration has a rule", async () => {
        await useRule(rule());
        const offer = await offerWithPresentedPid(() => ({
            citizen: { town: "München" },
        }));
        expect(await credentialError(offer)).toMatchObject({
            error: "credential_request_denied",
            error_description: expect.stringContaining("session ID"),
        });
    });

    test("defers a mismatch for review and checks the deferred completion", async () => {
        await useRule(rule({ onMismatch: "defer" }));
        const offer = await offerWithPresentedPid((session) => ({
            session,
            citizen: { town: "Berlin" },
        }));

        const response = await requestCredential(offer);
        const transactionId = response.credentialResponse.transaction_id;
        expect(transactionId).toBeDefined();
        expect((await sessionOf(offer)).subjectBindings.citizen).toMatchObject({
            outcome: "mismatch",
            action: "defer",
        });

        const complete = (body: Record<string, unknown>) =>
            request(app.getHttpServer())
                .post(`/issuer/deferred/${transactionId}/complete`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send(body);

        // Claims for another session, or without the session, are refused
        // and the transaction stays pending.
        await complete({
            claims: { town: "München" },
            session: "another-session",
        }).expect(400);
        await complete({ claims: { town: "München" } }).expect(400);
        // Still a mismatch: the claims wait for approval.
        const held = await complete({
            claims: { town: "Berlin" },
            session: offer.body.session,
        }).expect(200);
        expect(held.body.status).toBe("pending");
        const queued = await request(app.getHttpServer())
            .get(`/issuer/deferred/${transactionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(queued.body).toMatchObject({
            awaitingApproval: true,
            approvalsRequired: 1,
            claims: { town: "Berlin" },
            subjectBinding: {
                stage: "deferred_completion",
                outcome: "mismatch",
                action: "defer",
            },
        });
        // The wallet keeps polling: the transaction is still pending.
        const pending = await response.poll(transactionId as string);
        expect(pending.status).toBe(202);
        expect(pending.body).toMatchObject({ transaction_id: transactionId });

        // Matching claims after a hold still wait for approval: the held
        // transaction keeps needing it.
        const corrected = await complete({
            claims: { town: "München" },
            session: offer.body.session,
        }).expect(200);
        expect(corrected.body.status).toBe("pending");
        const current = await request(app.getHttpServer())
            .get(`/issuer/deferred/${transactionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(current.body.claims).toEqual({ town: "München" });
        const done = await request(app.getHttpServer())
            .post(`/issuer/deferred/${transactionId}/approve`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({ datasetDigest: current.body.datasetDigest })
            .expect(200);
        expect(done.body.status).toBe("ready");
        expect((await sessionOf(offer)).subjectBindings.citizen).toMatchObject({
            stage: "deferred_completion",
            outcome: "match",
            action: "issue",
        });
    });

    test("fails the deferred transaction when the completion is rejected", async () => {
        await useRule(rule({ onMismatch: "defer" }));
        const offer = await offerWithPresentedPid((session) => ({
            session,
            citizen: { town: "Berlin" },
        }));
        const response = await requestCredential(offer);
        const transactionId = response.credentialResponse.transaction_id;

        await useRule(rule());
        const failed = await request(app.getHttpServer())
            .post(`/issuer/deferred/${transactionId}/complete`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({ claims: { town: "Berlin" }, session: offer.body.session })
            .expect(200);
        expect(failed.body).toMatchObject({
            status: "failed",
            message: "subject_binding_mismatch: Subject binding mismatch",
        });
        // The wallet learns that the credential will not be issued.
        const denied = await response.poll(transactionId as string);
        expect(denied.status).toBe(400);
        expect(denied.body.error).toBe("credential_request_denied");
    });

    test("denies a batch request held for review instead of reporting its proofs as invalid", async () => {
        await useRule(rule({ onMismatch: "defer" }));
        const setBatchSize = (batchSize: number) =>
            request(app.getHttpServer())
                .post("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ batchSize })
                .expect(201);
        const offer = () =>
            offerWithPresentedPid((session) => ({
                session,
                citizen: { town: "Berlin" },
            }));
        const configured = (
            await request(app.getHttpServer())
                .get("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(200)
        ).body.batchSize as number;
        try {
            await setBatchSize(2);
            expect(await credentialError(await offer(), 2)).toMatchObject({
                error: "credential_request_denied",
                error_description: expect.stringContaining("single key proof"),
            });
            // More key proofs than the published batch_size, and the same
            // proof twice, are refused before a proof is looked at or the
            // claims are fetched (so these come last: their claim source
            // is never asked).
            expect(
                await credentialError(await offer(), 1, ([jwt]) => [jwt, jwt]),
            ).toMatchObject({
                error: "invalid_proof",
                error_description: expect.stringContaining("more than once"),
            });
            await setBatchSize(1);
            expect(
                await credentialError(await offer(), 2, (jwts) => jwts),
            ).toMatchObject({
                error: "invalid_credential_request",
                error_description: expect.stringContaining("at most 1"),
            });
        } finally {
            await setBatchSize(configured);
        }
    });
});
