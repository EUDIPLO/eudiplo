import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
    AUDIT_LOG_SETTINGS,
    type AuditLogSettings,
} from "../../src/audit-log/access-audit.service.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import { EventRegisterService } from "../../src/event-register/event-register.service.js";
import { StatusListService } from "../../src/issuer/status-list/status-list.service.js";
import { ResponseType } from "../../src/verifier/oid4vp/dto/presentation-request.dto.js";
import { setupIssuanceTestApp } from "../utils.js";

const CONFIG = "session-id-spelling";

/** Upper case, in braces and without hyphens at once. */
const spell = (id: string) => `{${id.replaceAll("-", "").toUpperCase()}}`;

/**
 * Status entries, the event register and the audit log keep the session ID
 * as text, so a request that spells it differently must be brought to the
 * stored spelling first.
 */
describe("Session ID in another spelling", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let sessionId: string;
    let other: string;

    const api = (method: "get" | "post" | "delete", path: string) =>
        request(app.getHttpServer())
            [method](path)
            .set("Authorization", `Bearer ${authToken}`);
    const auditedIds = async (actionType: string, field: string) =>
        (
            await api(
                "get",
                `/admin/audit-logs?actionType=${actionType}`,
            ).expect(200)
        ).body.map(
            (entry: { after?: Record<string, unknown> }) =>
                entry.after?.[field],
        );

    beforeAll(async () => {
        const context = await setupIssuanceTestApp({
            extraRoles: [Role.AuditRead, Role.TenantAdmin],
            exceptionFilter: true,
        });
        app = context.app;
        authToken = context.authToken;
        app.get<AuditLogSettings>(AUDIT_LOG_SETTINGS).reads = true;

        sessionId = (
            await api("post", "/verifier/offer")
                .send({ response_type: ResponseType.URI, requestId: "pid" })
                .expect(201)
        ).body.session;
        other = spell(sessionId);
        await api("post", "/status-lists")
            .send({
                credentialConfigurationId: CONFIG,
                bits: 1,
                capacity: 1000,
            })
            .expect(201);
        await app
            .get(StatusListService)
            .createEntry({ tenantId: "root", id: sessionId } as never, CONFIG);
        await app.get(EventRegisterService).append({
            tenantId: "root",
            sessionId,
            type: "offer.created",
            details: {},
        });
    });

    afterAll(async () => {
        await app?.close();
    });

    test("lists the events of the session", async () => {
        const events = (
            await api(
                "get",
                `/events?type=offer.created&sessionId=${encodeURIComponent(other)}`,
            ).expect(200)
        ).body;

        expect(events).toEqual([expect.objectContaining({ sessionId })]);
        expect(await auditedIds("event_register_read", "sessionId")).toEqual([
            sessionId,
        ]);
    });

    test("reads, revokes and deletes the session and records its stored ID", async () => {
        const path = `/session/${encodeURIComponent(other)}`;
        const status = async () =>
            (await api("get", `${path}/credential-status`).expect(200)).body;

        expect((await api("get", path).expect(200)).body.id).toBe(sessionId);
        await api("get", `${path}/logs`).expect(200);
        expect(await status()).toEqual([
            expect.objectContaining({ status: 0 }),
        ]);

        await api("post", "/session/revoke")
            .send({ sessionId: other, status: 1 })
            .expect(204);
        expect(await status()).toEqual([
            expect.objectContaining({ status: 1 }),
        ]);

        const abort = new AbortController();
        try {
            const stream = await fetch(`${await app.getUrl()}${path}/events`, {
                headers: { Authorization: `Bearer ${authToken}` },
                signal: abort.signal,
            });
            expect(stream.status).toBe(200);
            const reader = stream.body!.getReader();
            const decoder = new TextDecoder();
            let received = "";
            while (!/data:.*\n\n/s.test(received)) {
                const { value, done } = await reader.read();
                if (done) break;
                received += decoder.decode(value, { stream: true });
            }
            expect(received).toContain(sessionId);
        } finally {
            abort.abort();
        }

        const hold = (
            await api("post", "/legal-hold")
                .send({ sessionId: sessionId.toUpperCase(), reason: "case 1" })
                .expect(201)
        ).body;
        expect(hold.sessionId).toBe(sessionId);
        await api("delete", path).expect(409);
        await api("delete", `/legal-hold/${hold.id}`).expect(204);

        await api("post", `${path}/cancel`).expect(204);
        await api("delete", path).expect(204);
        await api("get", path).expect(404);

        // Status entries outlive the session. Revoking again changes nothing,
        // but finds the entry.
        await api("post", "/session/revoke")
            .send({ sessionId: other, status: 1 })
            .expect(204);

        // The read before the deletion and the one after it.
        expect(await auditedIds("session_read", "sessionId")).toEqual([
            sessionId,
            sessionId,
        ]);
        for (const action of [
            "session_events_read",
            "session_logs_read",
            "session_credential_status_read",
        ]) {
            expect(await auditedIds(action, "sessionId")).toEqual([sessionId]);
        }
        expect(await auditedIds("session_deleted", "id")).toEqual([sessionId]);
    });
});
