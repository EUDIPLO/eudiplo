import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
    AUDIT_LOG_SETTINGS,
    type AuditLogSettings,
} from "../../src/audit-log/access-audit.service.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import { ResponseType } from "../../src/verifier/oid4vp/dto/presentation-request.dto.js";
import { TEST_TRUST_LIST_SCHEME } from "../trust-list/trust-list-scheme.fixture.js";
import { setupIssuanceTestApp } from "../utils.js";

interface Entry {
    actionType: string;
    actorType: string;
    actorId?: string;
    changedFields?: string[];
    after?: Record<string, unknown>;
}

describe("Audit log of reads, refused requests and management objects", () => {
    let app: INestApplication<App>;
    let adminToken: string;
    let adminClientId: string;
    let sessionId: string;
    let limitedToken: string;
    let settings: AuditLogSettings;
    const limitedSecret: { value?: string } = {};

    const server = () => request(app.getHttpServer());
    const entries = async (query: string): Promise<Entry[]> =>
        (
            await server()
                .get(`/admin/audit-logs?${query}`)
                .set("Authorization", `Bearer ${adminToken}`)
                .expect(200)
        ).body;

    beforeAll(async () => {
        const context = await setupIssuanceTestApp({
            extraRoles: [Role.AuditRead],
            exceptionFilter: true,
        });
        app = context.app;
        adminToken = context.authToken;
        settings = app.get<AuditLogSettings>(AUDIT_LOG_SETTINGS);
        settings.reads = true;

        const me = await server()
            .get("/auth/me")
            .set("Authorization", `Bearer ${adminToken}`)
            .expect(200);
        adminClientId = me.body.subject;

        sessionId = (
            await server()
                .post("/verifier/offer")
                .set("Authorization", `Bearer ${adminToken}`)
                .send({ response_type: ResponseType.URI, requestId: "pid" })
                .expect(201)
        ).body.session;

        // A client of the tenant that may manage key chains, not sessions.
        const limited = (
            await server()
                .post("/client")
                .set("Authorization", `Bearer ${adminToken}`)
                .send({ clientId: "audit-keys-only", roles: [Role.Keys] })
                .expect(201)
        ).body;
        limitedSecret.value = limited.clientSecret;
        limitedToken = (
            await server()
                .post("/api/oauth2/token")
                .send({
                    client_id: "audit-keys-only",
                    client_secret: limited.clientSecret,
                    grant_type: "client_credentials",
                })
                .expect(201)
        ).body.access_token;
    });

    afterAll(async () => {
        await app?.close();
    });

    test("records an allowed and a refused read of a session", async () => {
        await server()
            .get(`/session/${sessionId}`)
            .set("Authorization", `Bearer ${adminToken}`)
            .expect(200);
        await server()
            .get(`/session/${sessionId}`)
            .set("Authorization", `Bearer ${limitedToken}`)
            .expect(403);

        expect(await entries("actionType=session_read")).toEqual([
            expect.objectContaining({
                actorType: "client",
                actorId: adminClientId,
                after: { sessionId, outcome: "allowed" },
            }),
        ]);
        expect(
            await entries("actionType=access_denied&actorId=audit-keys-only"),
        ).toEqual([
            expect.objectContaining({
                actorType: "client",
                after: expect.objectContaining({
                    status: 403,
                    method: "GET",
                    route: "/session/:id",
                    reason: expect.stringContaining("Missing role"),
                }),
            }),
        ]);
    });

    test("records reads of an unknown session and of the session logs", async () => {
        await server()
            .get("/session/does-not-exist")
            .set("Authorization", `Bearer ${adminToken}`)
            .expect(404);
        await server()
            .get(`/session/${sessionId}/logs`)
            .set("Authorization", `Bearer ${adminToken}`)
            .expect(200);

        expect(
            (await entries("actionType=session_read")).map((e) => e.after),
        ).toContainEqual({
            sessionId: "does-not-exist",
            outcome: "not_found",
            status: 404,
        });
        // Who read this session: search by its ID.
        expect(
            (await entries(`q=${sessionId}`)).map((e) => e.actionType),
        ).toEqual(
            expect.arrayContaining(["session_read", "session_logs_read"]),
        );
        expect(await entries("actionType=session_logs_read")).toEqual([
            expect.objectContaining({
                after: { sessionId, outcome: "allowed" },
            }),
        ]);
    });

    test("records no reads with AUDIT_LOG_READS off", async () => {
        // A session no earlier read recorded, so suppression cannot hide one.
        const unread = (
            await server()
                .post("/verifier/offer")
                .set("Authorization", `Bearer ${adminToken}`)
                .send({ response_type: ResponseType.URI, requestId: "pid" })
                .expect(201)
        ).body.session;
        settings.reads = false;
        try {
            await server()
                .get(`/session/${unread}`)
                .set("Authorization", `Bearer ${adminToken}`)
                .expect(200);
        } finally {
            settings.reads = true;
        }
        expect(await entries(`q=${unread}`)).toEqual([]);
    });

    test("records repeated identical denials once", async () => {
        for (let i = 0; i < 3; i++) {
            await server()
                .get("/session")
                .set("Authorization", `Bearer ${limitedToken}`)
                .expect(403);
        }
        const denied = (
            await entries("actionType=access_denied&actorId=audit-keys-only")
        ).filter((entry) => entry.after?.route === "/session");
        expect(denied).toHaveLength(1);
    });

    test("records a failed client authentication without the secret", async () => {
        await server()
            .post("/api/oauth2/token")
            .send({
                client_id: "audit-keys-only",
                client_secret: "not-the-secret",
                grant_type: "client_credentials",
            })
            .expect(401);

        const failed = await entries("actionType=client_authentication_failed");
        expect(failed).toEqual([
            expect.objectContaining({
                actorType: "client",
                actorId: "audit-keys-only",
                after: { reason: "Invalid client credentials" },
            }),
        ]);
        const all = JSON.stringify(await entries("limit=500"));
        expect(all).not.toContain("not-the-secret");
        expect(all).not.toContain(limitedSecret.value);
    });

    test("records key chain and client changes", async () => {
        const keyChainId = (
            await server()
                .post("/key-chain")
                .set("Authorization", `Bearer ${limitedToken}`)
                .send({
                    type: "standalone",
                    usageType: "attestation",
                    kmsProvider: "db",
                    description: "Audited",
                })
                .expect(201)
        ).body.id;
        await server()
            .delete(`/key-chain/${keyChainId}`)
            .set("Authorization", `Bearer ${limitedToken}`)
            .expect(204);
        await server()
            .patch("/client/audit-keys-only")
            .set("Authorization", `Bearer ${adminToken}`)
            .send({ description: "Key chains only" })
            .expect(200);

        // SQLite stores whole seconds: entries of one second come in any order.
        const keyChainEntries = (await entries("objectType=key_chain")).filter(
            (entry) => entry.after?.id === keyChainId,
        );
        expect(keyChainEntries).toHaveLength(2);
        expect(keyChainEntries).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    actionType: "key_chain_deleted",
                    actorId: "audit-keys-only",
                    after: { id: keyChainId },
                }),
                expect.objectContaining({
                    actionType: "key_chain_created",
                    actorId: "audit-keys-only",
                    changedFields: [
                        "description",
                        "kmsProvider",
                        "type",
                        "usageType",
                    ],
                    after: { id: keyChainId },
                }),
            ]),
        );
        expect(
            (await entries("objectType=client")).map((e) => [
                e.actionType,
                e.after,
                e.changedFields,
            ]),
        ).toEqual(
            expect.arrayContaining([
                ["client_updated", { id: "audit-keys-only" }, ["description"]],
                [
                    "client_created",
                    { id: "audit-keys-only" },
                    ["clientId", "roles"],
                ],
            ]),
        );
    });

    test("records the session list and the credential status of a session", async () => {
        await server()
            .get("/session")
            .set("Authorization", `Bearer ${adminToken}`)
            .expect(200);
        await server()
            .get(`/session/${sessionId}/credential-status`)
            .set("Authorization", `Bearer ${adminToken}`)
            .expect(200);

        expect(await entries("actionType=session_listed")).toEqual([
            expect.objectContaining({ after: { outcome: "allowed" } }),
        ]);
        expect(
            await entries("actionType=session_credential_status_read"),
        ).toEqual([
            expect.objectContaining({
                after: { sessionId, outcome: "allowed" },
            }),
        ]);
    });

    test("records a 403 a handler answers, with its route and reason", async () => {
        // The admin may manage clients, but not grant a role it lacks: the
        // handler refuses, not RolesGuard.
        await server()
            .patch("/client/audit-keys-only")
            .set("Authorization", `Bearer ${adminToken}`)
            .send({ roles: [Role.Tenants] })
            .expect(403);

        const denied = (
            await entries(`actionType=access_denied&actorId=${adminClientId}`)
        ).map((entry) => entry.after);
        expect(denied).toEqual([
            expect.objectContaining({
                status: 403,
                method: "PATCH",
                route: "/client/:id",
            }),
        ]);
        expect(denied[0]?.reason).not.toContain("Missing role");
    });

    test("records a key chain rotation and a client secret rotation", async () => {
        const keyChainId = (
            await server()
                .post("/key-chain")
                .set("Authorization", `Bearer ${limitedToken}`)
                .send({
                    type: "standalone",
                    usageType: "attestation",
                    kmsProvider: "db",
                })
                .expect(201)
        ).body.id;
        await server()
            .post(`/key-chain/${keyChainId}/rotate?withdrawReplacedKey=true`)
            .set("Authorization", `Bearer ${limitedToken}`)
            .expect(204);
        await server()
            .post("/client/audit-keys-only/rotate-secret")
            .set("Authorization", `Bearer ${adminToken}`)
            .expect(201);

        expect(await entries("actionType=key_chain_rotated")).toEqual([
            expect.objectContaining({
                after: { id: keyChainId, withdrawReplacedKey: true },
            }),
        ]);
        expect(await entries("actionType=client_secret_rotated")).toEqual([
            expect.objectContaining({
                actorId: adminClientId,
                after: { id: "audit-keys-only" },
            }),
        ]);
    });

    test("records trust list changes", async () => {
        const keyChainId = (
            await server()
                .post("/key-chain")
                .set("Authorization", `Bearer ${adminToken}`)
                .send({
                    type: "standalone",
                    usageType: "trustList",
                    kmsProvider: "db",
                })
                .expect(201)
        ).body.id;
        const newKeyChain = async (usageType: string) =>
            (
                await server()
                    .post("/key-chain")
                    .set("Authorization", `Bearer ${adminToken}`)
                    .send({ type: "standalone", usageType, kmsProvider: "db" })
                    .expect(201)
            ).body.id as string;
        const body = {
            id: "audit-trust-list",
            description: "Audited",
            keyChainId,
            scheme: TEST_TRUST_LIST_SCHEME,
            entities: [
                {
                    type: "internal",
                    issuerKeyChainId: await newKeyChain("attestation"),
                    revocationKeyChainId: await newKeyChain("statusList"),
                    info: {
                        name: "Provider",
                        contactUri: "info@example.com",
                        website: "https://example.com/",
                        lang: "en",
                    },
                },
            ],
        };
        await server()
            .post("/trust-list")
            .set("Authorization", `Bearer ${adminToken}`)
            .send(body)
            .expect(201);
        await server()
            .put("/trust-list/audit-trust-list")
            .set("Authorization", `Bearer ${adminToken}`)
            .send({ ...body, description: "Changed" })
            .expect(200);
        await server()
            .delete("/trust-list/audit-trust-list")
            .set("Authorization", `Bearer ${adminToken}`)
            .expect(204);

        const trustList = await entries("objectType=trust_list");
        expect(
            trustList.map((entry) => [entry.actionType, entry.after]),
        ).toEqual(
            expect.arrayContaining([
                ["trust_list_created", { id: "audit-trust-list" }],
                ["trust_list_updated", { id: "audit-trust-list" }],
                ["trust_list_deleted", { id: "audit-trust-list" }],
            ]),
        );
        expect(
            trustList.find((entry) => entry.actionType === "trust_list_created")
                ?.changedFields,
        ).toEqual(["description", "entities", "id", "keyChainId", "scheme"]);
    });
});
