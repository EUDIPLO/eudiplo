import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { TenantEntity } from "../../src/auth/tenant/entities/tenant.entity.js";
import { CredentialConfig } from "../../src/issuer/configuration/credentials/entities/credential.entity.js";
import { WebhookEndpointEntity } from "../../src/issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js";
import { Session } from "../../src/session/entities/session.entity.js";
import { FederationTrustAnchorEntity } from "../../src/trust/federation-trust-anchor/entities/federation-trust-anchor.entity.js";
import { PresentationConfig } from "../../src/verifier/presentations/entities/presentation-config.entity.js";
import { WebhookEventEntity } from "../../src/webhook/entities/webhook-event.entity.js";
import { federationKey } from "../federation/federation-fixture.js";
import { TEST_TRUST_LIST_SCHEME } from "../trust-list/trust-list-scheme.fixture.js";
import { clientToken, setupIssuanceTestApp } from "../utils.js";

/**
 * Webhook endpoints, trust lists and federation trust anchors are managed by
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

    describe("webhook endpoints", () => {
        const path = "/issuer/webhook-endpoints";
        const name = (id: string) => `Webhook endpoint "${id}"`;
        const body = (id: string) => ({
            id,
            name: id,
            url: "http://localhost:8790/events",
            auth: { type: "none" },
        });
        const create = (id: string) =>
            send(admin, "post", path, body(id)).expect(201);

        /** Every way to change the endpoint is refused for the token. */
        async function allRefused(token: string, id: string, role: Role) {
            const state = async () => [
                (await read(`${path}/${id}`)).url,
                (await read(`${path}/${id}/delivery`)).signed,
            ];
            const before = await state();
            for (const attempt of [
                send(token, "patch", `${path}/${id}`, {
                    url: "http://localhost:8791/other",
                }),
                send(token, "post", `${path}/${id}/signing-secret`),
                send(token, "post", `${path}/${id}/resume`),
                send(token, "delete", `${path}/${id}`),
            ]) {
                await refused(attempt, name(id), role);
            }
            expect(await state()).toEqual(before);
        }

        async function changesAccepted(token: string, id: string) {
            await send(token, "patch", `${path}/${id}`, {
                name: "Renamed",
            }).expect(200);
            await send(token, "post", `${path}/${id}/signing-secret`).expect(
                200,
            );
            await send(token, "post", `${path}/${id}/resume`).expect(200);
        }

        async function allAccepted(token: string, id: string) {
            await changesAccepted(token, id);
            await send(token, "delete", `${path}/${id}`).expect(204);
            await send(token, "post", path, body(id)).expect(201);
        }

        /**
         * The token may change the endpoint; deleting it waits for the
         * configuration that names it, not for a role.
         */
        async function acceptedWhileNamed(token: string, id: string) {
            await changesAccepted(token, id);
            const response = await send(
                token,
                "delete",
                `${path}/${id}`,
            ).expect(409);
            expect(response.body.errorCode).toBe("WEBHOOK_ENDPOINT_IN_USE");
        }

        /**
         * Deletes the endpoint although a configuration names it, as releases
         * before the reference check did.
         */
        const deleteNamed = (id: string) =>
            app
                .get(DataSource)
                .getRepository(WebhookEndpointEntity)
                .delete({ tenantId: "root", id });

        test("one a presentation configuration names needs presentation:manage", async () => {
            await create("results");
            await send(
                admin,
                "post",
                "/verifier/config",
                presentationConfig("uses-results", {
                    webhookEndpointId: "results",
                }),
            ).expect(201);

            await allRefused(issuer, "results", Role.Presentations);
            for (const token of [verifier, both, admin]) {
                await acceptedWhileNamed(token, "results");
            }

            // A missing endpoint is still named: creating it anew decides
            // where the events go.
            await deleteNamed("results");
            await refused(
                send(issuer, "post", path, body("results")),
                name("results"),
                Role.Presentations,
            );
            await send(verifier, "post", path, body("results")).expect(201);
        });

        test("one a credential configuration names needs issuance:manage", async () => {
            await create("status");
            await send(admin, "patch", "/issuer/credentials/pid-no-key", {
                webhookEndpointId: "status",
            }).expect(200);

            await allRefused(verifier, "status", Role.Issuances);
            for (const token of [issuer, both, admin]) {
                await acceptedWhileNamed(token, "status");
            }

            await deleteNamed("status");
            await refused(
                send(verifier, "post", path, body("status")),
                name("status"),
                Role.Issuances,
            );
            await send(issuer, "post", path, body("status")).expect(201);
        });

        test("one an offer has named stays with issuance, without its session and when created again", async () => {
            await create("offers");
            const offer = await send(admin, "post", "/issuer/offer", {
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
                webhookEndpointId: "offers",
            }).expect(201);
            const id = offer.body.session;
            const sessions = app.get(DataSource).getRepository(Session);

            await allRefused(verifier, "offers", Role.Issuances);
            await sessions.delete({ id });
            await allRefused(verifier, "offers", Role.Issuances);

            await send(issuer, "delete", `${path}/offers`).expect(204);
            await refused(
                send(verifier, "post", path, body("offers")),
                name("offers"),
                Role.Issuances,
            );
            await send(issuer, "post", path, body("offers")).expect(201);
            await allRefused(verifier, "offers", Role.Issuances);

            // Server state: neither shown nor set through the API.
            const { body: stored } = await request(app.getHttpServer())
                .get(`${path}/offers`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${issuer}`)
                .expect(200);
            expect(JSON.stringify(stored)).not.toMatch(/offerUse|usedBy/i);
            // What is shown is the side recorded on the endpoint.
            expect(stored.sides).toEqual(["issuance"]);
        });

        test("an offer reserves no ID without an endpoint once its session is gone", async () => {
            const offer = await send(admin, "post", "/issuer/offer", {
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
                webhookEndpointId: "invented",
            }).expect(201);
            await refused(
                send(verifier, "post", path, body("invented")),
                name("invented"),
                Role.Issuances,
            );
            await app
                .get(DataSource)
                .getRepository(Session)
                .delete({ id: offer.body.session });
            await create("invented");
            await allAccepted(verifier, "invented");
            expect((await read(`${path}/invented`)).name).toBe("invented");
        });

        test("one a finished issuance session names needs issuance:manage while it is stored", async () => {
            await create("finished");
            const sessions = app.get(DataSource).getRepository(Session);
            const { id } = await sessions.save({
                id: randomUUID(),
                tenantId: "root",
                status: "completed",
                webhookEndpointId: "finished",
            } as Partial<Session>);
            await allRefused(verifier, "finished", Role.Issuances);
            await sessions.delete({ id });
            await allAccepted(verifier, "finished");
        });

        test("use in another tenant does not count", async () => {
            const source = app.get(DataSource);
            await source
                .getRepository(TenantEntity)
                .insert({ id: "elsewhere", name: "Elsewhere" } as never);
            await source.getRepository(PresentationConfig).insert({
                ...presentationConfig("elsewhere", {
                    webhookEndpointId: "same-id",
                }),
                tenantId: "elsewhere",
            } as never);
            await source.getRepository(Session).insert({
                id: randomUUID(),
                tenantId: "elsewhere",
                requestId: "gone",
                status: "active",
                webhookEndpointId: "same-id",
            } as never);
            await source
                .getRepository(WebhookEventEntity)
                .insert(event("same-id", { tenantId: "elsewhere" }));
            await create("same-id");
            await allAccepted(issuer, "same-id");
            expect((await read(`${path}/same-id`)).name).toBe("same-id");
        });

        const event = (endpointId: string, extra: object = {}) =>
            ({
                id: randomUUID(),
                tenantId: "root",
                sequence: 900_000,
                type: "presentation.result",
                occurredAt: new Date(),
                sessionId: null,
                sessionType: "presentation",
                requestId: "gone",
                credentialConfigurationIds: null,
                payload: { type: "presentation.result" },
                webhookEndpointId: endpointId,
                inlineWebhook: null,
                targetKey: `endpoint:${endpointId}`,
                status: "failed",
                attempts: 1,
                nextAttemptAt: new Date(),
                retryUntil: new Date(),
                expiresAt: new Date(Date.now() + 3_600_000),
                ...extra,
            }) as never;

        test.each([
            ["presentation", Role.Presentations, () => [issuer, verifier]],
            ["issuance", Role.Issuances, () => [verifier, issuer]],
        ] as const)(
            "one with stored %s events needs the role of their side, since each can be redelivered",
            async (sessionType, role, callers) => {
                const [other, own] = callers();
                const id = `queue-${sessionType}`;
                await create(id);
                const events = app
                    .get(DataSource)
                    .getRepository(WebhookEventEntity);
                await events.insert(event(id, { sessionType }));
                for (const status of [
                    "failed",
                    "pending",
                    "delivered",
                ] as const) {
                    await events.update({ webhookEndpointId: id }, { status });
                    await allRefused(other, id, role);
                }
                // The side of the events changes the endpoint alone, here
                // one of its own with an event of the same kind.
                await create(`${id}-own`);
                await events.insert(
                    event(`${id}-own`, { sessionType, sequence: 900_001 }),
                );
                await allAccepted(own, `${id}-own`);
                await events.delete({ webhookEndpointId: `${id}-own` });
                // A caller that manages both sides records no side.
                await allAccepted(both, id);
                // An event counts only while it is stored.
                await events.delete({ webhookEndpointId: id });
                await allAccepted(other, id);
                // The side that created it again alone keeps it from then
                // on: it is recorded on the endpoint.
                await allRefused(
                    own,
                    id,
                    role === Role.Issuances
                        ? Role.Presentations
                        : Role.Issuances,
                );
            },
        );

        test("a client limited to some configurations resumes only their failed events", async () => {
            const { body: client } = await send(admin, "post", "/client", {
                clientId: "limited-verifier",
                roles: [Role.Presentations],
                allowedPresentationConfigs: ["uses-results"],
            }).expect(201);
            const limited = await request(app.getHttpServer())
                .post("/api/oauth2/token")
                .trustLocalhost()
                .send({
                    client_id: "limited-verifier",
                    client_secret: client.clientSecret,
                    grant_type: "client_credentials",
                })
                .expect(201);
            await create("mixed");
            const events = app
                .get(DataSource)
                .getRepository(WebhookEventEntity);
            await events.insert([
                event("mixed", { sequence: 900_001 }),
                event("mixed", {
                    sequence: 900_002,
                    requestId: "uses-results",
                }),
            ]);

            const { body: result } = await send(
                limited.body.access_token,
                "post",
                `${path}/mixed/resume`,
            ).expect(200);

            expect(result).toEqual({ resumed: false, pending: 1 });
            const other = await events.findOneByOrFail({ sequence: 900_001 });
            expect(other.status).toBe("failed");
        });

        test("one an open presentation session names needs presentation:manage until it ends", async () => {
            await create("open-request");
            const sessions = app.get(DataSource).getRepository(Session);
            const { id } = await sessions.save({
                id: randomUUID(),
                tenantId: "root",
                requestId: "gone",
                status: "active",
                webhookEndpointId: "open-request",
            } as Partial<Session>);

            await allRefused(issuer, "open-request", Role.Presentations);
            await sessions.update({ id }, { status: "completed" } as object);
            await allAccepted(issuer, "open-request");
        });

        test("an unreferenced one is open to either role, and stays with the one that creates it again alone", async () => {
            await create("unused");
            await allAccepted(issuer, "unused");
            await allRefused(verifier, "unused", Role.Issuances);

            await create("unused-too");
            await allAccepted(verifier, "unused-too");
            await allRefused(issuer, "unused-too", Role.Presentations);
        });

        describe("sides recorded on the endpoint", () => {
            /** Creates offers and manages nothing. */
            let offers: string;

            beforeAll(async () => {
                offers = await clientToken(app, admin, "only-offers", [
                    Role.IssuanceOffer,
                ]);
            });

            const sidesOf = async (id: string) =>
                (await read(`${path}/${id}`)).sides;
            const offer = (token: string, webhookEndpointId: string) =>
                send(token, "post", "/issuer/offer", {
                    response_type: "uri",
                    credentialConfigurationIds: ["pid-no-key"],
                    flow: "pre_authorized_code",
                    webhookEndpointId,
                });
            const sideEntries = async () =>
                (
                    await read(
                        "/admin/audit-logs/search?actionType=webhook_endpoint_updated&pageSize=100",
                    )
                ).items;

            test("one created with one manage role is recorded for its side, one created with both for none", async () => {
                const own = await send(
                    verifier,
                    "post",
                    path,
                    body("verifier-own"),
                ).expect(201);
                expect(own.body.sides).toEqual(["presentation"]);
                // Before any configuration names it.
                await allRefused(issuer, "verifier-own", Role.Presentations);

                for (const [token, id] of [
                    [both, "created-by-both"],
                    [admin, "created-by-admin"],
                ]) {
                    const created = await send(
                        token,
                        "post",
                        path,
                        body(id),
                    ).expect(201);
                    expect(created.body.sides).toEqual([]);
                }
            });

            test("an offer cannot take one recorded for the presentation side alone", async () => {
                // Also when the test above did not run.
                await send(verifier, "post", path, body("verifier-own"));
                expect(await sidesOf("verifier-own")).toEqual(["presentation"]);
                await refused(
                    offer(offers, "verifier-own"),
                    name("verifier-own"),
                    Role.Presentations,
                );

                // Nothing is kept: no session, and the presentation side
                // still changes the endpoint alone.
                const sessions = app.get(DataSource).getRepository(Session);
                expect(
                    await sessions.countBy({
                        webhookEndpointId: "verifier-own",
                    }),
                ).toBe(0);
                await send(verifier, "patch", `${path}/verifier-own`, {
                    name: "Still for presentations",
                }).expect(200);
                expect(await sidesOf("verifier-own")).toEqual(["presentation"]);

                // A caller that manages presentations shares it with
                // issuance. From then on every offer may name it.
                await offer(admin, "verifier-own").expect(201);
                expect(await sidesOf("verifier-own")).toEqual([
                    "issuance",
                    "presentation",
                ]);
                await offer(offers, "verifier-own").expect(201);
                await allRefused(verifier, "verifier-own", Role.Issuances);
            });

            test("the manage role that first changes one of no side keeps it for its side", async () => {
                await create("first-change");
                // A caller that manages both sides records none.
                const described = await send(
                    admin,
                    "patch",
                    `${path}/first-change`,
                    { description: "For whoever needs it" },
                ).expect(200);
                expect(described.body.sides).toEqual([]);

                const moved = await send(
                    verifier,
                    "patch",
                    `${path}/first-change`,
                    { url: "http://localhost:8791/moved" },
                )
                    .set("X-Request-Id", "sides-change-1")
                    .expect(200);

                expect(moved.body.sides).toEqual(["presentation"]);
                expect(await sideEntries()).toContainEqual(
                    expect.objectContaining({
                        actorId: "only-verifier",
                        requestId: "sides-change-1",
                        changedFields: ["sides"],
                        before: { id: "first-change", sides: [] },
                        after: { id: "first-change", sides: ["presentation"] },
                    }),
                );
                await allRefused(issuer, "first-change", Role.Presentations);
                // Issuance no longer sends to the address it did not choose.
                await refused(
                    offer(offers, "first-change"),
                    name("first-change"),
                    Role.Presentations,
                );
            });

            test("a new signing secret keeps it too; a resume and a request that changes nothing do not", async () => {
                await create("rekeyed");
                await send(
                    issuer,
                    "post",
                    `${path}/rekeyed/signing-secret`,
                ).expect(200);
                expect(await sidesOf("rekeyed")).toEqual(["issuance"]);
                await allRefused(verifier, "rekeyed", Role.Issuances);

                await create("resumed");
                // Nothing is paused and nothing has failed: nothing is sent.
                await send(verifier, "post", `${path}/resumed/resume`).expect(
                    200,
                );
                await send(verifier, "patch", `${path}/resumed`, {
                    name: "resumed",
                }).expect(200);
                expect(await sidesOf("resumed")).toEqual([]);
                // So the offers of the other side still name it.
                await offer(offers, "resumed").expect(201);
            });

            test("an offer records the issuance side, also on one of no side that a presentation configuration names", async () => {
                await create("shared");
                await send(
                    admin,
                    "post",
                    "/verifier/config",
                    presentationConfig("uses-shared", {
                        webhookEndpointId: "shared",
                    }),
                ).expect(201);
                // The backend of the tenant: it creates offers and
                // presentation requests and manages neither side.
                const backend = await clientToken(app, admin, "shop-backend", [
                    Role.IssuanceOffer,
                    Role.PresentationRequest,
                ]);

                await offer(backend, "shared")
                    .set("X-Request-Id", "sides-offer-1")
                    .expect(201);

                expect(await sidesOf("shared")).toEqual(["issuance"]);
                expect(await sideEntries()).toContainEqual(
                    expect.objectContaining({
                        actorId: "shop-backend",
                        requestId: "sides-offer-1",
                        changedFields: ["sides"],
                        before: { id: "shared", sides: [] },
                        after: { id: "shared", sides: ["issuance"] },
                    }),
                );
                // Both sides use it now.
                await allRefused(verifier, "shared", Role.Issuances);
                await allRefused(issuer, "shared", Role.Presentations);
            });

            test("one created again under an ID that an offer named is recorded for issuance", async () => {
                await create("named-before");
                await offer(admin, "named-before").expect(201);
                await send(admin, "delete", `${path}/named-before`).expect(204);

                const again = await send(
                    admin,
                    "post",
                    path,
                    body("named-before"),
                ).expect(201);

                expect(again.body.sides).toEqual(["issuance"]);
            });

            test("a request cannot set the sides", async () => {
                await send(admin, "post", path, {
                    ...body("set-by-request"),
                    sides: ["presentation"],
                }).expect(400);
                await create("set-by-request");
                await send(admin, "patch", `${path}/set-by-request`, {
                    sides: ["presentation"],
                }).expect(400);
                expect(await sidesOf("set-by-request")).toEqual([]);
            });
        });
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
            const { status } = await send(
                verifier,
                "delete",
                "/trust-list/unused",
            );
            expect(status).toBe(204);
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
            const { status } = await send(
                issuer,
                "delete",
                `${path}/unused-ta`,
            );
            expect(status).toBe(204);
        });
    });
});
