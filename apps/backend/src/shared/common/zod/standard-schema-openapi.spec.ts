import type { OpenAPIObject } from "@nestjs/swagger";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
    documentAs,
    StandardSchemaOpenApi,
} from "./standard-schema-openapi.js";

function emptyDocument(schemas: Record<string, unknown> = {}): OpenAPIObject {
    return {
        openapi: "3.1.0",
        info: { title: "t", version: "1" },
        paths: {},
        components: { schemas },
    } as OpenAPIObject;
}

describe("StandardSchemaOpenApi", () => {
    it("refers a documented schema to its component and writes zod's 3.1 schema into it", () => {
        const schema = documentAs(
            z.object({
                id: z.string(),
                kind: z.literal("none"),
                note: z.string().nullable(),
            }),
            "ExampleDto",
        );
        const openApi = new StandardSchemaOpenApi();

        const converted = openApi.converter(schema, { schemaType: "input" });

        expect(converted).toEqual({
            schema: { $ref: "#/components/schemas/ExampleDto" },
            components: { ExampleDto: {} },
        });
        const document = openApi.apply(emptyDocument({ ExampleDto: {} }));
        const component = document.components?.schemas?.ExampleDto;
        // Exactly what zod generates, without its $schema.
        const { $schema: _dialect, ...generated } = z.toJSONSchema(schema, {
            io: "input",
        });
        expect(component).toEqual(generated);
        expect(component).toMatchObject({
            properties: {
                // A property named id stays; only the id keyword is removed.
                id: { type: "string" },
                // OpenAPI 3.1 forms that @nestjs/swagger would turn into 3.0.
                kind: { type: "string", const: "none" },
                note: { type: ["string", "null"] },
            },
            required: ["id", "kind", "note"],
        });
    });

    it("keeps a component's place in the document", () => {
        const openApi = new StandardSchemaOpenApi();
        openApi.converter(documentAs(z.object({}), "Second"), {
            schemaType: "input",
        });

        const document = openApi.apply(
            emptyDocument({ First: { type: "object" }, Second: {}, Third: {} }),
        );

        expect(Object.keys(document.components?.schemas ?? {})).toEqual([
            "First",
            "Second",
            "Third",
        ]);
    });

    it("turns named sub-schemas into components, suffixed _Output for output", () => {
        const shared = z
            .object({ value: z.string() })
            .meta({ id: "SharedPart" });
        const schema = documentAs(
            z.object({ part: shared }),
            "WithSharedPartDto",
        );
        const openApi = new StandardSchemaOpenApi();

        const converted = openApi.converter(schema, { schemaType: "output" });

        expect(converted).toEqual({
            schema: { $ref: "#/components/schemas/WithSharedPartDto_Output" },
            components: { SharedPart_Output: {}, WithSharedPartDto_Output: {} },
        });
        const schemas = openApi.apply(emptyDocument()).components?.schemas;
        expect(schemas?.WithSharedPartDto_Output).toMatchObject({
            properties: {
                part: { $ref: "#/components/schemas/SharedPart_Output" },
            },
        });
        expect(schemas?.SharedPart_Output).toMatchObject({
            properties: { value: { type: "string" } },
        });
    });

    it("inlines a schema that has no component name", () => {
        const converted = new StandardSchemaOpenApi().converter(
            z.object({ q: z.string() }),
            { schemaType: "input" },
        );

        expect(converted?.schema).toMatchObject({
            type: "object",
            properties: { q: { type: "string" } },
        });
    });

    it("leaves what is not a zod schema to @nestjs/swagger", () => {
        expect(
            new StandardSchemaOpenApi().converter(
                { "~standard": { version: 1 } },
                { schemaType: "input" },
            ),
        ).toBeUndefined();
    });

    it("refuses a second name for the same schema", () => {
        const schema = documentAs(z.object({}), "OnlyName");
        expect(documentAs(schema, "OnlyName")).toBe(schema);
        expect(() => documentAs(schema, "OtherName")).toThrow(
            "already documented as OnlyName",
        );
    });

    it("points a recursive schema at its own component", () => {
        interface Node {
            children: Node[];
        }
        const node: z.ZodType<Node> = z.object({
            get children() {
                return z.array(node);
            },
        });
        const openApi = new StandardSchemaOpenApi();
        openApi.converter(documentAs(node, "TreeNodeDto"), {
            schemaType: "input",
        });

        expect(
            openApi.apply(emptyDocument()).components?.schemas?.TreeNodeDto,
        ).toMatchObject({
            properties: {
                children: {
                    items: { $ref: "#/components/schemas/TreeNodeDto" },
                },
            },
        });
    });

    it("refuses a recursive schema without a component name", () => {
        interface Node {
            children: Node[];
        }
        const node: z.ZodType<Node> = z.object({
            get children() {
                return z.array(node);
            },
        });

        expect(() =>
            new StandardSchemaOpenApi().converter(node, {
                schemaType: "input",
            }),
        ).toThrow("needs a component name");
    });

    it("refuses to overwrite a component another generator filled differently", () => {
        const openApi = new StandardSchemaOpenApi();
        openApi.converter(documentAs(z.object({ a: z.string() }), "Taken"), {
            schemaType: "input",
        });

        expect(() =>
            openApi.apply(emptyDocument({ Taken: { type: "string" } })),
        ).toThrow("Taken is generated twice");
    });

    it("accepts a component another generator filled the same way", () => {
        const schema = z.object({ a: z.string() });
        const openApi = new StandardSchemaOpenApi();
        openApi.converter(documentAs(schema, "Shared"), {
            schemaType: "input",
        });
        const { $schema: _dialect, ...same } = z.toJSONSchema(schema, {
            io: "input",
        });

        expect(
            openApi.apply(emptyDocument({ Shared: same })).components?.schemas
                ?.Shared,
        ).toEqual(same);
    });
});
