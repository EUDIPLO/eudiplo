import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { clientToken, setupIssuanceTestApp } from "../utils.js";

const receiver = "https://receiver.example";

/**
 * A webhook endpoint receives what the side that uses it sends, presented
 * and issued credentials included. Both manage roles may keep endpoints,
 * but only a caller that manages every side using one may change where it
 * points, delete it, replace its signing secret or send its events again.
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
    const refusal = (id: string, side: "issuance" | "presentation") => ({
        code: "USED_BY_OTHER_SIDE",
        message: `Webhook endpoint "${id}" is used by the ${side} side, so changing it needs ${side}:manage as well (tenant:admin includes both)`,
        sides: [side],
        requiredRoles: [`${side}:manage`],
    });
    const urlOf = async (id: string) =>
        (await as(admin).get(`/issuer/webhook-endpoints/${id}`).expect(200))
            .body.url as string;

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

    test("either manage role changes an endpoint nothing uses", async () => {
        await as(issuer)
            .post("/issuer/webhook-endpoints", endpoint("unused-hook"))
            .expect(201);

        await as(verifier)
            .patch("/issuer/webhook-endpoints/unused-hook", {
                url: `${receiver}/moved`,
            })
            .expect(200);
        await as(issuer)
            .post("/issuer/webhook-endpoints/unused-hook/signing-secret")
            .expect(200);
        await as(verifier)
            .delete("/issuer/webhook-endpoints/unused-hook")
            .expect(204);
    });

    describe("an endpoint a presentation config names", () => {
        beforeAll(async () => {
            await as(issuer)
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

        test("presentation:manage changes it", async () => {
            await as(verifier)
                .patch("/issuer/webhook-endpoints/verifier-hook", {
                    description: "Results of the PID check",
                })
                .expect(200);
            await as(verifier)
                .post("/issuer/webhook-endpoints/verifier-hook/resume")
                .expect(200);
        });

        test("once an issuance session names it too, only a caller managing both sides changes it", async () => {
            await as(issuer)
                .post("/issuer/offer", {
                    response_type: "uri",
                    credentialConfigurationIds: ["pid-no-key"],
                    flow: "pre_authorized_code",
                    webhookEndpointId: "verifier-hook",
                })
                .expect(201);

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

    test("an endpoint only an offer names belongs to the issuance side", async () => {
        await as(verifier)
            .post("/issuer/webhook-endpoints", endpoint("offer-hook"))
            .expect(201);
        const offer = await as(issuer)
            .post("/issuer/offer", {
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
                webhookEndpointId: "offer-hook",
            })
            .expect(201);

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

    describe("an endpoint a credential config names", () => {
        beforeAll(async () => {
            await as(verifier)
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
