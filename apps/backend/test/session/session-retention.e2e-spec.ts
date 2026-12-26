import { INestApplication } from "@nestjs/common";
import { decodeStatusListJwt } from "@owf/token-status-list";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { AuthenticSourceAuthorizationEntity } from "../../src/issuer/authentic-sources/entities/authentic-source-authorization.entity.js";
import { StatusListService } from "../../src/issuer/status-list/status-list.service.js";
import { CleanupSessions } from "../../src/session/application/cleanup-sessions.js";
import { Session } from "../../src/session/entities/session.entity.js";
import { clientToken, setupIssuanceTestApp } from "../utils.js";

const STATUS_CONFIG = "retention-e2e";

describe("Session retention: issuance records and legal holds", () => {
    let app: INestApplication<App>;
    let authToken: string;
    /** A tenant:admin client of the root tenant: sets legal holds. */
    let adminToken: string;
    let listId: string;

    const api = () => request(app.getHttpServer());
    const auth = (token = adminToken) => `Bearer ${token}`;

    async function offer(reference: string): Promise<string> {
        const { body } = await api()
            .post("/issuer/offer")
            .set("Authorization", auth())
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
                reference,
            })
            .expect(201);
        return body.session;
    }

    /** Let the TTL of the session pass and run the retention job. */
    async function ageAndCleanUp(sessionId: string) {
        await app
            .get(DataSource)
            .getRepository(Session)
            .update(sessionId, {
                createdAt: new Date(Date.now() - 400 * 24 * 3600 * 1000),
            });
        await app.get(CleanupSessions).execute();
    }

    const stored = (id: string) =>
        app.get(DataSource).getRepository(Session).findOneBy({ id });

    beforeAll(async () => {
        // The root client is a tenant admin: it sets legal holds.
        ({ app, authToken } = await setupIssuanceTestApp({
            extraRoles: [Role.TenantAdmin],
            // As in production: 404 for missing sessions and holds.
            exceptionFilter: true,
        }));
        adminToken = authToken;
        // Publish status changes at once, so a test can read them from the list.
        await api()
            .put("/status-list-config")
            .set("Authorization", auth())
            .send({ immediateUpdate: true })
            .expect(200);
        const list = await api()
            .post("/status-lists")
            .set("Authorization", auth())
            .send({
                credentialConfigurationId: STATUS_CONFIG,
                bits: 1,
                capacity: 1000,
            })
            .expect(201);
        listId = list.body.id;
    });

    afterAll(async () => {
        await app?.close();
    });

    test("removes authentic source authorizations with the claims of their session", async () => {
        const authorizations = app
            .get(DataSource)
            .getRepository(AuthenticSourceAuthorizationEntity);
        const authorize = (sessionId: string) =>
            authorizations.save(
                authorizations.create({
                    tenantId: "root",
                    sessionId,
                    sourceId: "registry",
                    authSession: `auth-${sessionId}`,
                    stateHash: `state-${sessionId}`,
                    browserHash: "browser",
                    status: "authorized",
                    request: { codeVerifier: "v", nonce: "n" },
                    token: null,
                    expiresAt: new Date(Date.now() + 3600 * 1000),
                } as never),
            );
        const old = await offer("authentic-source-old");
        const recent = await offer("authentic-source-recent");
        // A kept issuance record: the session stays, only its claims go, so
        // no cascade on delete removes the row.
        await app
            .get(StatusListService)
            .createEntry({ tenantId: "root", id: old } as never, STATUS_CONFIG);
        await authorize(old);
        await authorize(recent);

        await ageAndCleanUp(old);

        expect(await stored(old)).not.toBeNull();
        const left = await authorizations.findBy({ tenantId: "root" });
        expect(left.map((row) => row.sessionId)).toEqual([recent]);
    });

    test("keeps an issuance session with status entries: no delete, anonymized after the TTL, still revocable", async () => {
        const sessionId = await offer("order-record");
        await app
            .get(StatusListService)
            .createEntry(
                { tenantId: "root", id: sessionId } as never,
                STATUS_CONFIG,
            );

        const detail = await api()
            .get(`/session/${sessionId}`)
            .set("Authorization", auth())
            .expect(200);
        expect(detail.body.deletionProtection).toEqual(["issuance_record"]);
        const listed = await api()
            .get("/session?q=order-record")
            .set("Authorization", auth())
            .expect(200);
        expect(listed.body.items[0].deletionProtection).toEqual([
            "issuance_record",
        ]);

        const refused = await api()
            .delete(`/session/${sessionId}`)
            .set("Authorization", auth())
            .expect(409);
        expect(refused.body.message).toMatch(/issuance record is kept/);
        expect(await stored(sessionId)).not.toBeNull();

        await ageAndCleanUp(sessionId);
        const anonymized = await stored(sessionId);
        expect(anonymized).toMatchObject({
            id: sessionId,
            reference: "order-record",
            credentialPayload: null,
            offer: null,
        });

        await api()
            .post("/session/revoke")
            .set("Authorization", auth())
            .send({ sessionId, status: 1 })
            .expect(204);
        const status = await api()
            .get(`/session/${sessionId}/credential-status`)
            .set("Authorization", auth())
            .expect(200);
        expect(status.body).toEqual([expect.objectContaining({ status: 1 })]);
    });

    test("deletes an issuance session without status entries as before", async () => {
        const sessionId = await offer("order-plain");
        const detail = await api()
            .get(`/session/${sessionId}`)
            .set("Authorization", auth())
            .expect(200);
        expect(detail.body.deletionProtection).toEqual([]);
        await ageAndCleanUp(sessionId);
        expect(await stored(sessionId)).toBeNull();
    });

    test("a legal hold on a reference keeps its sessions until it is lifted, and both are audited", async () => {
        const sessionId = await offer("case-hold");
        const { body: hold } = await api()
            .post("/legal-hold")
            .set("Authorization", auth())
            .send({ reference: "case-hold", reason: "case 2026-114" })
            .expect(201);
        expect(hold).toMatchObject({
            reference: "case-hold",
            sessionId: null,
            reason: "case 2026-114",
        });

        await api()
            .delete(`/session/${sessionId}`)
            .set("Authorization", auth())
            .expect(409);
        await ageAndCleanUp(sessionId);
        const kept = await stored(sessionId);
        expect(kept?.offer).not.toBeNull();
        expect(kept?.credentialPayload).not.toBeNull();

        const holds = await api()
            .get("/legal-hold")
            .set("Authorization", auth())
            .expect(200);
        expect(holds.body.map((h: { id: string }) => h.id)).toContain(hold.id);

        await api()
            .delete(`/legal-hold/${hold.id}`)
            .set("Authorization", auth())
            .expect(204);
        await api()
            .delete(`/legal-hold/${hold.id}`)
            .set("Authorization", auth())
            .expect(404);
        await app.get(CleanupSessions).execute();
        expect(await stored(sessionId)).toBeNull();

        const audit = await api()
            .get("/admin/audit-logs?objectType=legal_hold")
            .set("Authorization", auth())
            .expect(200);
        expect(
            audit.body.map((e: { actionType: string }) => e.actionType),
        ).toEqual(
            expect.arrayContaining(["legal_hold_set", "legal_hold_lifted"]),
        );
    });

    test("a legal hold names one session of the tenant, and exactly one target", async () => {
        const sessionId = await offer("case-session-hold");
        await api()
            .post("/legal-hold")
            .set("Authorization", auth())
            .send({ sessionId: "not-a-uuid", reason: "x" })
            .expect(400);
        await api()
            .post("/legal-hold")
            .set("Authorization", auth())
            .send({
                sessionId: "00000000-0000-4000-8000-000000000000",
                reason: "x",
            })
            .expect(404);
        await api()
            .post("/legal-hold")
            .set("Authorization", auth())
            .send({ sessionId, reference: "both", reason: "x" })
            .expect(400);
        const requestedId =
            app.get(DataSource).options.type === "postgres"
                ? sessionId.toUpperCase()
                : sessionId;
        const { body: hold } = await api()
            .post("/legal-hold")
            .set("Authorization", auth())
            .send({ sessionId: requestedId, reason: "x" })
            .expect(201);
        expect(hold.sessionId).toBe(sessionId);
        const detail = await api()
            .get(`/session/${sessionId}`)
            .set("Authorization", auth())
            .expect(200);
        expect(detail.body.deletionProtection).toEqual(["legal_hold"]);
    });

    test("only tenant admins set and lift legal holds", async () => {
        const offerer = await clientToken(app, authToken, "retention-offerer", [
            Role.IssuanceOffer,
        ]);
        await api()
            .post("/legal-hold")
            .set("Authorization", auth(offerer))
            .send({ reference: "x", reason: "x" })
            .expect(403);
        await api()
            .get("/legal-hold")
            .set("Authorization", auth(offerer))
            .expect(403);
    });

    test("only tenant admins change keepIssuanceRecords; once off, a record is deleted; changes are audited", async () => {
        const manager = await clientToken(app, authToken, "retention-manager", [
            Role.Issuances,
        ]);
        await api()
            .put("/session-config")
            .set("Authorization", auth(manager))
            .send({ keepIssuanceRecords: false })
            .expect(403);
        // Longer retention stays with the configuration managers, and sending
        // the value in effect changes nothing.
        await api()
            .put("/session-config")
            .set("Authorization", auth(manager))
            .send({ cleanupMode: "full", keepIssuanceRecords: null })
            .expect(200);
        // Nothing about issuance records is stored and no default is shorter:
        // a manager may reset.
        await api()
            .delete("/session-config")
            .set("Authorization", auth(manager))
            .expect(204);

        const sessionId = await offer("order-record-off");
        await app
            .get(StatusListService)
            .createEntry(
                { tenantId: "root", id: sessionId } as never,
                STATUS_CONFIG,
            );
        try {
            await api()
                .put("/session-config")
                .set("Authorization", auth())
                .send({ keepIssuanceRecords: false })
                .expect(200);
            const detail = await api()
                .get(`/session/${sessionId}`)
                .set("Authorization", auth())
                .expect(200);
            expect(detail.body.deletionProtection).toEqual([]);
            await api()
                .delete(`/session/${sessionId}`)
                .set("Authorization", auth())
                .expect(204);
            expect(await stored(sessionId)).toBeNull();
            // Removing the stored setting needs tenant:admin as well.
            await api()
                .delete("/session-config")
                .set("Authorization", auth(manager))
                .expect(403);
        } finally {
            await api()
                .delete("/session-config")
                .set("Authorization", auth())
                .expect(204);
        }

        const audit = await api()
            .get("/admin/audit-logs?objectType=session_config")
            .set("Authorization", auth())
            .expect(200);
        expect(
            audit.body.map((e: { actionType: string }) => e.actionType),
        ).toEqual(
            expect.arrayContaining([
                "session_config_updated",
                "session_config_reset",
            ]),
        );
    });

    test.each([Role.Issuances, Role.Presentations])(
        "%s lengthens retention but only tenant admins shorten it; the audit log holds the values",
        async (role) => {
            const manager = await clientToken(
                app,
                authToken,
                `retention-${role.split(":")[0]}`,
                [role],
            );
            const put = (body: object, token = manager) =>
                api()
                    .put("/session-config")
                    .set("Authorization", auth(token))
                    .send(body);
            const reset = (token = manager) =>
                api()
                    .delete("/session-config")
                    .set("Authorization", auth(token));
            const entries = async (): Promise<{ id: string }[]> =>
                (
                    await api()
                        .get("/admin/audit-logs?objectType=session_config")
                        .set("Authorization", auth())
                        .expect(200)
                ).body;
            const earlier = new Set((await entries()).map(({ id }) => id));
            /** An entry of this test: within a second, their order is not defined. */
            const expectRecorded = async (entry: object) =>
                expect(
                    (await entries()).filter(({ id }) => !earlier.has(id)),
                ).toContainEqual(expect.objectContaining(entry));
            const defaults = {
                ttlSeconds: 86400,
                cleanupMode: "full",
                evidenceRetentionSeconds: 86400,
                logRetentionSeconds: null,
                keepIssuanceRecords: true,
            };
            const longer = {
                ttlSeconds: 604800,
                cleanupMode: "anonymize",
                evidenceRetentionSeconds: 1209600,
            };
            try {
                // Nothing stored: the global defaults are what counts.
                const refused = await put({ ttlSeconds: 60 }).expect(403);
                expect(refused.body.message).toContain("tenant:admin");
                // Evidence follows the TTL while it has no period of its own.
                expect(refused.body.message).toContain(
                    "ttlSeconds, evidenceRetentionSeconds",
                );
                await put({ logRetentionSeconds: 86400 }).expect(403);

                // An override with the value of the default is a change as well.
                await put({ ttlSeconds: 86400 })
                    .set("X-Request-Id", `pin-${role}`)
                    .expect(200);
                await expectRecorded({
                    actionType: "session_config_updated",
                    requestId: `pin-${role}`,
                    changedFields: ["ttlSeconds"],
                    before: defaults,
                    after: defaults,
                });
                await put(longer).expect(200);
                await expectRecorded({
                    actionType: "session_config_updated",
                    actorId: expect.stringContaining("retention-"),
                    changedFields: expect.arrayContaining(Object.keys(longer)),
                    before: defaults,
                    after: { ...defaults, ...longer },
                });
                // Unchanged values can be sent again.
                await put(longer).expect(200);

                for (const change of [
                    { ttlSeconds: 604799 },
                    { evidenceRetentionSeconds: 1209599 },
                    { logRetentionSeconds: 3153600000 },
                    { cleanupMode: "full" },
                    // The global default is shorter than the stored value.
                    { ttlSeconds: null },
                    { evidenceRetentionSeconds: null },
                    // One longer period does not cover for a shorter one.
                    { ttlSeconds: 1209600, evidenceRetentionSeconds: 60 },
                ])
                    await put(change).expect(403);
                await reset().expect(403);
                const stored = await api()
                    .get("/session-config")
                    .set("Authorization", auth(manager))
                    .expect(200);
                expect(stored.body).toEqual(longer);

                await put({ ttlSeconds: 86400 }, adminToken).expect(200);
                await expectRecorded({
                    actionType: "session_config_updated",
                    changedFields: ["ttlSeconds"],
                    before: { ...defaults, ...longer },
                    after: { ...defaults, ...longer, ttlSeconds: 86400 },
                });
            } finally {
                await reset(adminToken).expect(204);
            }
            await expectRecorded({
                actionType: "session_config_reset",
                before: { ...defaults, ...longer, ttlSeconds: 86400 },
                after: defaults,
            });
        },
    );

    test("credentials stay revocable after their session is deleted, by session ID and by reference", async () => {
        /** An issued session with one status entry; returns the entry's index. */
        async function issued(reference: string) {
            const sessionId = await offer(reference);
            const { status } = await app
                .get(StatusListService)
                .createEntry(
                    { tenantId: "root", id: sessionId, reference } as never,
                    STATUS_CONFIG,
                );
            return { sessionId, index: status.status_list.idx };
        }
        async function publishedStatus(index: number): Promise<number> {
            const response = await api()
                .get(`/issuers/root/status-management/status-list/${listId}`)
                .expect(200);
            return decodeStatusListJwt(response.text).statusList.getStatus(
                index,
            );
        }

        const byApi = await issued("order-deleted-api");
        const byJob = await issued("order-deleted-job");
        try {
            await api()
                .put("/session-config")
                .set("Authorization", auth())
                .send({ keepIssuanceRecords: false, cleanupMode: "full" })
                .expect(200);
            // One session is deleted through the API, one by the retention job.
            await api()
                .delete(`/session/${byApi.sessionId}`)
                .set("Authorization", auth())
                .expect(204);
            await ageAndCleanUp(byJob.sessionId);
        } finally {
            await api()
                .delete("/session-config")
                .set("Authorization", auth())
                .expect(204);
        }
        expect(await stored(byApi.sessionId)).toBeNull();
        expect(await stored(byJob.sessionId)).toBeNull();
        expect(await publishedStatus(byApi.index)).toBe(0);
        expect(await publishedStatus(byJob.index)).toBe(0);

        await api()
            .post("/session/revoke")
            .set("Authorization", auth())
            .send({ sessionId: byApi.sessionId, status: 1 })
            .expect(204);
        expect(await publishedStatus(byApi.index)).toBe(1);
        expect(await publishedStatus(byJob.index)).toBe(0);

        const byReference = await api()
            .post("/session/revoke-by-reference")
            .set("Authorization", auth())
            .send({ reference: "order-deleted-job", status: 1 })
            .expect(200);
        expect(byReference.body).toEqual({
            sessions: 1,
            credentials: 1,
            changed: 1,
            sessionIds: [byJob.sessionId],
        });
        expect(await publishedStatus(byJob.index)).toBe(1);
    });

    test("audit readers list legal holds but cannot change them", async () => {
        const auditor = await clientToken(app, authToken, "retention-auditor", [
            Role.AuditRead,
        ]);
        await api()
            .get("/legal-hold")
            .set("Authorization", auth(auditor))
            .expect(200);
        await api()
            .post("/legal-hold")
            .set("Authorization", auth(auditor))
            .send({ reference: "x", reason: "x" })
            .expect(403);
        await api()
            .delete("/legal-hold/00000000-0000-4000-8000-000000000000")
            .set("Authorization", auth(auditor))
            .expect(403);
    });
});
