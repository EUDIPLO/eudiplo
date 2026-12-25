import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import request from "supertest";
import { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import {
    SESSION_SETTINGS,
    type SessionSettings,
} from "../../src/session/session-settings.js";
import { ResponseType } from "../../src/verifier/oid4vp/dto/presentation-request.dto.js";
import { clientToken, getToken, setupIssuanceTestApp } from "../utils.js";

describe("Session list filters and search", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let issuance: { session: string; uri: string };
    let presentation: { session: string; uri: string; crossDeviceUri: string };

    const list = (query: string, token = authToken) =>
        request(app.getHttpServer())
            .get(`/session?${query}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${token}`);
    const ids = async (query: string) =>
        (await list(query).expect(200)).body.items.map(
            (item: { id: string }) => item.id,
        );

    beforeAll(async () => {
        // tenant:admin: the retention test removes data sooner than the
        // defaults do.
        ({ app, authToken } = await setupIssuanceTestApp({
            extraRoles: [Role.TenantAdmin],
        }));
        issuance = (
            await request(app.getHttpServer())
                .post("/issuer/offer")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    response_type: "uri",
                    credentialConfigurationIds: ["pid-no-key"],
                    flow: "pre_authorized_code",
                    reference: "order-4711",
                })
                .expect(201)
        ).body;
        // SQLite stores timestamps with second precision. Start the next
        // session in a later second so sorting by updatedAt is not a tie.
        await new Promise((resolve) =>
            setTimeout(resolve, 1010 - (Date.now() % 1000)),
        );
        presentation = (
            await request(app.getHttpServer())
                .post("/verifier/offer")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    response_type: ResponseType.URI,
                    requestId: "pid",
                    reference: "case-42",
                })
                .expect(201)
        ).body;
    });

    afterAll(async () => {
        await app?.close();
    });

    test("returns the reference and the new summary fields", async () => {
        const { body } = await list(`q=order-4711`).expect(200);
        expect(body.items).toEqual([
            expect.objectContaining({
                id: issuance.session,
                status: "active",
                reference: "order-4711",
                requestId: null,
                failureCode: null,
                updatedAt: expect.any(String),
            }),
        ]);
        const detail = await request(app.getHttpServer())
            .get(`/session/${issuance.session}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        expect(detail.body).toMatchObject({
            reference: "order-4711",
            credentialConfigurationIds: ["pid-no-key"],
        });
    });

    test("counts sessions per type and status, within the caller's scope", async () => {
        const stats = (token: string) =>
            request(app.getHttpServer())
                .get("/session/stats")
                .trustLocalhost()
                .set("Authorization", `Bearer ${token}`)
                .expect(200)
                .then((response) => response.body);
        const oneActive = {
            total: 1,
            byStatus: {
                active: 1,
                fetched: 0,
                completed: 0,
                expired: 0,
                failed: 0,
                cancelled: 0,
            },
            failureCodes: [],
            lastCompletedAt: null,
        };

        expect(await stats(authToken)).toEqual({
            issuance: oneActive,
            presentation: oneActive,
            retention: expect.objectContaining({
                ttlSeconds: expect.any(Number),
                cleanupMode: "full",
                keepIssuanceRecords: true,
            }),
        });

        const verifierToken = await clientToken(
            app,
            authToken,
            "stats-verifier",
            [Role.PresentationRequest],
        );
        expect(await stats(verifierToken)).toEqual({
            presentation: oneActive,
            retention: expect.objectContaining({
                ttlSeconds: expect.any(Number),
                cleanupMode: "full",
                keepIssuanceRecords: true,
            }),
        });

        const config = app.get(ConfigService);
        const otherToken = await getToken(
            app,
            config.getOrThrow("AUTH_CLIENT_ID"),
            config.getOrThrow("AUTH_CLIENT_SECRET"),
            "stats-other",
        );
        const otherStats = await stats(otherToken);
        expect(otherStats.issuance.total).toBe(0);
        expect(otherStats.presentation.total).toBe(0);
    });

    test("counts only sessions created in the requested time range", async () => {
        const stats = (query: string) =>
            request(app.getHttpServer())
                .get(`/session/stats?${query}`)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`);
        const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
        const yesterday = new Date(Date.now() - 86_400_000).toISOString();

        const { body } = await stats(
            `createdFrom=${encodeURIComponent(tomorrow)}`,
        ).expect(200);
        expect(body.issuance.total).toBe(0);
        expect(body.presentation.total).toBe(0);

        const recent = await stats(
            `createdFrom=${encodeURIComponent(yesterday)}&createdTo=${encodeURIComponent(tomorrow)}`,
        ).expect(200);
        expect(recent.body.issuance.total).toBe(1);
        expect(recent.body.presentation.total).toBe(1);

        for (const query of [
            `createdFrom=${encodeURIComponent(tomorrow)}&createdTo=${encodeURIComponent(yesterday)}`,
            "createdFrom=yesterday",
            "status=failed",
        ])
            expect((await stats(query)).status).toBe(400);
    });

    test("reports the retention the tenant keeps sessions for", async () => {
        const retention = async () =>
            (
                await request(app.getHttpServer())
                    .get("/session/stats")
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(200)
            ).body.retention;
        const sessionConfig = () =>
            request(app.getHttpServer())
                .put("/session-config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`);
        const defaults = app.get<SessionSettings>(SESSION_SETTINGS);

        try {
            await sessionConfig()
                .send({ ttlSeconds: 7200, cleanupMode: "anonymize" })
                .expect(200);
            await sessionConfig()
                .send({
                    evidenceRetentionSeconds: 31536000,
                    logRetentionSeconds: 600,
                })
                .expect(200);
            expect(await retention()).toEqual({
                ttlSeconds: 7200,
                cleanupMode: "anonymize",
                evidenceRetentionSeconds: 31536000,
                logRetentionSeconds: 600,
                keepIssuanceRecords: defaults.defaultKeepIssuanceRecords,
            });
            // null resets one field to the default, the others stay.
            await sessionConfig()
                .send({ logRetentionSeconds: null })
                .expect(200);
            expect(await retention()).toMatchObject({
                evidenceRetentionSeconds: 31536000,
                logRetentionSeconds: defaults.defaultLogRetentionSeconds,
            });
        } finally {
            await request(app.getHttpServer())
                .delete("/session-config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .expect(204);
        }

        expect(await retention()).toEqual({
            ttlSeconds: defaults.defaultTtlSeconds,
            cleanupMode: defaults.defaultCleanupMode,
            evidenceRetentionSeconds:
                defaults.defaultEvidenceRetentionSeconds ??
                defaults.defaultTtlSeconds,
            logRetentionSeconds: defaults.defaultLogRetentionSeconds,
            keepIssuanceRecords: defaults.defaultKeepIssuanceRecords,
        });
    });

    test("finds the session behind a pasted offer or request link", async () => {
        expect(await ids(`q=${encodeURIComponent(issuance.uri)}`)).toEqual([
            issuance.session,
        ]);
        for (const link of [presentation.uri, presentation.crossDeviceUri])
            expect(await ids(`q=${encodeURIComponent(link)}`)).toEqual([
                presentation.session,
            ]);
        expect(await ids(`q=${issuance.session.slice(0, 8)}`)).toContain(
            issuance.session,
        );
    });

    test("filters by configuration, type, status and time", async () => {
        expect(await ids("credentialConfigurationId=pid-no-key")).toEqual([
            issuance.session,
        ]);
        expect(await ids("requestId=pid")).toEqual([presentation.session]);
        expect(
            await ids("type=presentation&status=active&status=fetched"),
        ).toEqual([presentation.session]);
        expect(
            await ids(
                `createdFrom=${new Date(Date.now() + 60_000).toISOString()}`,
            ),
        ).toEqual([]);
        const updatedSince =
            "updatedFrom=2020-01-01T00:00:00Z&sortBy=updatedAt";
        expect(await ids(`${updatedSince}&sortOrder=asc`)).toEqual([
            issuance.session,
            presentation.session,
        ]);
        expect(await ids(`${updatedSince}&sortOrder=desc`)).toEqual([
            presentation.session,
            issuance.session,
        ]);
    });

    test.each([
        "createdFrom=2026-10-02T10:00:00Z&createdTo=2026-10-02T08:00:00Z",
        "updatedFrom=yesterday",
        "status=pending",
        "id=order-4711",
        "sortBy=reference",
        `requestId=${"a".repeat(256)}`,
        "tenantId=other",
    ])("rejects an invalid query: %s", async (query) => {
        expect((await list(query)).status).toBe(400);
    });

    test("never returns sessions of another tenant", async () => {
        const config = app.get(ConfigService);
        const otherToken = await getToken(
            app,
            config.getOrThrow("AUTH_CLIENT_ID"),
            config.getOrThrow("AUTH_CLIENT_SECRET"),
            "other",
        );
        for (const query of [
            "",
            "q=order-4711",
            `q=${encodeURIComponent(issuance.uri)}`,
            `q=${encodeURIComponent(presentation.crossDeviceUri)}`,
            "credentialConfigurationId=pid-no-key",
            "requestId=pid",
        ]) {
            const { body } = await list(query, otherToken).expect(200);
            expect(body).toMatchObject({ total: 0, items: [] });
        }
    });

    test("rejects an over-long reference on both offer types", async () => {
        const reference = "x".repeat(256);
        const issuanceOffer = await request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
                reference,
            });
        const presentationOffer = await request(app.getHttpServer())
            .post("/verifier/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: ResponseType.URI,
                requestId: "pid",
                reference,
            });
        expect(issuanceOffer.status).toBe(400);
        expect(presentationOffer.status).toBe(400);
    });
});
