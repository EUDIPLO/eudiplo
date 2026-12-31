import { DISPLAY_COLOR_MESSAGE } from "@eudiplo/config-format/display-entries.js";
import { BadRequestException } from "@nestjs/common";
import { describe, expect, test } from "vitest";
import { createConfigBodyPipe } from "../../../../shared/common/zod/zod-schema.util.js";
import {
    AttestationLoS,
    SchemaMetaBindingType,
    SchemaMetaConfigSchema,
    SchemaMetaFrameworkType,
    SchemaUriEntrySchema,
    TrustAuthorityEntrySchema,
} from "../dto/schema-meta-config.schema.js";
import { CredentialConfigCreateSchema } from "./credential-config.schema.js";

const credentialConfig = {
    id: "pid",
    config: {
        format: "dc+sd-jwt",
        display: [],
    },
    fields: [],
};

describe("CredentialConfigCreateSchema active credential policy", () => {
    test("requires status management when the policy is enabled", () => {
        const result = CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            statusManagement: false,
            activeCredentials: { enabled: true },
        });

        expect(result.success).toBe(false);
        expect(result.error?.issues).toEqual([
            expect.objectContaining({
                path: ["statusManagement"],
                message:
                    "statusManagement must be enabled when activeCredentials is enabled.",
            }),
        ]);
    });

    test("accepts the single-active-credential policy", () => {
        const result = CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            statusManagement: true,
            activeCredentials: { enabled: true, tracking: "internal" },
        });

        expect(result.success).toBe(true);
    });

    test("rejects the unsupported maxActive option", () => {
        const result = CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            statusManagement: true,
            activeCredentials: { enabled: true, maxActive: 2 },
        });

        expect(result.success).toBe(false);
    });

    test("allows an existing policy to be cleared", () => {
        const result = CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            activeCredentials: null,
        });

        expect(result.success).toBe(true);
    });
});

describe("CredentialConfigCreateSchema revokeWithWalletUnit", () => {
    test("requires status management", () => {
        const result = CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            revokeWithWalletUnit: true,
        });

        expect(result.success).toBe(false);
        expect(result.error?.issues).toEqual([
            expect.objectContaining({
                path: ["statusManagement"],
                message:
                    "statusManagement must be enabled when revokeWithWalletUnit is enabled.",
            }),
        ]);
    });

    test("accepts it with status management, with and without key attestations", () => {
        for (const requirement of [{}, { keyAttestationsRequired: {} }]) {
            const result = CredentialConfigCreateSchema.safeParse({
                ...credentialConfig,
                config: { ...credentialConfig.config, ...requirement },
                statusManagement: true,
                revokeWithWalletUnit: true,
            });

            expect(result.success).toBe(true);
        }
    });

    test("accepts it disabled without either", () => {
        expect(
            CredentialConfigCreateSchema.safeParse({
                ...credentialConfig,
                revokeWithWalletUnit: false,
            }).success,
        ).toBe(true);
    });
});

describe("CredentialConfigCreateSchema timeGranularity", () => {
    test.each([1, 60, 3600, null, undefined])("accepts %s", (value) => {
        const result = CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            timeGranularity: value,
        });

        expect(result.success).toBe(true);
        expect(result.data?.timeGranularity).toBe(value);
    });

    // Coarser than an hour would outrun the margin key chains are rotated with.
    test.each([0, -1, 1.5, 3601])("refuses %s", (value) => {
        const result = CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            timeGranularity: value,
        });

        expect(result.error?.issues).toEqual([
            expect.objectContaining({ path: ["timeGranularity"] }),
        ]);
    });
});

describe("CredentialConfigCreateSchema authorizationServers", () => {
    test.each([
        [["keycloak"]],
        [["keycloak", "issuer-built-in"]],
        [null],
        [undefined],
    ])("accepts %j", (value) => {
        const result = CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            authorizationServers: value,
        });

        expect(result.success).toBe(true);
        expect(result.data?.authorizationServers).toEqual(value);
    });

    // An empty list would allow no server: null or leaving it out means any.
    test.each([
        [[]],
        [[""]],
        [["keycloak", "keycloak"]],
        ["keycloak"],
        [Array.from({ length: 101 }, (_, index) => `as-${index}`)],
    ])("refuses %j", (value) => {
        const result = CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            authorizationServers: value,
        });

        expect(result.success).toBe(false);
        expect(result.error?.issues[0].path[0]).toBe("authorizationServers");
    });
});

describe("CredentialConfigCreateSchema schemaMeta", () => {
    const keys = (schema: { shape: object }) =>
        Object.keys(schema.shape).sort();
    const stored = CredentialConfigCreateSchema.shape.schemaMeta
        .unwrap()
        .unwrap();

    // Publishing schema metadata with a credentialConfigId stores the publish
    // config as schemaMeta, so the stored schema must accept everything the
    // publish request accepts.
    test("has the fields of the schema metadata publish request", () => {
        expect(keys(stored)).toEqual(keys(SchemaMetaConfigSchema));
        expect(keys(stored.shape.schemaURIs.unwrap().element)).toEqual(
            keys(SchemaUriEntrySchema),
        );
        expect(keys(stored.shape.trustedAuthorities.unwrap().element)).toEqual(
            keys(TrustAuthorityEntrySchema),
        );
    });

    test.each(Object.values(SchemaMetaFrameworkType))(
        "accepts a full publish config with frameworkType %s",
        (frameworkType) => {
            const config = {
                id: "https://schemas.example/pid",
                name: "PID",
                version: "1.0.0",
                rulebookURI: "https://rules.example/pid.md",
                attestationLoS: AttestationLoS.HIGH,
                bindingType: SchemaMetaBindingType.KEY,
                schemaURIs: [
                    {
                        credentialConfigId: "pid",
                        format: "dc+sd-jwt",
                        uri: "https://schemas.example/pid.json",
                        meta: { vct: "urn:example:pid" },
                    },
                ],
                trustedAuthorities: [
                    {
                        trustListId: "trust-list",
                        frameworkType,
                        value: "https://trust.example/list",
                        verificationMethod: { kty: "EC" },
                    },
                    { verificationMethod: '{"kty":"EC"}' },
                ],
            };
            expect(SchemaMetaConfigSchema.safeParse(config).success).toBe(true);

            expect(stored.safeParse(config).error?.issues).toBeUndefined();
        },
    );

    test.each([
        ["attestationLoS", Object.values(AttestationLoS)],
        ["bindingType", Object.values(SchemaMetaBindingType)],
    ] as const)("accepts every %s of the publish request", (field, values) => {
        for (const value of values) {
            const config = {
                version: "1.0.0",
                attestationLoS: AttestationLoS.HIGH,
                bindingType: SchemaMetaBindingType.KEY,
                [field]: value,
            };
            expect(SchemaMetaConfigSchema.safeParse(config).success).toBe(true);
            expect(stored.safeParse(config).error?.issues).toBeUndefined();
        }
    });
});

describe("CredentialConfigCreateSchema claim constraints", () => {
    const withConstraints = (constraints: unknown) => ({
        ...credentialConfig,
        fields: [
            {
                path: ["nationalities"],
                type: "array",
                constraints,
                children: [
                    {
                        path: [null],
                        type: "string",
                        constraints: { pattern: "^[A-Z]{2}$" },
                    },
                ],
            },
        ],
    });

    test("accepts JSON Schema validation and annotation keywords", () => {
        const result = CredentialConfigCreateSchema.safeParse(
            withConstraints({
                minItems: 1,
                uniqueItems: true,
                description: "Nationalities",
                items: { type: "string", title: "Nationality" },
                contains: true,
                anyOf: [{ maxItems: 3 }, false],
            }),
        );

        expect(result.error?.issues).toBeUndefined();
    });

    test("accepts object keywords with subschemas", () => {
        const result = CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            fields: [
                {
                    path: ["extras"],
                    type: "object",
                    constraints: {
                        additionalProperties: { type: "string" },
                        propertyNames: { pattern: "^[a-z]+$" },
                        properties: { note: { type: "string", maxLength: 80 } },
                    },
                },
            ],
        });

        expect(result.error?.issues).toBeUndefined();
    });

    test("refuses a formly widget, naming the keyword and path", () => {
        const result = CredentialConfigCreateSchema.safeParse(
            withConstraints({
                widget: {
                    formlyConfig: {
                        template: "<img src=x onerror=alert(1)>",
                        props: { safeHtml: true },
                    },
                },
            }),
        );

        expect(result.error?.issues).toEqual([
            expect.objectContaining({
                code: "unrecognized_keys",
                path: ["fields", 0, "constraints"],
                message:
                    "Unsupported JSON Schema keyword(s) in constraints: widget",
            }),
        ]);
    });

    test.each([
        ["in items", { items: { type: "string", widget: {} } }],
        ["in a list", { anyOf: [{ widget: {} }] }],
        ["in a map", { properties: { note: { "x-ui": {} } } }],
        ["of another kind", { format: "date" }],
    ])("refuses unknown keywords %s", (_, constraints) => {
        expect(
            CredentialConfigCreateSchema.safeParse(withConstraints(constraints))
                .success,
        ).toBe(false);
    });

    test("refuses unknown keywords in child fields", () => {
        const config = withConstraints({ minItems: 1 });
        config.fields[0].children[0].constraints = {
            pattern: "^[A-Z]{2}$",
            widget: {},
        } as never;

        expect(
            CredentialConfigCreateSchema.safeParse(config).error?.issues,
        ).toEqual([
            expect.objectContaining({
                path: ["fields", 0, "children", 0, "constraints"],
            }),
        ]);
    });

    test("refuses a subschema that is not an object or boolean", () => {
        expect(
            CredentialConfigCreateSchema.safeParse(
                withConstraints({ items: "string" }),
            ).success,
        ).toBe(false);
    });
});

describe("CredentialConfigCreateSchema claim patterns", () => {
    const withConstraints = (constraints: Record<string, unknown>) => ({
        ...credentialConfig,
        fields: [{ path: ["name"], type: "string", constraints }],
    });

    test.each([
        ["a lookahead", { pattern: "^(?=a)a+$" }],
        ["a backreference", { pattern: "^(a)\\1$" }],
        [
            "a two-digit backreference RE2 reads as octal",
            { pattern: "^(a)\\12$" },
        ],
        ["an RE2-only escape", { pattern: "^a\\z" }],
        ["an RE2 literal quote", { pattern: "\\Qa\\E" }],
        ["a long Unicode property name", { pattern: "\\p{Letter}" }],
        ["a pattern inside anyOf", { anyOf: [{ pattern: "(?=a)" }] }],
        ["an invalid pattern", { pattern: "[" }],
        [
            "a nested patternProperties key",
            {
                properties: {
                    inner: { patternProperties: { "(?!x)": {} } },
                },
            },
        ],
        ["a propertyNames pattern", { propertyNames: { pattern: "(?<=a)b" } }],
        ["a named backreference", { pattern: "^(?<a>x)\\k<a>$" }],
        ["an unknown escape", { pattern: "^\\e$" }],
        ["inline flags", { pattern: "(?i)abc" }],
        ["\\S inside a character class", { pattern: "[\\S]" }],
        [
            "a property named default",
            { properties: { default: { type: "string", pattern: "(?=x)" } } },
        ],
        ["an empty character class", { pattern: "^[]a$" }],
        ["a negated empty character class", { pattern: "^[^][a]$" }],
        ["an overlong pattern", { pattern: "a".repeat(1001) }],
        ["a pattern with a large program", { pattern: ".{1000}".repeat(20) }],
    ])("refuses %s", (_case, constraints) => {
        const result = CredentialConfigCreateSchema.safeParse(
            withConstraints(constraints),
        );

        expect(result.success).toBe(false);
        expect(result.error?.issues[0]?.message).toContain(
            "Claim patterns are matched with RE2",
        );
    });

    test.each([
        ["an RE2 pattern", { pattern: "^[A-Z]{2}\\d{3}$" }],
        [
            "a catastrophic pattern RE2 runs in linear time",
            { pattern: "^(a+)+$" },
        ],
        ["a short Unicode property name", { pattern: "^\\p{L}+$" }],
        ["a pattern key inside const", { const: { pattern: "(?=a)" } }],
    ])("accepts %s", (_case, constraints) => {
        const result = CredentialConfigCreateSchema.safeParse(
            withConstraints(constraints),
        );

        expect(result.success).toBe(true);
    });

    test.each([
        [
            "an array field's items",
            {
                path: ["values"],
                type: "array",
                constraints: { items: { pattern: "(?=a)" } },
            },
        ],
        [
            "a child field",
            {
                path: ["a"],
                type: "object",
                children: [
                    {
                        path: ["b"],
                        type: "string",
                        constraints: { pattern: "(?=x)" },
                    },
                ],
            },
        ],
    ])("refuses a pattern in %s", (_case, field) => {
        const result = CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            fields: [field],
        });

        expect(result.success).toBe(false);
        expect(JSON.stringify(result.error?.issues)).toContain(
            "Claim patterns are matched with RE2",
        );
    });

    test.each([
        [{ pattern: "(?=a)" }, ["pattern"]],
        [
            { properties: { inner: { patternProperties: { "(?!x)": {} } } } },
            ["properties", "inner", "patternProperties", "(?!x)"],
        ],
    ])("names the pattern's path in %j", (constraints, path) => {
        const result = CredentialConfigCreateSchema.safeParse(
            withConstraints(constraints),
        );

        expect(result.error?.issues[0]?.path).toEqual([
            "fields",
            0,
            "constraints",
            ...path,
        ]);
    });
});

describe("CredentialConfigCreateSchema display entries", () => {
    const withDisplay = (display: unknown[]) =>
        CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            config: { format: "dc+sd-jwt", display },
        });

    test("accepts entries with only name and locale and numerical colors", () => {
        const result = withDisplay([
            { name: "PID", locale: "en-US" },
            {
                name: "PID",
                locale: "de-DE",
                background_color: "rgb(18, 16, 124)",
                text_color: "#fff",
            },
        ]);

        expect(result.success).toBe(true);
    });

    test("refuses a color wallets cannot read", () => {
        const result = withDisplay([
            { name: "PID", locale: "en-US", text_color: "navy" },
        ]);

        expect(result.error?.issues).toEqual([
            expect.objectContaining({
                path: ["config", "display", 0, "text_color"],
                message: DISPLAY_COLOR_MESSAGE,
            }),
        ]);
    });

    test("refuses both on a partial update (PATCH) as well", async () => {
        const pipe = createConfigBodyPipe(CredentialConfigCreateSchema, {
            readOnly: [],
            partial: true,
        });
        const transform = (display: unknown[]) =>
            pipe.transform(
                { config: { format: "dc+sd-jwt", display } },
                { type: "body" },
            );

        await expect(
            transform([{ name: "PID", locale: "en-US", text_color: "navy" }]),
        ).rejects.toThrow(BadRequestException);
        await expect(
            transform([
                { name: "PID", locale: "en-US" },
                { name: "PID", locale: "en-us" },
            ]),
        ).rejects.toThrow(BadRequestException);
        await expect(
            transform([{ name: "PID", locale: "en-US", text_color: "#fff" }]),
        ).resolves.toEqual({
            config: {
                format: "dc+sd-jwt",
                display: [{ name: "PID", locale: "en-US", text_color: "#fff" }],
            },
        });
    });

    test("refuses a second entry for the same locale", () => {
        const result = withDisplay([
            { name: "PID", locale: "en-US" },
            { name: "PID (copy)", locale: "EN-us" },
        ]);

        expect(result.error?.issues).toEqual([
            expect.objectContaining({
                path: ["config", "display", 1, "locale"],
                message:
                    "Locale EN-us is already used by display entry 1. OID4VCI allows one display entry per language.",
            }),
        ]);
    });
});

describe("CredentialConfigCreateSchema claim field format", () => {
    const withFields = (fields: unknown[]) =>
        CredentialConfigCreateSchema.safeParse({ ...credentialConfig, fields });

    test("accepts date and date-time on string fields, nested ones included", () => {
        const result = withFields([
            { path: ["birth_date"], type: "string", format: "date" },
            {
                path: ["history"],
                type: "array",
                children: [
                    { path: ["at"], type: "string", format: "date-time" },
                ],
            },
        ]);

        expect(result.error?.issues).toBeUndefined();
    });

    test.each([
        [
            "a non-string field",
            [{ path: ["age"], type: "integer", format: "date" }],
            ["fields", 0, "format"],
        ],
        [
            "a nested non-string field",
            [
                {
                    path: ["address"],
                    type: "object",
                    children: [
                        { path: ["since"], type: "number", format: "date" },
                    ],
                },
            ],
            ["fields", 0, "children", 0, "format"],
        ],
    ])("refuses a format on %s", (_case, fields, path) => {
        expect(withFields(fields).error?.issues).toEqual([
            expect.objectContaining({
                path,
                message: 'format is only allowed on fields of type "string"',
            }),
        ]);
    });

    test("refuses other formats", () => {
        expect(
            withFields([{ path: ["mail"], type: "string", format: "email" }])
                .success,
        ).toBe(false);
    });
});

describe("CredentialConfigCreateSchema mDOC image elements", () => {
    const mdoc = (fields: unknown[], docType = "org.iso.18013.5.1.mDL") =>
        CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            config: { format: "mso_mdoc", docType, display: [] },
            fields,
        });

    test.each([
        ["in the default namespace", [{ path: ["portrait"] }]],
        [
            "with a namespace",
            [{ namespace: "org.iso.18013.5.1", path: ["portrait"] }],
        ],
        [
            "with the namespace in the path",
            [{ path: ["org.iso.18013.5.1", "portrait"] }],
        ],
    ])("accepts a portrait of format byte %s", (_case, fields) => {
        const result = mdoc(
            fields.map((field) => ({
                ...field,
                type: "string",
                format: "byte",
            })),
        );
        expect(result.error?.issues).toBeUndefined();
    });

    test.each([
        ["without format", { type: "string" }],
        ["with another format", { type: "string", format: "date" }],
        ["of another type", { type: "array" }],
    ])("refuses a portrait %s, naming the field", (_case, typing) => {
        expect(
            mdoc([
                { path: ["given_name"], type: "string" },
                { path: ["portrait"], ...typing },
            ]).error?.issues,
        ).toEqual([
            expect.objectContaining({
                path: ["fields", 1],
                message: expect.stringContaining(
                    'org.iso.18013.5.1/portrait carries an image, which mDOC encodes as a byte string: declare it with type "string" and format "byte"',
                ),
            }),
        ]);
    });

    test("refuses a PID portrait nested under its namespace field", () => {
        const result = mdoc(
            [
                {
                    path: ["eu.europa.ec.eudi.pid.1"],
                    type: "object",
                    children: [{ path: ["portrait"], type: "string" }],
                },
            ],
            "eu.europa.ec.eudi.pid.1",
        );
        expect(result.error?.issues).toEqual([
            expect.objectContaining({ path: ["fields", 0] }),
        ]);
    });

    test("leaves other namespaces and SD-JWT VC configurations alone", () => {
        expect(
            mdoc([{ path: ["portrait"], type: "string" }], "org.example.card")
                .success,
        ).toBe(true);
        expect(
            CredentialConfigCreateSchema.safeParse({
                ...credentialConfig,
                fields: [{ path: ["portrait"], type: "string" }],
            }).success,
        ).toBe(true);
    });

    test("accepts the byte format on SD-JWT VC string fields", () => {
        expect(
            CredentialConfigCreateSchema.safeParse({
                ...credentialConfig,
                fields: [{ path: ["picture"], type: "string", format: "byte" }],
            }).error?.issues,
        ).toBeUndefined();
    });
});

describe("CredentialConfigCreateSchema subject binding", () => {
    const subjectBinding = {
        credentialQueryId: "pid",
        fields: [
            {
                presented: ["address", "locality"],
                source: ["town"],
                normalize: ["case", "diacritics", "whitespace", "date"],
            },
        ],
        onMatch: "issue",
        onMismatch: "defer",
        onIncomplete: "reject",
    };
    const parse = (value: unknown) =>
        CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            subjectBinding: value,
        });

    test("accepts a rule, and null to clear it", () => {
        expect(parse(subjectBinding).success).toBe(true);
        expect(parse(null).success).toBe(true);
    });

    test.each([
        ["no pairs", { ...subjectBinding, fields: [] }],
        ["an unknown key", { ...subjectBinding, threshold: 1 }],
        [
            "an unknown key in a pair",
            {
                ...subjectBinding,
                fields: [{ ...subjectBinding.fields[0], weight: 1 }],
            },
        ],
        [
            "more than 32 pairs",
            {
                ...subjectBinding,
                fields: Array.from(
                    { length: 33 },
                    () => subjectBinding.fields[0],
                ),
            },
        ],
        [
            "a path deeper than 16 segments",
            {
                ...subjectBinding,
                fields: [
                    {
                        presented: Array.from({ length: 17 }, () => "a"),
                        source: ["town"],
                    },
                ],
            },
        ],
        [
            "an empty path",
            {
                ...subjectBinding,
                fields: [{ presented: [], source: ["town"] }],
            },
        ],
        [
            "an unknown normalisation",
            {
                ...subjectBinding,
                fields: [
                    { ...subjectBinding.fields[0], normalize: ["soundex"] },
                ],
            },
        ],
        ["an unknown action", { ...subjectBinding, onMismatch: "ignore" }],
    ])("refuses %s", (_name, value) => {
        expect(parse(value).success).toBe(false);
    });
});

describe("CredentialConfigCreateSchema claim sources", () => {
    const claimSources = {
        claims: [
            {
                path: ["address"],
                sources: [
                    { type: "attributeProvider", id: "cases" },
                    { type: "etsi-119478", id: "register" },
                ],
                maxAgeSeconds: 86400,
                onMissing: "defer",
                verify: {
                    source: "register",
                    attributeIdentifier: "urn:example:attribute:address",
                    onUnverified: "defer",
                },
            },
            {
                path: ["birth_place"],
                sources: [{ type: "etsi-119478", id: "register" }],
            },
        ],
        deferInterval: 60,
    };
    const parse = (value: unknown, extra: Record<string, unknown> = {}) =>
        CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            ...extra,
            claimSources: value,
        });

    test("accepts rules, and null to clear them", () => {
        expect(parse(claimSources).success).toBe(true);
        expect(parse(null).success).toBe(true);
    });

    test.each([
        ["no rules", { claims: [] }],
        [
            "two rules for one claim",
            { claims: [claimSources.claims[1], claimSources.claims[1]] },
        ],
        [
            "a source listed twice",
            {
                claims: [
                    {
                        path: ["a"],
                        sources: [
                            { type: "attributeProvider", id: "x" },
                            { type: "attributeProvider", id: "x" },
                        ],
                    },
                ],
            },
        ],
        [
            "an attribute verified twice at one source",
            {
                claims: [
                    claimSources.claims[0],
                    { ...claimSources.claims[0], path: ["other"] },
                ],
            },
        ],
        [
            "an attribute identifier that is not a URI",
            {
                claims: [
                    {
                        ...claimSources.claims[0],
                        verify: {
                            source: "register",
                            attributeIdentifier: "address",
                        },
                    },
                ],
            },
        ],
        [
            "an unknown source type",
            { claims: [{ path: ["a"], sources: [{ type: "mock", id: "x" }] }] },
        ],
        [
            "a forbidden path segment",
            {
                claims: [
                    {
                        path: ["__proto__"],
                        sources: [{ type: "attributeProvider", id: "x" }],
                    },
                ],
            },
        ],
        [
            "an unknown onMissing",
            { claims: [{ ...claimSources.claims[1], onMissing: "skip" }] },
        ],
    ])("rejects %s", (_name, value) => {
        expect(parse(value).success).toBe(false);
    });

    test("cannot be combined with attributeProviderId", () => {
        const result = parse(claimSources, { attributeProviderId: "cases" });
        expect(result.success).toBe(false);
        expect(result.error?.issues[0].path).toEqual(["claimSources"]);
    });
});

describe("CredentialConfigCreateSchema type metadata claims", () => {
    const withClaims = (format: string, sd: string) => ({
        ...credentialConfig,
        config: { ...credentialConfig.config, format },
        fields: [{ path: ["iban"], type: "string", disclosable: true }],
        vct: { claims: [{ path: ["iban"], sd }] },
    });

    test("refuses claim metadata that contradicts the fields, below vct.claims", () => {
        const result = CredentialConfigCreateSchema.safeParse(
            withClaims("dc+sd-jwt", "never"),
        );
        expect(result.error?.issues).toEqual([
            expect.objectContaining({
                path: ["vct", "claims", 0, "sd"],
                message:
                    "sd is never, but the field with this path is disclosable.",
            }),
        ]);
        expect(
            CredentialConfigCreateSchema.safeParse(
                withClaims("dc+sd-jwt", "always"),
            ).success,
        ).toBe(true);
    });

    test("does not check claim metadata of an mDOC configuration", () => {
        expect(
            CredentialConfigCreateSchema.safeParse({
                ...withClaims("mso_mdoc", "never"),
                config: {
                    format: "mso_mdoc",
                    docType: "org.example.test",
                    display: [],
                },
            }).error?.issues.filter((issue) => issue.path[0] === "vct"),
        ).toBeUndefined();
    });
});

describe("CredentialConfigCreateSchema attestationBased disclosure policy", () => {
    const pid = { id: "pid", format: "dc+sd-jwt" };
    const mdl = { id: "mdl", format: "mso_mdoc" };
    const withPolicy = (value: Record<string, unknown>) =>
        CredentialConfigCreateSchema.safeParse({
            ...credentialConfig,
            embeddedDisclosurePolicy: {
                policy: "attestationBased",
                values: [value],
            },
        });

    test("accepts credential_sets options that reference credential ids", () => {
        expect(
            withPolicy({
                credentials: [pid, mdl],
                credential_sets: [{ options: [["pid"], ["mdl"]] }],
            }).success,
        ).toBe(true);
    });

    test("refuses an unknown credential id in credential_sets options", () => {
        const result = withPolicy({
            credentials: [pid, mdl],
            credential_sets: [
                { options: [["pid"]] },
                { options: [["mdl", "pidd"]], required: false },
            ],
        });

        expect(result.success).toBe(false);
        expect(result.error?.issues).toEqual([
            expect.objectContaining({
                path: [
                    "embeddedDisclosurePolicy",
                    "values",
                    0,
                    "credential_sets",
                    1,
                    "options",
                    0,
                    1,
                ],
                message: expect.stringContaining("'pidd'"),
            }),
        ]);
    });

    test("does not check ids while a credentials entry has no string id", () => {
        expect(
            withPolicy({
                credentials: [pid, { format: "mso_mdoc" }],
                credential_sets: [{ options: [["other"]] }],
            }).success,
        ).toBe(true);
        expect(
            withPolicy({
                credentials: ["pid"],
                credential_sets: [{ options: [["other"]] }],
            }).success,
        ).toBe(true);
        expect(
            withPolicy({
                credentials: [pid, { id: 5 }],
                credential_sets: [{ options: [["other"]] }],
            }).success,
        ).toBe(true);
    });

    test("checks credential_sets ids in an update", async () => {
        const pipe = createConfigBodyPipe(CredentialConfigCreateSchema, {
            readOnly: [],
            partial: true,
        });
        const update = (id: string) => ({
            embeddedDisclosurePolicy: {
                policy: "attestationBased",
                values: [
                    {
                        credentials: [pid],
                        credential_sets: [{ options: [[id]] }],
                    },
                ],
            },
        });

        await expect(
            pipe.transform(update("pid"), { type: "body" }),
        ).resolves.toEqual(update("pid"));
        await expect(
            pipe.transform(update("pidd"), { type: "body" }),
        ).rejects.toThrow(BadRequestException);
    });

    test("leaves credential_sets entries of another shape alone", () => {
        expect(
            withPolicy({
                credentials: [pid],
                credential_sets: [
                    "pid",
                    { options: "pid" },
                    { options: ["pidd"] },
                    { options: [[1]] },
                ],
            }).success,
        ).toBe(true);
    });
});
