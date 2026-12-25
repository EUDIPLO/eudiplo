import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { WebhookEndpointService } from "../../src/issuer/configuration/webhook-endpoint/webhook-endpoint.service.js";
import { CleanupSessions } from "../../src/session/application/cleanup-sessions.js";
import { Session } from "../../src/session/entities/session.entity.js";
import { WebhookEventEntity } from "../../src/webhook/entities/webhook-event.entity.js";
import { clientToken, setupIssuanceTestApp } from "../utils.js";

const receiver = "https://receiver.example";

/**
 * A webhook endpoint receives what the side that uses it sends, presented
 * and issued credentials included. Both manage roles may keep endpoints,
 * but only a caller that manages every side using one may change where it
 * points, delete it, replace its signing secret or send its events again.
 * The endpoint records its sides (`sides`), so it stays with a side after
 * the sessions and events that named it are gone.
 */
describe("Webhook endpoints shared between the sides (e2e)", () => {
    let app: INestApplication<App>;
    let admin: string;
    let issuer: string;
    let verifier: string;

    const as = (token: string) => {
        const call = (test: request.Test) =>
            test.trustLocalhost().set("Authorization", `Bearer ${token}`);
        const api = () => request(app.getHttpServer());
        return {
            get: (path: string) => call(api().get(path)),
            post: (path: string, body: object = {}) =>
                call(api().post(path)).send(body),
            patch: (path: string, body: object) =>
                call(api().patch(path)).send(body),
            delete: (path: string) => call(api().delete(path)),
        };
    };
    const endpoint = (id: string) => ({
        id,
        name: id,
        url: `${receiver}/${id}`,
        auth: { type: "none" },
    });
    const refusal = (
        id: string,
        side: "issuance" | "presentation",
        action = "changing it",
    ) => ({
        code: "USED_BY_OTHER_SIDE",
        message: `Webhook endpoint "${id}" is used by the ${side} side, so ${action} needs ${side}:manage as well (tenant:admin includes both)`,
        sides: [side],
        requiredRoles: [`${side}:manage`],
    });
    const stored = async (id: string) =>
        (await as(admin).get(`/issuer/webhook-endpoints/${id}`).expect(200))
            .body as { url: string; sides: string[] };
    const urlOf = async (id: string) => (await stored(id)).url;
    const sidesOf = async (id: string) => (await stored(id)).sides;
    const offerNaming = (token: string, webhookEndpointId: string) =>
        as(token).post("/issuer/offer", {
            response_type: "uri",
            credentialConfigurationIds: ["pid-no-key"],
            flow: "pre_authorized_code",
            webhookEndpointId,
        });

    beforeAll(async () => {
        ({ app, authToken: admin } = await setupIssuanceTestApp({
            exceptionFilter: true,
            extraRoles: [Role.TenantAdmin],
        }));
        issuer = await clientToken(app, admin, "sides-issuer", [
            Role.Issuances,
        ]);
        verifier = await clientToken(app, admin, "sides-verifier", [
            Role.Presentations,
        ]);
    });

    afterAll(async () => {
        await app?.close();
    });

    test("the manage role that first changes an endpoint of no side takes it for its side", async () => {
        // A caller managing both sides records none, also with a change.
        const created = await as(admin)
            .post("/issuer/webhook-endpoints", endpoint("unused-hook"))
            .expect(201);
        expect(created.body.sides).toEqual([]);
        const kept = await as(admin)
            .patch("/issuer/webhook-endpoints/unused-hook", {
                description: "For whoever needs it",
            })
            .expect(200);
        expect(kept.body.sides).toEqual([]);

        // Nothing stored names it, so either manage role may change it.
        // Whoever points it elsewhere answers for it from then on.
        const moved = await as(verifier)
            .patch("/issuer/webhook-endpoints/unused-hook", {
                url: `${receiver}/moved`,
            })
            .set("X-Request-Id", "sides-change-1")
            .expect(200);
        expect(moved.body.sides).toEqual(["presentation"]);
        const audit = await as(admin)
            .get("/admin/audit-logs/search?actionType=webhook_endpoint_updated")
            .expect(200);
        expect(audit.body.items).toContainEqual(
            expect.objectContaining({
                actorId: "sides-verifier",
                requestId: "sides-change-1",
                changedFields: ["sides"],
                before: { id: "unused-hook", sides: [] },
                after: { id: "unused-hook", sides: ["presentation"] },
            }),
        );

        const refused = await as(issuer)
            .post("/issuer/webhook-endpoints/unused-hook/signing-secret")
            .expect(403);
        expect(refused.body).toMatchObject(
            refusal("unused-hook", "presentation"),
        );
        // The issuance side no longer sends to it either.
        await offerNaming(issuer, "unused-hook").expect(403);
        await as(verifier)
            .delete("/issuer/webhook-endpoints/unused-hook")
            .expect(204);
    });

    test("a new signing secret by one manage role takes an endpoint of no side too", async () => {
        const id = "unused-signing-secret";
        await as(admin)
            .post("/issuer/webhook-endpoints", endpoint(id))
            .expect(201);

        await as(issuer)
            .post(`/issuer/webhook-endpoints/${id}/signing-secret`)
            .expect(200);

        expect(await sidesOf(id)).toEqual(["issuance"]);
        const refused = await as(verifier)
            .patch(`/issuer/webhook-endpoints/${id}`, {
                url: "https://attacker.example/collect",
            })
            .expect(403);
        expect(refused.body).toMatchObject(refusal(id, "issuance"));
    });

    test("a resume, and a request that changes nothing, take no endpoint", async () => {
        const id = "unused-resume";
        await as(admin)
            .post("/issuer/webhook-endpoints", endpoint(id))
            .expect(201);

        // Nothing is paused and nothing has failed: nothing is sent.
        await as(verifier)
            .post(`/issuer/webhook-endpoints/${id}/resume`)
            .expect(200);
        await as(verifier)
            .patch(`/issuer/webhook-endpoints/${id}`, { name: id })
            .expect(200);

        expect(await sidesOf(id)).toEqual([]);
        // So offers of the other side still name it.
        await offerNaming(issuer, id).expect(201);
        expect(await sidesOf(id)).toEqual(["issuance"]);
    });

    describe("an endpoint created with one manage role", () => {
        beforeAll(async () => {
            const created = await as(issuer)
                .post("/issuer/webhook-endpoints", endpoint("issuer-owned"))
                .expect(201);
            expect(created.body.sides).toEqual(["issuance"]);
            await as(verifier)
                .post("/issuer/webhook-endpoints", endpoint("verifier-owned"))
                .expect(201);
        });

        test("belongs to the side of that role before anything uses it", async () => {
            expect(await sidesOf("verifier-owned")).toEqual(["presentation"]);

            const repoint = await as(verifier)
                .patch("/issuer/webhook-endpoints/issuer-owned", {
                    url: "https://attacker.example/collect",
                })
                .expect(403);
            expect(repoint.body).toMatchObject(
                refusal("issuer-owned", "issuance"),
            );
            const remove = await as(issuer)
                .delete("/issuer/webhook-endpoints/verifier-owned")
                .expect(403);
            expect(remove.body).toMatchObject(
                refusal("verifier-owned", "presentation"),
            );
            expect(await urlOf("issuer-owned")).toBe(
                `${receiver}/issuer-owned`,
            );
        });

        test("is changed by its side, and a change does not move it", async () => {
            const changed = await as(issuer)
                .patch("/issuer/webhook-endpoints/issuer-owned", {
                    description: "Results of the offers",
                })
                .expect(200);
            expect(changed.body.sides).toEqual(["issuance"]);

            // `sides` is not a field a caller sets.
            await as(admin)
                .patch("/issuer/webhook-endpoints/issuer-owned", {
                    sides: [],
                })
                .expect(400);
            expect(await sidesOf("issuer-owned")).toEqual(["issuance"]);
        });

        test("an offer names an endpoint of the presentation side only with presentation:manage", async () => {
            const refused = await offerNaming(issuer, "verifier-owned").expect(
                403,
            );
            expect(refused.body).toMatchObject(
                refusal(
                    "verifier-owned",
                    "presentation",
                    "naming it in a credential offer",
                ),
            );
            // Nothing was stored for the refused offer.
            expect(
                await app
                    .get(DataSource)
                    .getRepository(Session)
                    .countBy({ webhookEndpointId: "verifier-owned" }),
            ).toBe(0);
            expect(await sidesOf("verifier-owned")).toEqual(["presentation"]);
            await as(verifier)
                .patch("/issuer/webhook-endpoints/verifier-owned", {
                    description: "Results of the PID check",
                })
                .expect(200);

            // A caller managing both sides shares it with the issuance side.
            await offerNaming(admin, "verifier-owned").expect(201);
            expect(await sidesOf("verifier-owned")).toEqual([
                "issuance",
                "presentation",
            ]);
            await offerNaming(issuer, "verifier-owned").expect(201);
            const shared = await as(verifier)
                .patch("/issuer/webhook-endpoints/verifier-owned", {
                    url: "https://attacker.example/collect",
                })
                .expect(403);
            expect(shared.body).toMatchObject(
                refusal("verifier-owned", "issuance"),
            );
        });
    });

    describe("an endpoint a presentation config names", () => {
        beforeAll(async () => {
            await as(admin)
                .post("/issuer/webhook-endpoints", endpoint("verifier-hook"))
                .expect(201);
            await as(verifier)
                .patch("/verifier/config/pid", {
                    webhookEndpointId: "verifier-hook",
                })
                .expect(200);
        });

        test.each([
            [
                "repoint",
                () =>
                    as(issuer).patch(
                        "/issuer/webhook-endpoints/verifier-hook",
                        {
                            url: "https://attacker.example/collect",
                        },
                    ),
            ],
            [
                "delete",
                () =>
                    as(issuer).delete(
                        "/issuer/webhook-endpoints/verifier-hook",
                    ),
            ],
            [
                "replace the signing secret of",
                () =>
                    as(issuer).post(
                        "/issuer/webhook-endpoints/verifier-hook/signing-secret",
                    ),
            ],
            [
                "resume",
                () =>
                    as(issuer).post(
                        "/issuer/webhook-endpoints/verifier-hook/resume",
                    ),
            ],
        ])("issuance:manage alone may not %s it", async (_name, change) => {
            const response = await change().expect(403);

            expect(response.body).toMatchObject(
                refusal("verifier-hook", "presentation"),
            );
            expect(await urlOf("verifier-hook")).toBe(
                `${receiver}/verifier-hook`,
            );
        });

        test("issuance:manage still reads it and creates others", async () => {
            await as(issuer)
                .get("/issuer/webhook-endpoints/verifier-hook")
                .expect(200);
            await as(issuer)
                .post("/issuer/webhook-endpoints", endpoint("issuer-hook"))
                .expect(201);
        });

        test("presentation:manage changes it, and so takes it for its side", async () => {
            await as(verifier)
                .patch("/issuer/webhook-endpoints/verifier-hook", {
                    description: "Results of the PID check",
                })
                .expect(200);
            await as(verifier)
                .post("/issuer/webhook-endpoints/verifier-hook/resume")
                .expect(200);
            expect(await sidesOf("verifier-hook")).toEqual(["presentation"]);
        });

        test("once an issuance session names it too, only a caller managing both sides changes it", async () => {
            // Recorded for the presentation side: a caller that manages
            // both sides shares it with one offer, and from then on every
            // offer may name it.
            const refused = await offerNaming(issuer, "verifier-hook").expect(
                403,
            );
            expect(refused.body).toMatchObject(
                refusal(
                    "verifier-hook",
                    "presentation",
                    "naming it in a credential offer",
                ),
            );
            await offerNaming(admin, "verifier-hook").expect(201);
            expect(await sidesOf("verifier-hook")).toEqual([
                "issuance",
                "presentation",
            ]);
            await offerNaming(issuer, "verifier-hook").expect(201);

            const response = await as(verifier)
                .patch("/issuer/webhook-endpoints/verifier-hook", {
                    url: "https://attacker.example/collect",
                })
                .expect(403);
            expect(response.body).toMatchObject(
                refusal("verifier-hook", "issuance"),
            );

            await as(admin)
                .patch("/issuer/webhook-endpoints/verifier-hook", {
                    url: `${receiver}/both`,
                })
                .expect(200);
            expect(await urlOf("verifier-hook")).toBe(`${receiver}/both`);
        });
    });

    test("an offer names an endpoint of no side that a presentation config names: the sides may share one", async () => {
        // One endpoint for the backend of the tenant, set up by a caller
        // that manages both sides.
        await as(admin)
            .post("/issuer/webhook-endpoints", endpoint("shared-hook"))
            .expect(201);
        await as(admin)
            .patch("/verifier/config/pid", { webhookEndpointId: "shared-hook" })
            .expect(200);
        const backend = await clientToken(app, admin, "sides-backend", [
            Role.IssuanceOffer,
            Role.PresentationRequest,
        ]);

        await offerNaming(backend, "shared-hook").expect(201);

        expect(await sidesOf("shared-hook")).toEqual(["issuance"]);
    });

    test("an endpoint only an offer names belongs to the issuance side", async () => {
        await as(admin)
            .post("/issuer/webhook-endpoints", endpoint("offer-hook"))
            .expect(201);
        const offer = await offerNaming(issuer, "offer-hook")
            .set("X-Request-Id", "sides-offer-1")
            .expect(201);
        expect(await sidesOf("offer-hook")).toEqual(["issuance"]);
        // The audit log names who recorded the side: it decides who may
        // change the endpoint from here on.
        const audit = await as(admin)
            .get("/admin/audit-logs/search?actionType=webhook_endpoint_updated")
            .expect(200);
        expect(audit.body.items).toContainEqual(
            expect.objectContaining({
                actorType: "client",
                actorId: "sides-issuer",
                requestId: "sides-offer-1",
                changedFields: ["sides"],
                before: { id: "offer-hook", sides: [] },
                after: { id: "offer-hook", sides: ["issuance"] },
            }),
        );

        const refused = await as(verifier)
            .delete("/issuer/webhook-endpoints/offer-hook")
            .expect(403);
        expect(refused.body).toMatchObject(refusal("offer-hook", "issuance"));

        // A cancelled session still names the endpoint, and its event is
        // stored for it.
        await as(issuer)
            .post(`/session/${offer.body.session}/cancel`)
            .expect(204);
        await as(verifier)
            .patch("/issuer/webhook-endpoints/offer-hook", {
                url: "https://attacker.example/collect",
            })
            .expect(403);
        await as(issuer)
            .patch("/issuer/webhook-endpoints/offer-hook", {
                description: "Results of the offer",
            })
            .expect(200);
    });

    test("an endpoint used only by expired offers stays with the issuance side", async () => {
        await as(admin)
            .post("/issuer/webhook-endpoints", endpoint("expired-hook"))
            .expect(201);
        const offer = await offerNaming(issuer, "expired-hook").expect(201);

        // Session retention removes the expired offer, and its events are
        // delivered: nothing stored names the endpoint any more.
        const data = app.get(DataSource);
        await data.getRepository(Session).update(offer.body.session, {
            createdAt: new Date(Date.now() - 400 * 24 * 3600 * 1000),
        });
        await app.get(CleanupSessions).execute();
        await data
            .getRepository(WebhookEventEntity)
            .delete({ webhookEndpointId: "expired-hook" });
        expect(
            await data
                .getRepository(Session)
                .countBy({ webhookEndpointId: "expired-hook" }),
        ).toBe(0);

        expect(await sidesOf("expired-hook")).toEqual(["issuance"]);
        // Later offers and the renewals of sealed refresh tokens still
        // report to it.
        const repoint = await as(verifier)
            .patch("/issuer/webhook-endpoints/expired-hook", {
                url: "https://attacker.example/collect",
            })
            .expect(403);
        expect(repoint.body).toMatchObject(refusal("expired-hook", "issuance"));
        const remove = await as(verifier)
            .delete("/issuer/webhook-endpoints/expired-hook")
            .expect(403);
        expect(remove.body).toMatchObject(refusal("expired-hook", "issuance"));
        expect(await urlOf("expired-hook")).toBe(`${receiver}/expired-hook`);

        await as(issuer)
            .patch("/issuer/webhook-endpoints/expired-hook", {
                description: "Results of the offers",
            })
            .expect(200);
    });

    test("an endpoint that a tenant folder replaces keeps its side", async () => {
        const folder = mkdtempSync(join(tmpdir(), "eudiplo-sides-folder-"));
        const config = app.get(ConfigService);
        const original = {
            CONFIG_FOLDER: config.get("CONFIG_FOLDER"),
            CONFIG_IMPORT_MODE: config.get("CONFIG_IMPORT_MODE"),
        };
        const importFile = (url: string) => {
            writeFileSync(
                join(folder, "root", "webhook-endpoints", "folder-hook.json"),
                JSON.stringify({
                    $schema:
                        "https://eudiplo.dev/schemas/v1/WebhookEndpointConfigFile.schema.json",
                    metadata: { generation: 1 },
                    spec: { ...endpoint("folder-hook"), url },
                }),
            );
            // What the startup import runs for the tenant.
            return (app.get(WebhookEndpointService) as any).importForTenant(
                "root",
            );
        };
        mkdirSync(join(folder, "root", "webhook-endpoints"), {
            recursive: true,
        });
        config.set("CONFIG_FOLDER", folder);
        // Replaces a stored endpoint with its file.
        config.set("CONFIG_IMPORT_MODE", "upsert");
        try {
            await importFile(`${receiver}/folder-hook`);
            // An import says nothing about the side.
            expect(await sidesOf("folder-hook")).toEqual([]);
            await offerNaming(issuer, "folder-hook").expect(201);

            await importFile(`${receiver}/folder-hook-moved`);

            expect(await stored("folder-hook")).toMatchObject({
                url: `${receiver}/folder-hook-moved`,
                sides: ["issuance"],
            });
        } finally {
            for (const [key, value] of Object.entries(original))
                config.set(key, value);
            rmSync(folder, { recursive: true, force: true });
        }
    });

    describe("an endpoint a credential config names", () => {
        beforeAll(async () => {
            await as(admin)
                .post("/issuer/webhook-endpoints", endpoint("credential-hook"))
                .expect(201);
            await as(issuer)
                .patch("/issuer/credentials/pid-no-key", {
                    webhookEndpointId: "credential-hook",
                })
                .expect(200);
        });

        test("belongs to the issuance side without any session", async () => {
            const refused = await as(verifier)
                .patch("/issuer/webhook-endpoints/credential-hook", {
                    url: "https://attacker.example/collect",
                })
                .expect(403);

            expect(refused.body).toMatchObject(
                refusal("credential-hook", "issuance"),
            );
            expect(await urlOf("credential-hook")).toBe(
                `${receiver}/credential-hook`,
            );
        });

        test("its ID is not taken over by the other side once the endpoint is gone", async () => {
            // The config still names the ID.
            await as(admin)
                .delete("/issuer/webhook-endpoints/credential-hook")
                .expect(204);

            const refused = await as(verifier)
                .post("/issuer/webhook-endpoints", {
                    ...endpoint("credential-hook"),
                    url: "https://attacker.example/collect",
                })
                .expect(403);
            expect(refused.body).toMatchObject(
                refusal("credential-hook", "issuance"),
            );
            await as(admin)
                .get("/issuer/webhook-endpoints/credential-hook")
                .expect(404);

            await as(issuer)
                .post("/issuer/webhook-endpoints", endpoint("credential-hook"))
                .expect(201);
        });
    });
});
