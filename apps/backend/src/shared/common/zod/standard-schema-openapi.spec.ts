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

    it("keeps a query parameter's description on the parameter only, as createZodDto did", () => {
        const openApi = new StandardSchemaOpenApi();
        const converted = openApi.converter(
            z.object({ q: z.string().meta({ description: "Text to find" }) }),
            { schemaType: "input" },
        );
        // @nestjs/swagger splits the object into parameters and copies the
        // description to each, leaving it in the schema as well.
        const property = (
            converted?.schema as { properties: Record<string, object> }
        ).properties.q;
        const document = emptyDocument();
        document.paths = {
            "/x": {
                get: {
                    responses: {},
                    parameters: [
                        {
                            name: "q",
                            in: "query",
                            description: "Text to find",
                            schema: { ...property },
                        },
                    ],
                },
            },
        };

        const parameter = openApi.apply(document).paths["/x"].get
            ?.parameters?.[0] as { description: string; schema: object };

        expect(parameter.description).toBe("Text to find");
        expect(parameter.schema).toEqual({ type: "string" });
    });

    function documentWithParameter(parameter: object) {
        const document = emptyDocument();
        document.paths = {
            "/x": { get: { responses: {}, parameters: [parameter as never] } },
        };
        return document;
    }

    it("leaves the description of a parameter it did not generate", () => {
        // createZodDto and @ApiQuery parameters carry no mark.
        const document = new StandardSchemaOpenApi().apply(
            documentWithParameter({
                name: "q",
                in: "query",
                description: "Text to find",
                schema: { type: "string", description: "Text to find" },
            }),
        );

        expect(document.paths["/x"].get?.parameters?.[0]).toMatchObject({
            schema: { type: "string", description: "Text to find" },
        });
    });

    it("keeps a schema description that differs from the parameter's", () => {
        const openApi = new StandardSchemaOpenApi();
        const converted = openApi.converter(
            z.object({ q: z.string().meta({ description: "A" }) }),
            { schemaType: "input" },
        );
        const property = (
            converted?.schema as { properties: Record<string, object> }
        ).properties.q;

        const document = openApi.apply(
            documentWithParameter({
                name: "q",
                in: "query",
                description: "B",
                schema: { ...property },
            }),
        );

        expect(document.paths["/x"].get?.parameters?.[0]).toEqual({
            name: "q",
            in: "query",
            description: "B",
            schema: { type: "string", description: "A" },
        });
    });

    it("removes its marks from request bodies as well", () => {
        const openApi = new StandardSchemaOpenApi();
        const converted = openApi.converter(z.object({ a: z.string() }), {
            schemaType: "input",
        });
        const document = emptyDocument();
        document.paths = {
            "/x": {
                post: {
                    responses: {},
                    requestBody: {
                        content: {
                            "application/json": {
                                schema: converted?.schema as object,
                            },
                        },
                    },
                },
            },
        };

        expect(JSON.stringify(openApi.apply(document))).not.toContain(
            "x-eudiplo-standard-schema-parameter",
        );
    });

    it("leaves an unnamed schema without properties unmarked", () => {
        expect(
            new StandardSchemaOpenApi().converter(z.array(z.string()), {
                schemaType: "input",
            })?.schema,
        ).toEqual({ type: "array", items: { type: "string" } });
    });
});
