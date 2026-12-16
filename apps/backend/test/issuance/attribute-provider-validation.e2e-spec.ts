import request from "supertest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type IssuanceTestContext, setupIssuanceTestApp } from "../utils.js";

/**
 * The attribute provider endpoints validate with `@Body({ schema })` and
 * NestJS's Standard Schema pipe instead of a createZodDto class; they answer
 * as before.
 */
describe("Attribute provider request validation", () => {
    let ctx: IssuanceTestContext;
    const api = () => request(ctx.app.getHttpServer());
    const auth = () => `Bearer ${ctx.authToken}`;

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp();
    });

    afterAll(async () => {
        await ctx?.app.close();
    });

    test("answers an invalid body with the validation error body", async () => {
        const res = await api()
            .post("/issuer/attribute-providers")
            .set("Authorization", auth())
            .send({ id: "", name: "CRM", url: "not a url", auth: {} })
            .expect(400);

        expect(res.body).toMatchObject({
            statusCode: 400,
            message: "Validation failed",
            errors: expect.arrayContaining([
                expect.objectContaining({ path: ["id"], code: "too_small" }),
                expect.objectContaining({ path: ["url"] }),
                expect.objectContaining({ path: ["auth", "type"] }),
            ]),
        });
        expect(res.body).not.toHaveProperty("error");
    });

    test("refuses unknown members, stores a valid body and updates it partially", async () => {
        const provider = {
            id: "validation-crm",
            name: "CRM",
            url: "https://crm.example.com/claims",
            auth: { type: "none" },
        };
        // The schema is strict, as it was under createZodDto.
        const unknown = await api()
            .post("/issuer/attribute-providers")
            .set("Authorization", auth())
            .send({ ...provider, unknownMember: true })
            .expect(400);
        expect(unknown.body.errors).toEqual([
            expect.objectContaining({ code: "unrecognized_keys", path: [] }),
        ]);

        await api()
            .post("/issuer/attribute-providers")
            .set("Authorization", auth())
            .send(provider)
            .expect(201);

        const updated = await api()
            .patch("/issuer/attribute-providers/validation-crm")
            .set("Authorization", auth())
            .send({ name: "CRM renamed" })
            .expect(200);
        expect(updated.body).toMatchObject({
            id: "validation-crm",
            name: "CRM renamed",
            url: "https://crm.example.com/claims",
        });

        await api()
            .patch("/issuer/attribute-providers/validation-crm")
            .set("Authorization", auth())
            .send({ url: "not a url" })
            .expect(400);
    });

    // The Standard Schema pipe strips own __proto__ keys before it validates,
    // so a strict schema no longer refuses them (createZodDto answered 400).
    test("drops an own __proto__ member instead of refusing it", async () => {
        const created = await api()
            .post("/issuer/attribute-providers")
            .set("Authorization", auth())
            .set("Content-Type", "application/json")
            .send(
                '{"__proto__":{"polluted":true},"id":"validation-proto","name":"CRM","url":"https://crm.example.com/claims","auth":{"type":"none"}}',
            )
            .expect(201);

        expect(created.body).not.toHaveProperty("polluted");
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });
});
