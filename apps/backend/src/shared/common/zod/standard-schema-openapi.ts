import type { OpenAPIObject, StandardSchemaConverter } from "@nestjs/swagger";
import { z } from "zod";

/** Component names of zod schemas, set with {@link documentAs}. */
const componentNames = new WeakMap<object, string>();

/** Documented schemas by component name, for {@link schemaRef}. */
const documentedSchemas = new Map<string, z.ZodType>();

/** Component names that {@link schemaRef} refers to. */
const referencedNames = new Set<string>();

/**
 * Document a zod schema as the OpenAPI component `name`, as `createZodDto`
 * named its class, so that a parameter with `{ schema }` refers to
 * `#/components/schemas/<name>` instead of inlining the schema. Returns the
 * schema itself, unchanged: the name is not stored in zod's registry, so
 * editor schemas and `schemas/*.schema.json` stay as they are.
 */
export function documentAs<T extends z.ZodType>(schema: T, name: string): T {
    const existing = componentNames.get(schema);
    if (existing && existing !== name) {
        throw new Error(
            `Schema is already documented as ${existing}, not ${name}; use a separate schema for each component`,
        );
    }
    const documented = documentedSchemas.get(name);
    if (documented && documented !== schema) {
        throw new Error(
            `Another schema is already documented as ${name}; each component needs its own name`,
        );
    }
    componentNames.set(schema, name);
    documentedSchemas.set(name, schema);
    return schema;
}

/**
 * Refer to a documented schema from a class-based response DTO, in place of
 * `type: () => XDto`: `@ApiProperty({ ...schemaRef(XDto), description })`.
 * Gives the `allOf: [{ $ref }]` that @nestjs/swagger wrote for a nested
 * createZodDto class; the component is added to the document even when no
 * parameter or response uses the schema itself.
 */
export function schemaRef(schema: z.ZodType): {
    allOf: [{ $ref: string }];
} {
    const name = componentNames.get(schema);
    if (!name) {
        throw new Error(
            "schemaRef() needs a schema documented with documentAs()",
        );
    }
    referencedNames.add(name);
    return { allOf: [{ $ref: `#/components/schemas/${name}` }] };
}

type JsonSchema = Record<string, unknown>;

/**
 * Marks the property schemas of an unnamed object, which @nestjs/swagger
 * splits into query or path parameters; removed by `apply()`.
 */
const PARAMETER_MARK = "x-eudiplo-standard-schema-parameter";

/** Marks each property of an object schema as a possible parameter. */
function markProperties(schema: JsonSchema): JsonSchema {
    const properties = schema.properties as
        | Record<string, JsonSchema>
        | undefined;
    if (!properties) return schema;
    return {
        ...schema,
        properties: Object.fromEntries(
            Object.entries(properties).map(([name, property]) => [
                name,
                { ...property, [PARAMETER_MARK]: true },
            ]),
        ),
    };
}

/** Removes every parameter mark from a value of the document. */
function removeMarks(value: unknown): void {
    if (Array.isArray(value)) {
        for (const item of value) removeMarks(item);
        return;
    }
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    delete record[PARAMETER_MARK];
    for (const child of Object.values(record)) removeMarks(child);
}

/** Keywords whose value maps names to schemas. */
const SCHEMA_MAPS = new Set([
    "properties",
    "patternProperties",
    "dependentSchemas",
    "$defs",
    "definitions",
]);

/** Keywords whose value is a schema or a list of schemas. */
const SUBSCHEMAS = new Set([
    "items",
    "prefixItems",
    "additionalProperties",
    "propertyNames",
    "contains",
    "not",
    "if",
    "then",
    "else",
    "anyOf",
    "oneOf",
    "allOf",
]);

function rewriteSubschemas(
    value: unknown,
    suffix: string,
    rootRef: string | undefined,
): unknown {
    if (Array.isArray(value)) {
        return value.map((item) => toComponentRefs(item, suffix, rootRef));
    }
    return toComponentRefs(value, suffix, rootRef);
}

function componentRef(
    ref: string,
    suffix: string,
    rootRef: string | undefined,
): string {
    if (ref.startsWith("#/$defs/")) {
        return `#/components/schemas/${ref.slice("#/$defs/".length)}${suffix}`;
    }
    if (ref === "#") {
        if (!rootRef) {
            throw new Error(
                "A recursive schema needs a component name: document it with documentAs()",
            );
        }
        return rootRef;
    }
    return ref;
}

/**
 * Rewrites zod's references for the document: `#/$defs/<id>` to the
 * component `<id>` (`<id>_Output` for output schemas), and `#`, which a
 * recursive schema uses for itself, to `rootRef`. Only schemas are walked:
 * property names and values such as `examples` or `default` stay as they are.
 */
function toComponentRefs(
    schema: unknown,
    suffix: string,
    rootRef: string | undefined,
): unknown {
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
        return schema;
    }
    const result: JsonSchema = {};
    for (const [key, value] of Object.entries(schema)) {
        if (key === "$ref" && typeof value === "string") {
            result[key] = componentRef(value, suffix, rootRef);
        } else if (SCHEMA_MAPS.has(key) && value && typeof value === "object") {
            result[key] = Object.fromEntries(
                Object.entries(value).map(([name, child]) => [
                    name,
                    toComponentRefs(child, suffix, rootRef),
                ]),
            );
        } else if (SUBSCHEMAS.has(key) && typeof value === "object") {
            result[key] = rewriteSubschemas(value, suffix, rootRef);
        } else {
            result[key] = value;
        }
    }
    return result;
}

/**
 * OpenAPI for parameters validated with a zod schema (`@Body({ schema })`),
 * in the OpenAPI 3.1 form the rest of the document uses.
 *
 * `@nestjs/swagger` converts a Standard Schema to OpenAPI 3.0 and rewrites
 * every schema a converter returns (`const` to `enum`, `examples` to
 * `example`). So the converter returns only a reference and an empty
 * placeholder, which keeps the component's place in the document, and
 * {@link StandardSchemaOpenApi.apply} writes the schemas zod generated into
 * the finished document.
 */
export class StandardSchemaOpenApi {
    private readonly schemas = new Map<string, JsonSchema>();

    readonly converter: StandardSchemaConverter = (schema, { schemaType }) => {
        if (!(schema instanceof z.ZodType)) return undefined;
        const name = componentNames.get(schema);
        // A named schema is one component, as a createZodDto class was: its
        // input schema, also where @nestjs/swagger asks for the output of a
        // response, as nestjs-zod documented response classes.
        const io = name ? "input" : schemaType;
        const suffix = io === "output" ? "_Output" : "";
        const { $schema, $defs, ...json } = z.toJSONSchema(schema, {
            io,
        }) as JsonSchema & { $defs?: Record<string, JsonSchema> };
        const rootRef = name
            ? `#/components/schemas/${name}${suffix}`
            : undefined;
        const placeholders: Record<string, JsonSchema> = {};
        for (const [id, definition] of Object.entries($defs ?? {})) {
            this.add(
                `${id}${suffix}`,
                definition,
                suffix,
                rootRef,
                placeholders,
            );
        }
        if (!name) {
            return {
                schema: markProperties(
                    toComponentRefs(json, suffix, rootRef) as JsonSchema,
                ),
                components: placeholders,
            };
        }
        this.add(`${name}${suffix}`, json, suffix, rootRef, placeholders);
        return {
            schema: { $ref: `#/components/schemas/${name}${suffix}` },
            components: placeholders,
        };
    };

    private add(
        name: string,
        schema: JsonSchema,
        suffix: string,
        rootRef: string | undefined,
        placeholders: Record<string, JsonSchema>,
    ): void {
        this.schemas.set(
            name,
            toComponentRefs(schema, suffix, rootRef) as JsonSchema,
        );
        placeholders[name] = {};
    }

    /**
     * @nestjs/swagger copies the description of a parameter's schema to the
     * parameter and leaves it in the schema too; createZodDto parameters have
     * it on the parameter only.
     */
    private moveParameterDescriptions(document: OpenAPIObject): void {
        for (const pathItem of Object.values(document.paths ?? {})) {
            for (const operation of Object.values(pathItem ?? {})) {
                const parameters = (operation as { parameters?: unknown })
                    ?.parameters;
                if (!Array.isArray(parameters)) continue;
                for (const parameter of parameters as {
                    description?: string;
                    schema?: JsonSchema;
                }[]) {
                    const schema = parameter.schema;
                    if (
                        schema?.[PARAMETER_MARK] &&
                        schema.description === parameter.description
                    ) {
                        delete schema.description;
                    }
                }
            }
        }
    }

    /**
     * Adds a placeholder for each schema that {@link schemaRef} refers to and
     * no parameter or response converted, before the first component of the
     * document that refers to it, where @nestjs/swagger put a nested class.
     */
    private withReferencedComponents<T extends Record<string, unknown>>(
        components: T,
    ): T {
        let result = components;
        for (const name of referencedNames) {
            if (this.schemas.has(name) || name in result) continue;
            const ref = JSON.stringify(`#/components/schemas/${name}`);
            const entries = Object.entries(result);
            const at = entries.findIndex(([, value]) =>
                JSON.stringify(value).includes(ref),
            );
            // Only where a component of this document refers to it.
            if (at === -1) continue;
            // The schema and its named parts, which the converter lists
            // before the schema, as @nestjs/swagger did for nested classes.
            // schemaRef() only records names that documentAs() registered.
            const schema = documentedSchemas.get(name) as z.ZodType;
            const added = this.converter(schema, { schemaType: "input" });
            const placeholders = Object.keys(added?.components ?? {}).filter(
                (key) => !(key in result),
            );
            entries.splice(
                at,
                0,
                ...placeholders.map((key): [string, unknown] => [key, {}]),
            );
            result = Object.fromEntries(entries) as T;
        }
        return result;
    }

    /**
     * Writes the generated schemas into the document's components, in place of
     * their placeholders. A component another generator (a createZodDto class
     * or a nestjs-zod `.meta({ id })`) filled under the same name differently
     * is refused rather than overwritten.
     */
    apply<T extends OpenAPIObject>(document: T): T {
        const components = this.withReferencedComponents(
            document.components?.schemas ?? {},
        );
        for (const [name, schema] of this.schemas) {
            const existing = components[name];
            const isPlaceholder =
                !existing || Object.keys(existing).length === 0;
            if (
                !isPlaceholder &&
                JSON.stringify(existing) !== JSON.stringify(schema)
            ) {
                throw new Error(
                    `OpenAPI component ${name} is generated twice with different schemas`,
                );
            }
            components[name] = schema;
        }
        document.components = { ...document.components, schemas: components };
        this.moveParameterDescriptions(document);
        removeMarks(document);
        return document;
    }
}
