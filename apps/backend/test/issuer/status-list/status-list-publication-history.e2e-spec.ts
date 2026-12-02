import { createHash } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { Role } from "../../../src/auth/roles/role.enum.js";
import { EventRegisterService } from "../../../src/event-register/event-register.service.js";
import { StatusListEntity } from "../../../src/issuer/status-list/entities/status-list.entity.js";
import { StatusListService } from "../../../src/issuer/status-list/status-list.service.js";
import { clientToken, setupIssuanceTestApp } from "../../utils.js";

const CONFIG = "publication-history-e2e";

const sha256 = (value: string | Uint8Array) =>
    `sha-256:${createHash("sha256").update(value).digest("hex")}`;

/**
 * Every status list token publication is recorded with the digests of the
 * tokens served and the status changes they include (issue #1766, LCY-3).
 */
describe("Status list publication history", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let listId: string;

    const api = () => request(app.getHttpServer());
    const auth = (req: request.Test) =>
        req.set("Authorization", `Bearer ${authToken}`);
    const publications = () =>
        auth(api().get(`/status-lists/${listId}/publications`)).expect(200);

    beforeAll(async () => {
        // The history is read from the event register (audit:read).
        const ctx = await setupIssuanceTestApp({
            extraRoles: [Role.AuditRead, Role.Clients],
        });
        app = ctx.app;
        authToken = ctx.authToken;
        await auth(api().put("/status-list-config"))
            .send({ immediateUpdate: true })
            .expect(200);
        const list = await auth(api().post("/status-lists"))
            .send({ credentialConfigurationId: CONFIG, capacity: 1000 })
            .expect(201);
        listId = list.body.id;
    });

    afterAll(async () => {
        await app?.close();
    });

    test("records the creation of a list", async () => {
        const response = await publications();
        expect(response.body).toEqual([
            expect.objectContaining({
                trigger: "created",
                previousListVersion: null,
                changes: expect.objectContaining({ count: 0 }),
            }),
        ]);
    });

    test("records a revocation's publication with the digests of the tokens served", async () => {
        const payload = await app.get(StatusListService).createEntry(
            {
                tenantId: "root",
                id: "publication-history-session",
            } as never,
            CONFIG,
        );
        const index = payload.status.status_list.idx;

        await auth(api().post("/session/revoke"))
            .send({ sessionId: "publication-history-session", status: 1 })
            .expect(204);

        const [changed] = (
            await app
                .get(EventRegisterService)
                .list("root", { type: ["credential.status_changed"] }, 1000)
        ).filter(
            (event) =>
                event.details?.statusListId === listId &&
                event.details?.index === index,
        );
        expect(changed).toBeDefined();

        const [latest, created] = (await publications()).body;
        expect(latest).toMatchObject({
            trigger: "status_changed",
            previousListVersion: created.listVersion,
            changes: {
                count: 1,
                firstSequence: changed.sequence,
                lastSequence: changed.sequence,
                eventIds: [changed.eventId],
            },
        });
        expect(latest.listVersion).toBeGreaterThanOrEqual(
            changed.details?.listVersion as number,
        );
        expect(latest.exp - latest.iat).toBe(latest.ttl);

        const jwt = await api()
            .get(`/issuers/root/status-management/status-list/${listId}`)
            .expect(200);
        expect(sha256(jwt.text)).toBe(latest.jwtDigest);
        const cwt = await api()
            .get(`/issuers/root/status-management/status-list/${listId}`)
            .set("Accept", "application/statuslist+cwt")
            .buffer(true)
            .parse((res, done) => {
                const chunks: Buffer[] = [];
                res.on("data", (chunk: Buffer) => chunks.push(chunk));
                res.on("end", () => done(null, Buffer.concat(chunks)));
            })
            .expect(200);
        expect(sha256(new Uint8Array(cwt.body as Buffer))).toBe(
            latest.cwtDigest,
        );

        // The same event is in the event register.
        const [event] = (
            await app
                .get(EventRegisterService)
                .list("root", { type: ["status_list.published"] }, 1000)
        ).filter((e) => e.eventId === latest.eventId);
        expect(event.details).toMatchObject({
            statusListId: listId,
            jwtDigest: latest.jwtDigest,
        });
    });

    test("pages the history newest first", async () => {
        const all = (await publications()).body;
        const page = await auth(
            api()
                .get(`/status-lists/${listId}/publications`)
                .query({ limit: 1, beforeSequence: all[0].sequence }),
        ).expect(200);
        expect(page.body).toEqual([all[1]]);
    });

    test("records a key chain change", async () => {
        await auth(api().patch(`/status-lists/${listId}`))
            .send({ keyChainId: null })
            .expect(200);
        const [latest] = (await publications()).body;
        expect(latest.trigger).toBe("key_chain_changed");
    });

    test("records the changes since the last token in the token a fetch publishes", async () => {
        await auth(api().put("/status-list-config"))
            .send({ immediateUpdate: false })
            .expect(200);
        const service = app.get(StatusListService);
        for (const id of ["refresh-1", "refresh-2"]) {
            await service.createEntry(
                { tenantId: "root", id } as never,
                CONFIG,
            );
            await auth(api().post("/session/revoke"))
                .send({ sessionId: id, status: 1 })
                .expect(204);
        }
        const [beforeFetch] = (await publications()).body;
        expect(beforeFetch.trigger).toBe("key_chain_changed");

        // Let the stored tokens expire, so the next fetch signs new ones.
        await app
            .get(DataSource)
            .getRepository(StatusListEntity)
            .update({ id: listId }, { expiresAt: new Date(0) });
        const jwt = await api()
            .get(`/issuers/root/status-management/status-list/${listId}`)
            .expect(200);

        // A fetch does not wait for its record.
        const latest = await vi.waitFor(async () => {
            const [newest] = (await publications()).body;
            expect(newest.trigger).toBe("refreshed");
            return newest;
        });
        expect(latest).toMatchObject({
            trigger: "refreshed",
            previousListVersion: beforeFetch.listVersion,
            changes: { count: 2 },
        });
        expect(latest.changes.eventIds).toHaveLength(2);
        expect(sha256(jwt.text)).toBe(latest.jwtDigest);
    });

    test("is read with audit:read, not with the issuance roles", async () => {
        const path = `/status-lists/${listId}/publications`;
        const issuer = await clientToken(
            app,
            authToken,
            "publications-issuer",
            [Role.Issuances],
        );
        const auditor = await clientToken(
            app,
            authToken,
            "publications-auditor",
            [Role.AuditRead],
        );
        await api()
            .get(path)
            .set("Authorization", `Bearer ${issuer}`)
            .expect(403);
        await api()
            .get(path)
            .set("Authorization", `Bearer ${auditor}`)
            .expect(200);
    });

    test("answers 404 for an unknown list and 400 for a bad query", async () => {
        await auth(
            api().get("/status-lists/does-not-exist/publications"),
        ).expect(404);
        for (const query of [
            { limit: 0 },
            { limit: 101 },
            { beforeSequence: 0 },
            { unknown: "x" },
        ]) {
            await auth(
                api().get(`/status-lists/${listId}/publications`).query(query),
            ).expect(400);
        }
    });
});
