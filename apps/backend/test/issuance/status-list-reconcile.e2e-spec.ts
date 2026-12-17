import { INestApplication } from "@nestjs/common";
import { decodeStatusListJwt } from "@owf/token-status-list";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AuditLogService } from "../../src/audit-log/audit-log.service.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import { EventRegisterService } from "../../src/event-register/event-register.service.js";
import { StatusListEntity } from "../../src/issuer/status-list/entities/status-list.entity.js";
import { StatusMapping } from "../../src/issuer/status-list/entities/status-mapping.entity.js";
import { StatusListService } from "../../src/issuer/status-list/status-list.service.js";
import { setupIssuanceTestApp } from "../utils.js";

const CONFIG = "status-list-reconcile-e2e";

/**
 * A database restore must not undo a revocation (#1766, ADM-4): reconciling
 * re-applies it from the event register and publishes a new token.
 */
describe("Status list reconcile after a restore", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let listId: string;

    const api = () => request(app.getHttpServer());
    const auth = (req: request.Test) =>
        req.set("Authorization", `Bearer ${authToken}`);
    const lists = () => app.get(DataSource).getRepository(StatusListEntity);

    async function publishedToken(): Promise<string> {
        const response = await api()
            .get(`/issuers/root/status-management/status-list/${listId}`)
            .expect(200);
        return response.text;
    }

    beforeAll(async () => {
        // tenant:admin for the export-based input (expectedHead, exportedChanges).
        const ctx = await setupIssuanceTestApp({
            extraRoles: [Role.TenantAdmin],
        });
        app = ctx.app;
        authToken = ctx.authToken;
        await auth(api().put("/status-list-config"))
            .send({ immediateUpdate: true })
            .expect(200);
        const list = await auth(api().post("/status-lists"))
            .send({
                credentialConfigurationId: CONFIG,
                bits: 1,
                capacity: 1000,
            })
            .expect(201);
        listId = list.body.id;
    });

    afterAll(async () => {
        await app?.close();
    });

    test("revokes the credential again after the status table was rolled back and publishes a new token", async () => {
        const offer = await auth(api().post("/issuer/offer"))
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
            })
            .expect(201);
        const sessionId: string = offer.body.session;
        const payload = await app
            .get(StatusListService)
            .createEntry({ tenantId: "root", id: sessionId } as never, CONFIG);
        const index = payload.status.status_list.idx;
        const listed = await auth(api().get(`/status-lists/${listId}`)).expect(
            200,
        );
        expect(listed.body).toMatchObject({
            capacity: 1000,
            usedEntries: 1,
            availableEntries: 999,
        });

        // The backup: the list and its published token before the revocation.
        const backup = await lists().findOneByOrFail({
            id: listId,
            tenantId: "root",
        });
        expect(
            decodeStatusListJwt(await publishedToken()).statusList.getStatus(
                index,
            ),
        ).toBe(0);

        await auth(api().post("/session/revoke"))
            .send({ sessionId, status: 1, reason: "fraud" })
            .expect(204);
        expect(
            decodeStatusListJwt(await publishedToken()).statusList.getStatus(
                index,
            ),
        ).toBe(1);

        // The restore: status table and token as in the backup, the event
        // register kept apart.
        await lists().update(
            { id: listId, tenantId: "root" },
            {
                elements: backup.elements,
                stack: backup.stack,
                allocationOrder: backup.allocationOrder,
                freeCount: backup.freeCount,
                jwt: backup.jwt,
                cwt: backup.cwt,
                expiresAt: backup.expiresAt,
            },
        );
        await app.get(DataSource).getRepository(StatusMapping).update(
            { tenantId: "root", statusListId: listId, index },
            {
                statusUpdatedAt: null,
                statusReason: null,
                statusCause: null,
                statusChangedByType: null,
                statusChangedById: null,
                statusChangedByDisplay: null,
            },
        );
        const restoredToken = await publishedToken();
        expect(
            decodeStatusListJwt(restoredToken).statusList.getStatus(index),
        ).toBe(0);

        const dryRun = await auth(api().post("/status-lists/reconcile"))
            .send({ dryRun: true })
            .expect(200);
        expect(dryRun.body).toMatchObject({ dryRun: true, reapplied: 1 });
        expect(
            decodeStatusListJwt(await publishedToken()).statusList.getStatus(
                index,
            ),
        ).toBe(0);

        const response = await auth(api().post("/status-lists/reconcile"))
            .send({})
            .expect(200);

        expect(response.body).toMatchObject({
            dryRun: false,
            reapplied: 1,
            registerBehind: [],
        });
        expect(response.body.lists).toContainEqual(
            expect.objectContaining({
                statusListId: listId,
                reapplied: [
                    expect.objectContaining({
                        index,
                        previousStatus: 0,
                        status: 1,
                        source: "register",
                    }),
                ],
                published: true,
            }),
        );
        const token = await publishedToken();
        expect(token).not.toBe(restoredToken);
        expect(decodeStatusListJwt(token).statusList.getStatus(index)).toBe(1);

        const status = await auth(
            api().get(`/session/${sessionId}/credential-status`),
        ).expect(200);
        expect(status.body).toEqual([
            expect.objectContaining({
                status: 1,
                cause: "reconcile",
                reason: "fraud",
            }),
        ]);
        const events = await app
            .get(EventRegisterService)
            .list("root", { type: ["status_list.reconciled"] }, 100);
        expect(events.map((event) => event.details)).toContainEqual(
            expect.objectContaining({
                statusListId: listId,
                published: true,
                reapplied: [expect.objectContaining({ index, status: 1 })],
            }),
        );
        // The republish is recorded like any other publication.
        const published = await app
            .get(EventRegisterService)
            .list("root", { type: ["status_list.published"] }, 1000);
        expect(published.at(-1)?.details).toMatchObject({
            statusListId: listId,
            trigger: "status_changed",
        });
        const audited = await app
            .get(AuditLogService)
            .listByTenant(
                "root",
                { actionType: ["status_list_reconciled"] },
                100,
            );
        expect(audited).toContainEqual(
            expect.objectContaining({
                actorType: "client",
                after: expect.objectContaining({ statusListId: listId }),
            }),
        );

        // A second run finds nothing to do.
        const again = await auth(api().post("/status-lists/reconcile"))
            .send({})
            .expect(200);
        expect(again.body.reapplied).toBe(0);
    });

    test("reports a register that no longer holds the head of an export", async () => {
        const response = await auth(api().post("/status-lists/reconcile"))
            .send({
                dryRun: true,
                expectedHead: { sequence: 999_999, hash: "a".repeat(64) },
            })
            .expect(200);
        expect(response.body.registerBehind).toEqual([
            expect.objectContaining({ reason: "expected_head_missing" }),
        ]);
    });

    test("refuses an export of another tenant", async () => {
        const response = await auth(api().post("/status-lists/reconcile"))
            .send({ exportTenantId: "other", exportedChanges: [] })
            .expect(400);
        expect(response.body.message).toContain("not of the caller's tenant");
    });

    test("requires exportTenantId with exported entries", async () => {
        const response = await auth(api().post("/status-lists/reconcile"))
            .send({ exportedChanges: [] })
            .expect(400);
        expect(JSON.stringify(response.body)).toContain("exportTenantId");
    });
});
