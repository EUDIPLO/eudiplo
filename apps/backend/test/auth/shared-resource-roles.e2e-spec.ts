import "reflect-metadata";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { CredentialConfig } from "../../src/issuer/configuration/credentials/entities/credential.entity.js";
import { FederationTrustAnchorEntity } from "../../src/trust/federation-trust-anchor/entities/federation-trust-anchor.entity.js";
import { federationKey } from "../federation/federation-fixture.js";
import { TEST_TRUST_LIST_SCHEME } from "../trust-list/trust-list-scheme.fixture.js";
import { clientToken, setupIssuanceTestApp } from "../utils.js";

/**
 * Trust lists and federation trust anchors are managed by
 * issuance:manage or presentation:manage. One that a side uses changes only
 * with the role of that side.
 */
describe("Resources shared by issuance and presentation", () => {
    let app: INestApplication<App>;
    /** The tenant's admin client (tenant:admin). */
    let admin: string;
    let issuer: string;
    let verifier: string;
    let both: string;
    let jwks: { keys: unknown[] };

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp({
            exceptionFilter: true,
            extraRoles: [Role.TenantAdmin],
        });
        app = ctx.app;
        admin = ctx.authToken;
        issuer = await clientToken(app, admin, "only-issuer", [Role.Issuances]);
        verifier = await clientToken(app, admin, "only-verifier", [
            Role.Presentations,
        ]);
        both = await clientToken(app, admin, "both-sides", [
            Role.Issuances,
            Role.Presentations,
        ]);
        jwks = { keys: [(await federationKey("ta-1")).jwk] };
    });

    afterAll(async () => {
        await app?.close();
    });

    type Method = "post" | "put" | "patch" | "delete";
    const send = (token: string, method: Method, path: string, body?: object) =>
        request(app.getHttpServer())
            [method](path)
            .trustLocalhost()
            .set("Authorization", `Bearer ${token}`)
            .send(body);

    const read = async (path: string) =>
        (
            await request(app.getHttpServer())
                .get(path)
                .trustLocalhost()
                .set("Authorization", `Bearer ${admin}`)
                .expect(200)
        ).body;

    async function refused(
        response: request.Test,
        resource: string,
        role: Role,
    ) {
        const { body } = await response.expect(403);
        const usedFor = role === Role.Issuances ? "issuance" : "presentations";
        expect(body).toMatchObject({
            errorCode: "REFERENCED_BY_OTHER_SIDE",
            message: `${resource} is used for ${usedFor}, so this also needs the role ${role}.`,
        });
        // Neither names nor counts what the caller may not read.
        expect(body).not.toHaveProperty("references");
    }

    const presentationConfig = (
        id: string,
        extra: object,
        authority?: object,
    ) => ({
        id,
        description: "Secret presentation purpose",
        dcql_query: {
            credentials: [
                {
                    id: "pid",
                    format: "dc+sd-jwt",
                    meta: { vct_values: ["urn:eudi:pid:de:1"] },
                    claims: [{ path: ["given_name"] }],
                    trusted_authorities: [
                        authority ?? {
                            type: "etsi_tl",
                            values: [{ trustListId: "any" }],
                        },
                    ],
                },
            ],
        },
        ...extra,
    });

    describe("trust lists", () => {
        const name = (id: string) => `Trust list "${id}"`;
        const body = (id: string, extra: object = {}) => ({
            id,
            keyChainId: "570852d7-7e7f-40af-a0e3-a6ebffd75ed0",
            scheme: TEST_TRUST_LIST_SCHEME,
            entities: [
                {
                    type: "internal",
                    issuerKeyChainId: "c3f24b6e-9b71-4b62-8d37-5f1a2c9e47ad",
                    revocationKeyChainId:
                        "1f8c6b29-a4d3-4e7f-b2a0-9c5d13e8f746",
                    info: {
                        name: "Provider",
                        contactUri: "info@example.com",
                        website: "https://example.com/",
                    },
                },
            ],
            ...extra,
        });
        const create = (token: string, id: string) =>
            send(token, "post", "/trust-list", body(id));
        const update = (token: string, id: string) =>
            send(token, "put", `/trust-list/${id}`, body(id));

        test.each([
            ["by-id", (id: string) => ({ trustListId: id })],
            [
                "by-url",
                (id: string) => ({ url: `<TENANT_URL>/trust-list/${id}` }),
            ],
        ])(
            "one a presentation configuration trusts %s needs presentation:manage",
            async (how, ref) => {
                const id = `trusted-${how}`;
                // Named before it exists, so its creation decides whom to trust.
                await send(
                    admin,
                    "post",
                    "/verifier/config",
                    presentationConfig(
                        `uses-${id}`,
                        {},
                        { type: "etsi_tl", values: [ref(id)] },
                    ),
                ).expect(201);

                await refused(create(issuer, id), name(id), Role.Presentations);
                await create(verifier, id).expect(201);
                const before = await read(`/trust-list/${id}`);
                await refused(update(issuer, id), name(id), Role.Presentations);
                expect(await read(`/trust-list/${id}`)).toEqual(before);
                for (const token of [verifier, both, admin]) {
                    await update(token, id).expect(200);
                }
            },
        );

        test("the wallet provider list of the issuance configuration needs issuance:manage", async () => {
            await create(admin, "wallets").expect(201);
            await send(admin, "post", "/issuer/config", {
                authorizationServers: [
                    { id: "issuer-built-in", type: "built-in" },
                ],
                walletProviderTrustLists: [{ trustListId: "wallets" }],
            }).expect(201);

            await refused(
                update(verifier, "wallets"),
                name("wallets"),
                Role.Issuances,
            );
            for (const token of [issuer, both, admin]) {
                await update(token, "wallets").expect(200);
            }
        });

        test("one a credential configuration names needs issuance:manage", async () => {
            await create(admin, "authority").expect(201);
            await app
                .get(DataSource)
                .getRepository(CredentialConfig)
                .update({ id: "pid-no-key", tenantId: "root" }, {
                    schemaMeta: {
                        trustedAuthorities: [
                            {
                                frameworkType: "etsi_tl",
                                trustListId: "authority",
                            },
                        ],
                    },
                } as never);

            await refused(
                update(verifier, "authority"),
                name("authority"),
                Role.Issuances,
            );
            await update(issuer, "authority").expect(200);
        });

        test("an unreferenced one stays open to either role", async () => {
            await create(issuer, "unused").expect(201);
            await update(verifier, "unused").expect(200);
            await update(issuer, "unused").expect(200);
            await send(verifier, "delete", "/trust-list/unused").expect(204);
        });
    });

    describe("federation trust anchors", () => {
        const path = "/federation-trust-anchor";
        const entity = (id: string) => `https://${id}.example.org`;
        const name = (id: string) => `Federation trust anchor ${entity(id)}`;
        const create = (token: string, id: string) =>
            send(token, "post", path, { id, entityId: entity(id), jwks });
        const update = (token: string, id: string, body: object = { jwks }) =>
            send(token, "patch", `${path}/${id}`, body);

        test("one a presentation configuration names needs presentation:manage", async () => {
            await create(admin, "verifier-ta").expect(201);
            await send(
                admin,
                "post",
                "/verifier/config",
                presentationConfig(
                    "uses-ta",
                    {},
                    {
                        type: "openid_federation",
                        values: [entity("verifier-ta")],
                    },
                ),
            ).expect(201);

            await refused(
                update(issuer, "verifier-ta", { description: "Mine now" }),
                name("verifier-ta"),
                Role.Presentations,
            );
            expect(
                (await read(`${path}/verifier-ta`)).description ?? null,
            ).toBeNull();
            for (const token of [verifier, both, admin]) {
                await update(token, "verifier-ta").expect(200);
            }
        });

        test("one the issuance configuration names needs issuance:manage, also to register its entity ID", async () => {
            await create(admin, "issuer-ta").expect(201);
            await send(admin, "post", "/issuer/config", {
                authorizationServers: [
                    { id: "issuer-built-in", type: "built-in" },
                ],
                federation: {
                    entityId: "http://localhost:3000/issuers/root",
                    trustAnchors: [
                        {
                            entityId: entity("issuer-ta"),
                            entityConfigurationUri: `${entity("issuer-ta")}/.well-known/openid-federation`,
                        },
                    ],
                },
            }).expect(201);

            await refused(
                update(verifier, "issuer-ta"),
                name("issuer-ta"),
                Role.Issuances,
            );
            for (const token of [issuer, both, admin]) {
                await update(token, "issuer-ta").expect(200);
            }

            // Named without a registration, as after an import.
            await app
                .get(DataSource)
                .getRepository(FederationTrustAnchorEntity)
                .delete({ id: "issuer-ta" });
            await refused(
                create(verifier, "issuer-ta"),
                name("issuer-ta"),
                Role.Issuances,
            );
            await create(verifier, "moving-ta").expect(201);
            await refused(
                update(verifier, "moving-ta", {
                    entityId: entity("issuer-ta"),
                }),
                name("issuer-ta"),
                Role.Issuances,
            );
            await create(issuer, "issuer-ta").expect(201);
        });

        test("an unreferenced one stays open to either role", async () => {
            await create(issuer, "unused-ta").expect(201);
            await update(verifier, "unused-ta").expect(200);
            await send(issuer, "delete", `${path}/unused-ta`).expect(204);
        });
    });
});
