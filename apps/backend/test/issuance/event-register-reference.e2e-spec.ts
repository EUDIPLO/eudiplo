import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { setupIssuanceTestApp } from "../utils.js";

// Read when the configuration module is imported.
vi.hoisted(() => {
    process.env.EVENT_REGISTER_REFERENCE = "false";
});

describe("Event register with EVENT_REGISTER_REFERENCE=false", () => {
    let app: INestApplication<App>;
    let authToken: string;

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp({
            extraRoles: [Role.AuditRead],
        });
        app = ctx.app;
        authToken = ctx.authToken;
    });

    afterAll(async () => {
        await app?.close();
    });

    test("leaves the reference out; the session search still leads to the events", async () => {
        const authed = (method: "get" | "post", path: string) =>
            request(app.getHttpServer())
                [method](path)
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`);
        const offer = await authed("post", "/issuer/offer")
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
                reference: "case-42",
            })
            .expect(201);

        const found = await authed("get", "/session?q=case-42").expect(200);
        expect(JSON.stringify(found.body)).toContain(offer.body.session);
        const events = await authed(
            "get",
            `/events?sessionId=${offer.body.session}`,
        ).expect(200);
        expect(events.body).toHaveLength(1);
        expect(events.body[0]).toMatchObject({
            type: "offer.created",
            reference: null,
        });
        const verification = await authed("get", "/events/verify").expect(200);
        expect(verification.body.valid).toBe(true);
    });
});
