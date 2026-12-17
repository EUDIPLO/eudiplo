import type { OpenAPIObject } from "@nestjs/swagger";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
    documentAs,
    StandardSchemaOpenApi,
    schemaRef,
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

    it("documents a named schema by its input, also where a response asks for the output, as nestjs-zod did", () => {
        const shared = z
            .object({ value: z.string() })
            .meta({ id: "SharedPart" });
        const schema = documentAs(
            z.object({ part: shared, count: z.number().default(1) }),
            "WithSharedPartDto",
        );
        const openApi = new StandardSchemaOpenApi();

        const converted = openApi.converter(schema, { schemaType: "output" });

        expect(converted).toEqual({
            schema: { $ref: "#/components/schemas/WithSharedPartDto" },
            components: { SharedPart: {}, WithSharedPartDto: {} },
        });
        const schemas = openApi.apply(emptyDocument()).components?.schemas;
        expect(schemas?.SharedPart).toMatchObject({
            properties: { value: { type: "string" } },
        });
        // The input side: a defaulted member is optional, as a client sends it.
        expect(schemas?.WithSharedPartDto).toMatchObject({
            properties: {
                part: { $ref: "#/components/schemas/SharedPart" },
                count: { default: 1 },
            },
            required: ["part"],
        });
    });

    it("suffixes the named sub-schemas of an unnamed output schema with _Output", () => {
        const shared = z
            .object({ value: z.string() })
            .meta({ id: "OutputPart" });
        const openApi = new StandardSchemaOpenApi();

        const converted = openApi.converter(z.object({ part: shared }), {
            schemaType: "output",
        });

        expect(converted?.components).toEqual({ OutputPart_Output: {} });
        expect(converted?.schema).toMatchObject({
            properties: {
                part: { $ref: "#/components/schemas/OutputPart_Output" },
            },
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

    it("refuses a second schema under a name already in use", () => {
        documentAs(z.object({ a: z.string() }), "Taken twice");
        expect(() =>
            documentAs(z.object({ b: z.string() }), "Taken twice"),
        ).toThrow("already documented as Taken twice");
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

    describe("schemaRef", () => {
        it("refers to a documented schema as @nestjs/swagger did to a nested class", () => {
            const ref = documentAs(z.object({ a: z.string() }), "NestedRef");

            expect(schemaRef(ref)).toEqual({
                allOf: [{ $ref: "#/components/schemas/NestedRef" }],
            });
        });

        it("leaves out a referenced schema no component of the document refers to", () => {
            schemaRef(
                documentAs(z.object({ a: z.string() }), "NotInThisDocument"),
            );

            const schemas = new StandardSchemaOpenApi().apply(
                emptyDocument({ Other: { type: "object" } }),
            ).components?.schemas;

            expect(Object.keys(schemas ?? {})).toEqual(["Other"]);
        });

        it("adds the named parts of a referenced schema before it", () => {
            const part = z.object({ v: z.string() }).meta({ id: "RefPart" });
            const allOf = schemaRef(
                documentAs(z.object({ part }), "RefWithPart"),
            );

            const schemas = new StandardSchemaOpenApi().apply(
                emptyDocument({
                    Referrer: { type: "object", properties: { x: allOf } },
                }),
            ).components?.schemas;

            expect(Object.keys(schemas ?? {})).toEqual([
                "RefPart",
                "RefWithPart",
                "Referrer",
            ]);
            expect(schemas?.RefWithPart).toMatchObject({
                properties: {
                    part: { $ref: "#/components/schemas/RefPart" },
                },
            });
        });

        it("keeps a referenced schema a response already converted where the converter put it", () => {
            const schema = documentAs(
                z.object({ id: z.string() }),
                "UsedAndReferenced",
            );
            const allOf = schemaRef(schema);
            const openApi = new StandardSchemaOpenApi();
            openApi.converter(schema, { schemaType: "output" });

            const schemas = openApi.apply(
                emptyDocument({
                    Referrer: { type: "object", properties: { x: allOf } },
                    UsedAndReferenced: {},
                }),
            ).components?.schemas;

            expect(Object.keys(schemas ?? {})).toEqual([
                "Referrer",
                "UsedAndReferenced",
            ]);
            expect(schemas?.UsedAndReferenced).toMatchObject({
                properties: { id: { type: "string" } },
            });
        });

        it("adds a named part two referenced schemas share once", () => {
            const part = z
                .object({ v: z.string() })
                .meta({ id: "SharedRefPart" });
            const first = schemaRef(
                documentAs(z.object({ part }), "FirstWithPart"),
            );
            const second = schemaRef(
                documentAs(z.object({ part }), "SecondWithPart"),
            );

            const schemas = new StandardSchemaOpenApi().apply(
                emptyDocument({
                    Referrer: {
                        type: "object",
                        properties: { a: first, b: second },
                    },
                }),
            ).components?.schemas;

            expect(Object.keys(schemas ?? {})).toEqual([
                "SharedRefPart",
                "FirstWithPart",
                "SecondWithPart",
                "Referrer",
            ]);
        });

        it("refuses a schema without a component name", () => {
            expect(() => schemaRef(z.object({}))).toThrow("documentAs");
        });

        it("adds a referenced schema no parameter uses before the first component that refers to it", () => {
            const ref = documentAs(
                z.object({ secretRef: z.string() }),
                "OnlyReferenced",
            );
            const allOf = schemaRef(ref);

            const schemas = new StandardSchemaOpenApi().apply(
                emptyDocument({
                    First: { type: "object" },
                    Referrer: {
                        type: "object",
                        properties: { secret: { ...allOf } },
                    },
                }),
            ).components?.schemas;

            expect(Object.keys(schemas ?? {})).toEqual([
                "First",
                "OnlyReferenced",
                "Referrer",
            ]);
            expect(schemas?.OnlyReferenced).toMatchObject({
                properties: { secretRef: { type: "string" } },
            });
        });
    });
});
