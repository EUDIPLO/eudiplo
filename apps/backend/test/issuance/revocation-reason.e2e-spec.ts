import { INestApplication } from "@nestjs/common";
import { decodeStatusListJwt } from "@owf/token-status-list";
import request from "supertest";
import { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { AuditActionType } from "../../src/audit-log/audit-action-types.js";
import { AuditLogService } from "../../src/audit-log/audit-log.service.js";
import { StatusListService } from "../../src/issuer/status-list/status-list.service.js";
import { setupIssuanceTestApp } from "../utils.js";

const CONFIG = "revocation-reason-e2e";

/**
 * Revocation with a reason and requester, the audit log entries, revocation
 * by reference and bulk revocation by key chain (issue #1744).
 */
describe("Revocation reason, reference and bulk revocation", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let listId: string;

    const api = () => request(app.getHttpServer());
    const auth = (req: request.Test) =>
        req.set("Authorization", `Bearer ${authToken}`);

    async function publishedStatus(index: number): Promise<number> {
        const response = await api()
            .get(`/issuers/root/status-management/status-list/${listId}`)
            .expect(200);
        return decodeStatusListJwt(response.text).statusList.getStatus(index);
    }

    async function allocate(
        sessionId: string,
        options: { reference?: string; keyChainId?: string } = {},
    ): Promise<number> {
        const payload = await app.get(StatusListService).createEntry(
            {
                tenantId: "root",
                id: sessionId,
                reference: options.reference,
            } as never,
            CONFIG,
            undefined,
            undefined,
            undefined,
            undefined,
            options.keyChainId,
        );
        return payload.status.status_list.idx;
    }

    /** The tenant's audit entries of one action (the test token cannot read the audit API). */
    function auditEntries(actionType: AuditActionType) {
        return app
            .get(AuditLogService)
            .listByTenant("root", { actionType: [actionType] }, 100);
    }

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp();
        app = ctx.app;
        authToken = ctx.authToken;
        await auth(api().put("/status-list-config"))
            .send({ immediateUpdate: true })
            .expect(200);
        const list = await auth(api().post("/status-lists"))
            .send({
                credentialConfigurationId: CONFIG,
                bits: 2,
                capacity: 1000,
            })
            .expect(201);
        listId = list.body.id;
    });

    afterAll(async () => {
        await app?.close();
    });

    test("stores the reason and requester, returns them with the status and audits the change", async () => {
        const offer = await auth(api().post("/issuer/offer"))
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
            })
            .expect(201);
        const sessionId: string = offer.body.session;
        const index = await allocate(sessionId);

        await auth(api().post("/session/revoke"))
            .send({
                sessionId,
                status: 1,
                reason: "attribute_invalid",
                comment: "Wrong birth date",
            })
            .expect(204);

        expect(await publishedStatus(index)).toBe(1);
        const status = await auth(
            api().get(`/session/${sessionId}/credential-status`),
        ).expect(200);
        expect(status.body).toEqual([
            expect.objectContaining({
                status: 1,
                cause: "api",
                reason: "attribute_invalid",
                comment: "Wrong birth date",
                changedBy: expect.objectContaining({ type: "client" }),
            }),
        ]);
        // The status list token carries no reason.
        const token = await api()
            .get(`/issuers/root/status-management/status-list/${listId}`)
            .expect(200);
        expect(token.text).not.toContain("attribute_invalid");

        const audited = await auditEntries("credential_status_changed");
        expect(audited).toContainEqual(
            expect.objectContaining({
                actorType: "client",
                after: expect.objectContaining({
                    sessionId,
                    status: 1,
                    cause: "api",
                    reason: "attribute_invalid",
                    publishedAt: expect.any(String),
                }),
            }),
        );
    });

    test("refuses a reason that is not configured, changing nothing", async () => {
        const index = await allocate("revocation-reason-unknown");

        const response = await auth(api().post("/session/revoke"))
            .send({
                sessionId: "revocation-reason-unknown",
                status: 1,
                reason: "bored",
            })
            .expect(400);

        expect(response.body.message).toContain('Unknown reason "bored"');
        expect(await publishedStatus(index)).toBe(0);
    });

    test("lists the configured reason codes", async () => {
        const response = await auth(api().get("/status-change-reasons")).expect(
            200,
        );
        expect(response.body).toContain("security_compromise");
        expect(response.body).toContain("other");
    });

    test("refuses an invalid bulk revocation without creating a job", async () => {
        const before = await auth(api().get("/bulk-revocations")).expect(200);
        await auth(api().post("/bulk-revocations"))
            .send({ keyChainId: "k", reason: "bored" })
            .expect(400);
        await auth(api().post("/bulk-revocations"))
            .send({
                credentialConfigurationId: CONFIG,
                issuedFrom: "2026-12-02T00:00:00Z",
                issuedTo: "2026-12-01T00:00:00Z",
                reason: "other",
            })
            .expect(400);
        const after = await auth(api().get("/bulk-revocations")).expect(200);
        expect(after.body).toHaveLength(before.body.length);
    });

    test("revokes every credential of a reference and states the scope", async () => {
        const first = await allocate("ref-e2e-1", { reference: "order-e2e" });
        const second = await allocate("ref-e2e-2", { reference: "order-e2e" });
        const other = await allocate("ref-e2e-3", { reference: "order-other" });

        const response = await auth(api().post("/session/revoke-by-reference"))
            .send({ reference: "order-e2e", status: 1, reason: "fraud" })
            .expect(200);

        expect(response.body).toEqual({
            sessions: 2,
            credentials: 2,
            changed: 2,
            sessionIds: ["ref-e2e-1", "ref-e2e-2"],
        });
        expect(await publishedStatus(first)).toBe(1);
        expect(await publishedStatus(second)).toBe(1);
        expect(await publishedStatus(other)).toBe(0);

        await auth(api().post("/session/revoke-by-reference"))
            .send({ reference: "order-unknown", status: 1 })
            .expect(409);
    });

    test("revokes in bulk only the credentials of a key chain, with consistent counts", async () => {
        const affected = [
            await allocate("bulk-e2e-1", {
                keyChainId: "bulk-e2e-compromised",
            }),
            await allocate("bulk-e2e-2", {
                keyChainId: "bulk-e2e-compromised",
            }),
        ];
        const untouched = await allocate("bulk-e2e-3", {
            keyChainId: "bulk-e2e-fine",
        });

        await auth(api().post("/bulk-revocations"))
            .send({ reason: "security_compromise" })
            .expect(400);
        const created = await auth(api().post("/bulk-revocations"))
            .send({
                keyChainId: "bulk-e2e-compromised",
                reason: "security_compromise",
            })
            .expect(202);
        expect(created.body).toMatchObject({ requested: 2 });

        let job = created.body;
        for (let i = 0; i < 50 && job.state !== "completed"; i++) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            job = (
                await auth(
                    api().get(`/bulk-revocations/${created.body.id}`),
                ).expect(200)
            ).body;
        }
        expect(job).toMatchObject({
            state: "completed",
            requested: 2,
            processed: 2,
            revoked: 2,
            published: 2,
        });
        for (const index of affected) {
            expect(await publishedStatus(index)).toBe(1);
        }
        expect(await publishedStatus(untouched)).toBe(0);

        const listed = await auth(api().get("/bulk-revocations")).expect(200);
        expect(listed.body.map((entry: { id: string }) => entry.id)).toContain(
            created.body.id,
        );
        expect(await auditEntries("bulk_revocation_created")).toContainEqual(
            expect.objectContaining({
                after: expect.objectContaining({ id: created.body.id }),
            }),
        );
    });
});
