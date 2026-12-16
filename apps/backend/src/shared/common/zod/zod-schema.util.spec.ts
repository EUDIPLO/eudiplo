import { BadRequestException, type PipeTransform } from "@nestjs/common";
import { createZodDto } from "nestjs-zod";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
    createAppValidationPipe,
    createConfigBodyPipe,
} from "./zod-schema.util.js";

const schema = z
    .object({
        id: z.string(),
        description: z.string().optional(),
        lifetime: z.number().min(1).optional(),
        label: z.string().nullable().optional(),
    })
    .strict()
    .superRefine((value, context) => {
        if (value.id === "refined") {
            context.addIssue({ code: "custom", message: "refined" });
        }
    });

const readOnly = ["tenantId", "createdAt"];

function run(pipe: PipeTransform, body: unknown) {
    return pipe.transform(body, { type: "body" });
}

describe("createConfigBodyPipe", () => {
    const create = createConfigBodyPipe(schema, { readOnly });
    const partial = createConfigBodyPipe(schema, { readOnly, partial: true });

    it("rejects unknown fields with the validation error format", async () => {
        const error = await run(create, { id: "a", descripton: "typo" }).catch(
            (caught: unknown) => caught,
        );
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).getResponse()).toMatchObject({
            message: "Validation failed",
            errors: [expect.objectContaining({ code: "unrecognized_keys" })],
        });
    });

    it("drops the read-only fields of a GET response and passes the body on as sent", async () => {
        await expect(
            run(create, {
                id: "a",
                lifetime: 5,
                tenantId: "t",
                createdAt: "2026-10-07",
            }),
        ).resolves.toEqual({ id: "a", lifetime: 5 });
    });

    it("treats null like a missing optional field on create, but keeps null where it is allowed", async () => {
        await expect(
            run(create, { id: "a", lifetime: null, label: null }),
        ).resolves.toEqual({ id: "a", label: null });
        await expect(run(create, { id: null })).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });

    it("applies object refinements on create", async () => {
        await expect(run(create, { id: "refined" })).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });

    it("accepts partial updates, keeps null to clear optional fields and still rejects unknown fields", async () => {
        await expect(run(partial, { lifetime: 2 })).resolves.toEqual({
            lifetime: 2,
        });
        await expect(run(partial, { lifetime: null })).resolves.toEqual({
            lifetime: null,
        });
        await expect(run(partial, { id: null })).rejects.toBeInstanceOf(
            BadRequestException,
        );
        await expect(run(partial, { lifetme: 2 })).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });
});

describe("createAppValidationPipe", () => {
    const schema = z.object({
        id: z.string().min(1),
        url: z.url(),
        port: z
            .string()
            .transform((value) => Number(value))
            .optional(),
        auth: z.discriminatedUnion("type", [
            z.object({ type: z.literal("none") }),
            z.object({ type: z.literal("apiKey"), key: z.string() }),
        ]),
    });
    class SchemaDto extends createZodDto(schema) {}
    const pipe = createAppValidationPipe();

    /** The same body, through a createZodDto class and through `{ schema }`. */
    async function bothWays(value: unknown) {
        const run = (metadata: Parameters<PipeTransform["transform"]>[1]) =>
            Promise.resolve()
                .then(() => pipe.transform(value, metadata))
                .then(
                    (result) => ({ result }),
                    (error: unknown) => ({ error }),
                );
        return Promise.all([
            run({ type: "body", metatype: SchemaDto }),
            run({ type: "body", metatype: Object, schema } as never),
        ]);
    }

    function bodyOf(outcome: { error?: unknown }) {
        expect(outcome.error).toBeInstanceOf(BadRequestException);
        const { timestamp, ...body } = (
            outcome.error as BadRequestException
        ).getResponse() as Record<string, unknown>;
        expect(typeof timestamp).toBe("string");
        return body;
    }

    it("answers an invalid body with the same 400 either way", async () => {
        const [dto, standard] = await bothWays({
            id: "",
            url: "not a url",
            auth: { type: "apiKey" },
            extra: true,
        });

        expect(bodyOf(standard)).toEqual(bodyOf(dto));
        expect(bodyOf(standard)).toMatchObject({
            statusCode: 400,
            message: "Validation failed",
            errors: expect.arrayContaining([
                expect.objectContaining({ path: ["id"], code: "too_small" }),
                expect.objectContaining({ path: ["url"] }),
                expect.objectContaining({ path: ["auth", "key"] }),
            ]),
        });
    });

    it("returns the same parsed value either way: transformed, unknown keys dropped", async () => {
        const [dto, standard] = await bothWays({
            id: "crm",
            url: "https://crm.example.com",
            port: "8080",
            auth: { type: "none" },
            extra: true,
        });

        expect(standard).toEqual(dto);
        expect(standard).toEqual({
            result: {
                id: "crm",
                url: "https://crm.example.com",
                port: 8080,
                auth: { type: "none" },
            },
        });
    });

    it("leaves a parameter with neither a DTO class nor a schema alone", async () => {
        await expect(
            pipe.transform("raw", { type: "param", metatype: String }),
        ).resolves.toBe("raw");
    });

    it("maps a Standard Schema issue without a code and with object path segments", async () => {
        const schema = {
            "~standard": {
                version: 1,
                vendor: "test",
                validate: () => ({
                    issues: [{ message: "bad", path: [{ key: "a" }, 0] }],
                }),
            },
        };

        const error = await Promise.resolve()
            .then(() =>
                pipe.transform({}, {
                    type: "body",
                    metatype: Object,
                    schema,
                } as never),
            )
            .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).getResponse()).toMatchObject({
            errors: [{ path: ["a", 0], message: "bad", code: "custom" }],
        });
    });
});
