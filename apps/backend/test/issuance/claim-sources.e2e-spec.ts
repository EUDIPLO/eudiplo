import { type INestApplication, Logger } from "@nestjs/common";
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
import {
    afterAll,
    afterEach,
    beforeAll,
    describe,
    expect,
    test,
    vi,
} from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import type { ClaimSources } from "../../src/issuer/configuration/credentials/dto/claim-sources.dto.js";
import { CredentialConfig } from "../../src/issuer/configuration/credentials/entities/credential.entity.js";
import {
    callbacks,
    getSignJwsCallback,
    IssuanceTestContext,
    setupIssuanceTestApp,
} from "../utils.js";

setGlobalDispatcher(new Agent({ connect: { rejectUnauthorized: false } }));

/**
 * Issue #1882: per-claim source rules. The `town` claim of the demo
 * credential configuration `citizen` is taken from two attribute providers
 * in order, with a maximum age and an `onMissing` rule; every call is in the
 * event register without claim values.
 */
describe("Issuance - claim source rules", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let clientId: string;
    let ctx: IssuanceTestContext;
    let credentialConfigs: Repository<CredentialConfig>;
    let tenantId: string;

    const sdjwt = new SdJwtVcInstance({ hasher: digest, hashAlg: "sha-256" });
    const api = () => request(app.getHttpServer());

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp({
            extraRoles: [Role.AuditRead, Role.Issuances],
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
        for (const id of ["cases", "mirror"]) {
            await api()
                .post("/issuer/attribute-providers")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    id,
                    name: id,
                    url: `http://localhost:8788/${id}`,
                    auth: { type: "none" },
                })
                .expect(201);
        }
    });

    afterEach(async () => {
        nock.cleanAll();
        await credentialConfigs.update(
            { tenantId, id: "citizen" },
            { claimSources: null },
        );
    });

    afterAll(async () => {
        await app?.close();
    });

    async function useRules(claimSources: ClaimSources) {
        await credentialConfigs.update(
            { tenantId, id: "citizen" },
            { claimSources },
        );
    }

    const rules = (
        overrides: Partial<ClaimSources["claims"][number]> = {},
    ): ClaimSources => ({
        claims: [
            {
                path: ["town"],
                sources: [
                    { type: "attributeProvider", id: "cases" },
                    { type: "attributeProvider", id: "mirror" },
                ],
                ...overrides,
            },
        ],
        deferInterval: 30,
    });

    async function offer() {
        const response = await api()
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                flow: "pre_authorized_code",
                response_type: "uri",
                credentialConfigurationIds: ["citizen"],
            })
            .expect(201);
        return response.body as { uri: string; session: string };
    }

    async function requestCredential(uri: string) {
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
                publicJwk: holderPublicKeyJwk,
            } as JwsSignerJwk,
            clientId,
            issuedAt: new Date(),
            credentialConfigurationId: "citizen",
            nonce: nonce.c_nonce,
        });
        return client.retrieveCredentials({
            accessToken: accessTokenResponse.access_token,
            credentialConfigurationId: "citizen",
            issuerMetadata,
            proofs: { jwt: [jwt] },
        });
    }

    async function sourceEvents(sessionId: string) {
        const response = await api()
            .get(`/events?sessionId=${sessionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        return (
            response.body as {
                type: string;
                outcome: string;
                reason: string | null;
                details: Record<string, unknown>;
            }[]
        ).filter((event) => event.type === "claim_source.called");
    }

    test("takes the claim from the next source when the first fails, and records both calls without values", async () => {
        await useRules(rules());
        const { uri, session } = await offer();
        const cases = nock("http://localhost:8788")
            .post("/cases")
            .reply(500, { error: "down" });
        const mirror = nock("http://localhost:8788")
            .post("/mirror", (body) => body.session === session)
            .reply(200, {
                session,
                retrieved_at: new Date().toISOString(),
                citizen: { town: "Turin", other: "ignored" },
            });
        const warn = vi.spyOn(Logger.prototype, "warn");

        const response = await requestCredential(uri);
        const credential = (response.credentialResponse.credentials?.[0] as any)
            .credential as string;
        const claims = await sdjwt.getClaims<any>(credential);
        expect(claims.town).toBe("Turin");
        expect(claims.other).toBeUndefined();
        expect(cases.isDone() && mirror.isDone()).toBe(true);

        // The register leaves the cause out; the operator finds it in the log.
        const warnings = warn.mock.calls.map(([message]) => String(message));
        warn.mockRestore();
        expect(
            warnings.filter((message) => message.includes("Claim source")),
        ).toEqual([
            expect.stringMatching(
                new RegExp(
                    `'cases' .*sessionId=${session}, .*error=".*500.*"$`,
                ),
            ),
        ]);

        const events = await sourceEvents(session);
        expect(events).toEqual([
            expect.objectContaining({
                outcome: "failure",
                reason: "The claim source call failed",
                details: expect.objectContaining({
                    sourceType: "attributeProvider",
                    sourceId: "cases",
                    interface: "claims",
                    status: "failed",
                }),
            }),
            expect.objectContaining({
                outcome: "success",
                details: expect.objectContaining({
                    sourceId: "mirror",
                    status: "answered",
                    claims: ["town"],
                    answerDigest: expect.stringMatching(/^hmac-sha-256:/),
                }),
            }),
        ]);
        expect(JSON.stringify(events)).not.toContain("Turin");
    });

    test("defers when every value is older than maxAgeSeconds and onMissing is defer", async () => {
        await useRules(rules({ maxAgeSeconds: 60, onMissing: "defer" }));
        const { uri, session } = await offer();
        const old = new Date(Date.now() - 3600_000).toISOString();
        for (const id of ["cases", "mirror"]) {
            nock("http://localhost:8788")
                .post(`/${id}`)
                .reply(200, {
                    session,
                    retrieved_at: old,
                    citizen: { town: "Turin" },
                });
        }
        const response = await requestCredential(uri);
        expect(response.credentialResponse).toMatchObject({
            transaction_id: expect.any(String),
            interval: 30,
        });
    });

    test("refuses the request, naming the claim, when no source answers and onMissing is fail", async () => {
        await useRules(rules());
        const { uri } = await offer();
        nock("http://localhost:8788").post("/cases").reply(200, {});
        nock("http://localhost:8788")
            .post("/mirror")
            .reply(200, { deferred: true });
        const error = await requestCredential(uri).then(
            () => {
                throw new Error("Expected the credential request to fail");
            },
            (e: Openid4vciRetrieveCredentialsError) => e,
        );
        expect(error.response.credentialErrorResponseResult?.data).toEqual(
            expect.objectContaining({
                error: "credential_request_denied",
                error_description: expect.stringContaining("town"),
            }),
        );
    });

    test("refuses an attribute provider that claim source rules use", async () => {
        await useRules(rules());
        const response = await api()
            .delete("/issuer/attribute-providers/mirror")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`);
        expect(response.status).toBe(409);
        expect(JSON.stringify(response.body)).toContain("citizen");
    });
});
