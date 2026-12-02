import "reflect-metadata";
import { createHash } from "node:crypto";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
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
import { Role } from "../../src/auth/roles/role.enum.js";
import type {
    ConfigBundle,
    ConfigImportPlan,
} from "../../src/platform/config-portability/config-resource.types.js";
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
const policyId = `qeaa-${suffix}`;
const configId = `policy-pid-${suffix}`;
const oid = "1.3.6.1.4.1.99999.1.1";
/** Signs the copies of the pid-no-key fixture; the test tenant has it. */
const keyChainId = "c3f24b6e-9b71-4b62-8d37-5f1a2c9e47ad";

function policyDocument(rules: Record<string, unknown>, generation: number) {
    return {
        $schema: schemaUrl("IssuancePolicy"),
        metadata: { generation },
        spec: { id: policyId, oid, rules },
    };
}

function bundleOf(document: ReturnType<typeof policyDocument>): ConfigBundle {
    return {
        manifest: {
            format: "eudiplo.config-bundle",
            formatVersion: 2,
            sourceVersion: "e2e",
            exportedAt: new Date(0).toISOString(),
            tenant: "e2e",
            resources: [
                {
                    kind: "IssuancePolicy",
                    id: policyId,
                    $schema: document.$schema,
                    path: `issuance/policies/${policyId}.json`,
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
    } as unknown as ConfigBundle;
}

// The tests build on each other and run in order: one policy goes through
// its life cycle.
describe("Issuance policies (e2e)", () => {
    let app: INestApplication<App>;
    let ctx: IssuanceTestContext;
    let removeConfig: (() => Promise<void>) | undefined;

    const api = () => {
        const auth = (test: request.Test) =>
            test
                .trustLocalhost()
                .set("Authorization", `Bearer ${ctx.authToken}`);
        return {
            get: (path: string) => auth(request(app.getHttpServer()).get(path)),
            post: (path: string, body: object) =>
                auth(request(app.getHttpServer()).post(path)).send(body),
            patch: (path: string, body: object) =>
                auth(request(app.getHttpServer()).patch(path)).send(body),
            delete: (path: string) =>
                auth(request(app.getHttpServer()).delete(path)),
        };
    };

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp({
            extraRoles: [Role.TenantAdmin],
            exceptionFilter: true,
        });
        app = ctx.app;
    });

    afterAll(async () => {
        await removeConfig?.();
        await api().delete(`/issuer/policies/${policyId}`);
        await app?.close();
    });

    test("creates a policy and refuses a credential configuration that contradicts it, naming the rule", async () => {
        await api()
            .post("/issuer/policies", {
                id: policyId,
                oid,
                rules: {
                    maxCredentialLifetimeSeconds: 3600,
                    statusManagementRequired: true,
                },
            })
            .expect(201)
            .expect((res) => expect(res.body.version).toBe(1));

        // The pid-no-key fixture issues for a week.
        const refused = await api()
            .post("/issuer/credentials", {
                id: configId,
                keyChainId,
                policyId,
                config: { format: "dc+sd-jwt", display: [] },
                fields: [],
                statusManagement: true,
                lifeTime: 604800,
            })
            .expect(400);
        expect(refused.body.message).toContain(
            "maxCredentialLifetimeSeconds: lifeTime must be at most 3600 seconds, but is 604800",
        );

        await api()
            .post("/issuer/credentials", {
                id: `${configId}-missing`,
                keyChainId,
                policyId: "no-such-policy",
                config: { format: "dc+sd-jwt", display: [] },
                fields: [],
            })
            .expect(400)
            .expect((res) =>
                expect(res.body.message).toContain(
                    "Issuance policy 'no-such-policy' does not exist",
                ),
            );
    });

    test("issues credentials that carry the OID and records the policy version on the session", async () => {
        removeConfig = await createCredentialConfigCopy(
            app,
            ctx.authToken,
            "pid-no-key",
            { id: configId, keyChainId },
        );
        await api()
            .patch(`/issuer/credentials/${configId}`, {
                policyId,
                lifeTime: 3600,
            })
            .expect(200);

        // A rule change is a new version; one the configuration contradicts
        // is refused.
        await api()
            .patch(`/issuer/policies/${policyId}`, {
                rules: { maxCredentialLifetimeSeconds: 60 },
            })
            .expect(400);
        await api()
            .patch(`/issuer/policies/${policyId}`, {
                rules: {
                    maxCredentialLifetimeSeconds: 7200,
                    statusManagementRequired: true,
                },
            })
            .expect(200)
            .expect((res) => expect(res.body.version).toBe(2));
        await api()
            .get(`/issuer/policies/${policyId}/versions`)
            .expect(200)
            .expect((res) =>
                expect(
                    res.body.map(
                        (version: { version: number; rules: object }) => [
                            version.version,
                            version.rules,
                        ],
                    ),
                ).toEqual([
                    [
                        1,
                        {
                            maxCredentialLifetimeSeconds: 3600,
                            statusManagementRequired: true,
                        },
                    ],
                    [
                        2,
                        {
                            maxCredentialLifetimeSeconds: 7200,
                            statusManagementRequired: true,
                        },
                    ],
                ]),
            );

        const offer = await api()
            .post("/issuer/offer", {
                response_type: "uri",
                credentialConfigurationIds: [configId],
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
                publicJwk: await exportJWK(holder.publicKey),
            } as JwsSignerJwk,
            clientId: ctx.clientId,
            issuedAt: new Date(),
            credentialConfigurationId: configId,
            nonce: nonce.c_nonce,
        });
        const { credentialResponse } = await client.retrieveCredentials({
            accessToken: accessTokenResponse.access_token,
            credentialConfigurationId: configId,
            issuerMetadata,
            proofs: { jwt: [jwt] },
        });
        const credential = (
            credentialResponse.credentials?.[0] as { credential: string }
        ).credential;
        const decoded = await new SdJwtVcInstance({
            hasher: digest,
            hashAlg: "sha-256",
        }).decode(credential);
        expect(decoded.jwt?.payload?.credential_policy_oid).toBe(oid);

        await api()
            .get(`/session/${offer.body.session}`)
            .expect(200)
            .expect((res) =>
                expect(res.body.issuancePolicies).toEqual([
                    {
                        credentialConfigurationId: configId,
                        policyId,
                        version: 2,
                        oid,
                    },
                ]),
            );

        // A policy that a configuration references is not deleted.
        await api().delete(`/issuer/policies/${policyId}`).expect(409);

        // A change of another field is checked against the policy too.
        const longer = await api()
            .patch(`/issuer/credentials/${configId}`, { lifeTime: 604800 })
            .expect(400);
        expect(longer.body.message).toContain("maxCredentialLifetimeSeconds");
    });

    test("exports the policy and imports it, refusing rules a credential configuration contradicts", async () => {
        const exported = await api()
            .get(
                `/config-bundles/resources/IssuancePolicy/${policyId}/document`,
            )
            .expect(200);
        expect(exported.body.$schema).toBe(schemaUrl("IssuancePolicy"));
        expect(exported.body.spec).toEqual({
            id: policyId,
            oid,
            rules: {
                maxCredentialLifetimeSeconds: 7200,
                statusManagementRequired: true,
            },
        });
        expect(exported.body.spec.version).toBeUndefined();
        const generation: number = exported.body.metadata.generation;

        const contradicting = bundleOf(
            policyDocument({ maxCredentialLifetimeSeconds: 60 }, generation),
        );
        const blocked: ConfigImportPlan = (
            await api()
                .post("/config-bundles/plan?mode=upsert", contradicting)
                .expect(201)
        ).body;
        expect(blocked.applicable).toBe(false);
        expect(blocked.items[0].issues).toEqual([
            expect.objectContaining({
                code: "ISSUANCE_POLICY_VIOLATION",
                resource: { kind: "IssuancePolicy", id: policyId },
                message: expect.stringContaining(
                    "maxCredentialLifetimeSeconds",
                ),
            }),
        ]);

        const compliant = bundleOf(
            policyDocument(
                {
                    maxCredentialLifetimeSeconds: 3600,
                    statusManagementRequired: true,
                },
                generation,
            ),
        );
        const plan: ConfigImportPlan = (
            await api()
                .post("/config-bundles/plan?mode=upsert", compliant)
                .expect(201)
        ).body;
        expect(plan.applicable).toBe(true);
        await api()
            .post(
                `/config-bundles/import?mode=upsert&planFingerprint=${plan.planFingerprint}`,
                compliant,
            )
            .expect(201);
        await api()
            .get(`/issuer/policies/${policyId}`)
            .expect(200)
            .expect((res) => expect(res.body.version).toBe(3));
        // Earlier versions stay readable.
        await api()
            .get(`/issuer/policies/${policyId}/versions/1`)
            .expect(200)
            .expect((res) => expect(res.body.oid).toBe(oid));
    });

    test("refuses a bundle with a credential configuration that contradicts its policy", async () => {
        const generation: number = (
            await api()
                .get(
                    `/config-bundles/resources/CredentialConfig/${configId}/document`,
                )
                .expect(200)
        ).body.metadata.generation;
        const stored = (
            await api().get(`/issuer/credentials/${configId}`).expect(200)
        ).body;
        const document = {
            $schema: schemaUrl("CredentialConfig"),
            metadata: { generation },
            spec: {
                id: configId,
                config: stored.config,
                fields: stored.fields,
                keyChainId,
                policyId,
                statusManagement: true,
                lifeTime: 604800,
            },
        };
        const bundle = bundleOf(document as never);
        bundle.manifest.resources[0] = {
            ...bundle.manifest.resources[0],
            kind: "CredentialConfig",
            id: configId,
            path: `issuance/credentials/${configId}.json`,
        } as never;
        const plan: ConfigImportPlan = (
            await api()
                .post("/config-bundles/plan?mode=upsert", bundle)
                .expect(201)
        ).body;
        expect(plan.applicable).toBe(false);
        expect(plan.items[0].issues).toContainEqual(
            expect.objectContaining({
                code: "ISSUANCE_POLICY_VIOLATION",
                path: "/spec/policyId",
                resource: { kind: "CredentialConfig", id: configId },
            }),
        );
    });

    test("keeps the versions of a deleted policy and continues them when the ID is created again", async () => {
        await removeConfig?.();
        removeConfig = undefined;
        // The bundle import made the policy file-managed.
        await api()
            .post(
                `/config-bundles/resources/IssuancePolicy/${policyId}/detach`,
                {},
            )
            .expect(201);
        await api().delete(`/issuer/policies/${policyId}`).expect(204);
        await api().get(`/issuer/policies/${policyId}`).expect(404);
        await api()
            .get(`/issuer/policies/${policyId}/versions`)
            .expect(200)
            .expect((res) =>
                expect(
                    res.body.map((entry: { version: number }) => entry.version),
                ).toEqual([1, 2, 3]),
            );
        await api()
            .post("/issuer/policies", { id: policyId, oid, rules: {} })
            .expect(201)
            .expect((res) => expect(res.body.version).toBe(4));
    });

    test("refuses to bind a configuration while the issuance configuration contradicts the policy", async () => {
        const walletPolicy = `${policyId}-wallet`;
        await api()
            .post("/issuer/policies", {
                id: walletPolicy,
                oid,
                rules: { acceptedWalletProviderTrustListIds: ["unknown-list"] },
            })
            .expect(201);
        const refused = await api()
            .post("/issuer/credentials", {
                id: `${configId}-wallet`,
                keyChainId,
                policyId: walletPolicy,
                config: { format: "dc+sd-jwt", display: [] },
                fields: [],
            })
            .expect(400);
        expect(refused.body.message).toContain(
            "acceptedWalletProviderTrustListIds",
        );
        await api().delete(`/issuer/policies/${walletPolicy}`).expect(204);
    });

    test("requires approval under deferred-with-approval and refuses it under immediate", async () => {
        const config = (id: string, policy: string, approval?: object) => ({
            id,
            keyChainId,
            policyId: policy,
            config: { format: "dc+sd-jwt", display: [] },
            fields: [],
            ...(approval ? { approval } : {}),
        });
        await api()
            .post("/issuer/policies", {
                id: "approved-issuance",
                oid: "1.3.6.1.4.1.99999.7",
                rules: { issuanceMode: "deferred-with-approval" },
            })
            .expect(201);
        await api()
            .post("/issuer/policies", {
                id: "immediate-issuance",
                oid: "1.3.6.1.4.1.99999.8",
                rules: { issuanceMode: "immediate" },
            })
            .expect(201);
        try {
            const missing = await api()
                .post(
                    "/issuer/credentials",
                    config("needs-approval", "approved-issuance"),
                )
                .expect(400);
            expect(missing.body.message).toContain(
                "issuanceMode: issuanceMode deferred-with-approval needs approval",
            );
            await api()
                .post(
                    "/issuer/credentials",
                    config("needs-approval", "approved-issuance", {
                        fourEyes: true,
                    }),
                )
                .expect(201);
            const immediate = await api()
                .post(
                    "/issuer/credentials",
                    config("no-approval", "immediate-issuance", {}),
                )
                .expect(400);
            expect(immediate.body.message).toContain(
                "issuanceMode immediate does not allow approval",
            );
        } finally {
            await api().delete("/issuer/credentials/needs-approval");
            await api().delete("/issuer/policies/approved-issuance");
            await api().delete("/issuer/policies/immediate-issuance");
        }
    });
});
