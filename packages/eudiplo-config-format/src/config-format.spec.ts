import { describe, expect, it, vi } from "vitest";
import {
    acceptsBareConfigFile,
    bareConfigFileIssue,
    bareFileVersion,
    CONFIG_FORMATS,
    CONFIG_RESOURCE_KINDS,
    CONFIG_SINGLETON_IDS,
    type ConfigMigration,
    isConfigDocument,
    isRetiredConfigIssue,
    earlierSpecs,
    migrateDocument,
    normalizeDocument,
    resolveConfigIdentity,
    resourceId,
    RETIRED_TENANT_FOLDER_FILES,
    retiredConfigIssue,
    schemaUrl,
    serializeDocument,
} from "./config-format.js";
import { CONFIG_SCHEMAS } from "./config-schemas.generated.js";
import { validateConfigDocument } from "./config-validator.js";
import { DISPLAY_COLOR_MESSAGE } from "./display-entries.js";

const file = {
    $schema: schemaUrl("Tenant", 1),
    metadata: { generation: 3 },
    spec: { name: "Example" },
};

describe("portable schema identity and migrations", () => {
    it.each(CONFIG_RESOURCE_KINDS)(
        "resolves schema identity for %s",
        (kind) => {
            expect(resolveConfigIdentity({ $schema: schemaUrl(kind) })).toEqual(
                {
                    kind,
                    version: CONFIG_FORMATS[kind].version,
                },
            );
            const document = normalizeDocument({
                $schema: schemaUrl(kind),
                spec: CONFIG_SINGLETON_IDS[kind]
                    ? {}
                    : { [kind === "Client" ? "clientId" : "id"]: "test" },
            });
            expect(resourceId(document)).toBe(
                CONFIG_SINGLETON_IDS[kind] ?? "test",
            );
            expect(() => validateConfigDocument(document)).not.toThrow();
        },
    );

    it("serializes canonical files without legacy identifiers", () => {
        expect(serializeDocument(file)).toEqual(file);
        expect(migrateDocument(file, validateConfigDocument).issues).toEqual(
            [],
        );
    });

    it.each([
        { ...file, apiVersion: "eudiplo.dev/tenant/v1" },
        {
            ...file,
            $schema:
                "https://attacker.example/schemas/v2/TenantConfigFile.schema.json",
        },
        { ...file, $schema: `${schemaUrl("Tenant")}?version=1` },
        { ...file, $schema: schemaUrl("Tenant", 99) },
        { ...file, $schema: schemaUrl("Tenant", CONFIG_FORMATS.Tenant.version + 1) },
        { ...file, metadata: { generation: 0 } },
        { ...file, metadata: { id: "tenant" } },
        { ...file, spec: [] },
        { ...file, unexpected: true },
    ])("rejects non-canonical envelopes", (input) =>
        expect(() => normalizeDocument(input)).toThrow(),
    );

    it("keeps the schema URLs of released versions on eudiplo.dev and has later ones on eudiplo.com", () => {
        const former: Record<string, number> = {
            Tenant: 6,
            Client: 5,
            KmsConfig: 3,
            KeyChain: 5,
            KeyChainDefaults: 2,
            IssuanceConfig: 11,
            CredentialConfig: 13,
            PresentationConfig: 6,
            AttributeProvider: 2,
            WebhookEndpoint: 3,
            TrustList: 3,
            FederationTrustAnchor: 1,
            IssuancePolicy: 2,
            StatusList: 1,
            Secret: 1,
        };
        for (const kind of CONFIG_RESOURCE_KINDS) {
            for (let version = 1; version <= CONFIG_FORMATS[kind].version; version++) {
                const site =
                    version <= (former[kind] ?? 0)
                        ? "https://eudiplo.dev"
                        : "https://eudiplo.com";
                const $schema = `${site}/schemas/v${version}/${CONFIG_FORMATS[kind].file}.schema.json`;
                expect(schemaUrl(kind, version)).toBe($schema);
                expect(resolveConfigIdentity({ $schema })).toEqual({ kind, version });
            }
        }
    });

    it.each([
        ["https://eudiplo.com", 6, "https://eudiplo.dev"],
        ["https://eudiplo.dev", 7, "https://eudiplo.com"],
    ])("refuses a schema URL on %s for Tenant v%i and names the right one", (site, version, right) => {
        const path = `/schemas/v${version}/TenantConfigFile.schema.json`;
        expect(() =>
            resolveConfigIdentity({ $schema: `${site}${path}` }),
        ).toThrow(`Tenant version ${version} is ${right}${path}`);
    });

    it("gives every bundled snapshot the schema URL of its version as $id", () => {
        for (const kind of CONFIG_RESOURCE_KINDS)
            for (let version = 1; version <= CONFIG_FORMATS[kind].version; version++) {
                const url = schemaUrl(kind, version);
                expect(CONFIG_SCHEMAS.find(({ $id }) => $id === url), url).toMatchObject({
                    $id: url,
                    properties: { $schema: { const: url } },
                });
            }
    });

    it("accepts the same content in the first version on eudiplo.com as in the last on eudiplo.dev", () => {
        const content = (url: string) => {
            const { $id, ...schema } = structuredClone(
                CONFIG_SCHEMAS.find((candidate) => candidate.$id === url)!,
            );
            delete schema.properties.$schema.const;
            return schema;
        };
        for (const kind of CONFIG_RESOURCE_KINDS)
            for (let version = 2; version <= CONFIG_FORMATS[kind].version; version++) {
                const [before, after] = [schemaUrl(kind, version - 1), schemaUrl(kind, version)];
                if (new URL(before).host !== new URL(after).host)
                    expect(content(after), kind).toEqual(content(before));
            }
    });

    it("changes only the schema URL when a file moves to eudiplo.com", () => {
        for (const kind of ["KeyChain", "Client", "StatusList", "Secret"] as const) {
            const { version } = CONFIG_FORMATS[kind];
            const document = {
                $schema: schemaUrl(kind, version - 1),
                metadata: { generation: 2, ownership: "file-managed" as const },
                spec: { id: "example", clientId: "example", other: { kept: true } },
            };
            const result = migrateDocument(document, () => []);
            expect(result).toMatchObject({
                document: { ...document, $schema: schemaUrl(kind) },
                migrations: [`${CONFIG_FORMATS[kind].slug}-v${version}-schema-domain`],
                issues: [],
            });
            expect(result.document.spec).toEqual(document.spec);
        }
    });

    it("recognizes only schema-marked documents", () => {
        expect(isConfigDocument({ $schema: null })).toBe(true);
        expect(isConfigDocument({ apiVersion: "eudiplo.dev/tenant/v1" })).toBe(
            false,
        );
        expect(isConfigDocument({ name: "Legacy" })).toBe(false);
    });

    const step: ConfigMigration = {
        id: "rename-name",
        kind: "Tenant",
        from: 1,
        to: 2,
        migrate: (spec, metadata) => ({
            spec: { displayName: spec.name },
            metadata: { generation: metadata.generation },
        }),
    };

    it("validates source and target before advancing the version", () => {
        const validate = vi.fn(() => []);
        const result = migrateDocument(file, validate, [step], 2);
        expect(validate).toHaveBeenCalledTimes(2);
        expect(result.document.$schema).toBe(schemaUrl("Tenant", 2));
        expect(result.document.spec).toEqual({ displayName: "Example" });
        expect(result.migrations).toEqual(["rename-name"]);
    });

    it("upgrades a v1 issuance configuration to v8 unchanged", () => {
        const v1 = {
            $schema: schemaUrl("IssuanceConfig", 1),
            metadata: { generation: 2 },
            spec: {
                authorizationServers: [{ id: "issuer", type: "built-in" }],
                txCodeMaxAttempts: 3,
            },
        };
        const result = migrateDocument(v1, validateConfigDocument);
        expect(result.issues).toEqual([]);
        expect(result.migrations).toEqual([
            "issuance-config-v2-offer-lifetime",
            "issuance-config-v3-trust-list-verifier-pem",
            "issuance-config-v4-wallet-attestation-status-check-mode",
            "issuance-config-v5-federation-entity",
            "issuance-config-v6-access-token-signing-key",
            "issuance-config-v7-registration-certificate-import-only",
            "issuance-config-v8-signed-metadata",
            "issuance-config-v9-authentic-sources",
            "issuance-config-v10-refresh-token-claims",
            "issuance-config-v11-wallet-initiated",
            "issuance-config-v12-schema-domain",
        ]);
        expect(result.document.$schema).toBe(schemaUrl("IssuanceConfig"));
        expect(result.document.spec).toEqual(v1.spec);
        expect(result.document.metadata).toEqual({ generation: 2 });
        // Repeating the upgrade on the result is a no-op.
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });

    it("accepts the v2-only offer lifetime only from v2 on", () => {
        const spec = {
            authorizationServers: [{ id: "issuer", type: "built-in" }],
            offerLifetimeSeconds: 600,
        };
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("IssuanceConfig", 2),
                    spec,
                }),
            ),
        ).toEqual([]);
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("IssuanceConfig", 1),
                    spec,
                }),
            ).map((issue) => issue.message),
        ).toContain("Unknown property: offerLifetimeSeconds");
    });

    it("accepts a PEM trust-list verifier only from v3 on", () => {
        const spec = {
            authorizationServers: [{ id: "issuer", type: "built-in" }],
            walletProviderTrustLists: [
                {
                    url: "https://trust.example/wallet-providers",
                    verifierKeyPem:
                        "-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE\n-----END PUBLIC KEY-----",
                },
            ],
        };
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("IssuanceConfig", 3),
                    spec,
                }),
            ),
        ).toEqual([]);
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("IssuanceConfig", 2),
                    spec,
                }),
            ).map((issue) => issue.message),
        ).toContain("Unknown property: verifierKeyPem");
    });

    it("upgrades a v1 key chain to v5 unchanged", () => {
        const v1 = {
            $schema: schemaUrl("KeyChain", 1),
            metadata: { generation: 2 },
            spec: {
                id: "issuer",
                usageType: "attestation",
                keySource: { type: "regenerate" },
            },
        };
        const result = migrateDocument(v1, validateConfigDocument);
        expect(result.issues).toEqual([]);
        expect(result.migrations).toEqual([
            "key-chain-v2-type",
            "key-chain-v3-federation-usage",
            "key-chain-v4-authorization-server-usage",
            "key-chain-v5-credential-headers",
            "key-chain-v6-schema-domain",
        ]);
        expect(result.document.$schema).toBe(schemaUrl("KeyChain"));
        expect(result.document.spec).toEqual(v1.spec);
        expect(result.document.metadata).toEqual({ generation: 2 });
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });

    it("accepts the federation usage type only from v3 on", () => {
        const spec = {
            id: "federation",
            usageType: "federation",
            keySource: { type: "regenerate" },
        };
        const issues = (version: number) =>
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("KeyChain", version),
                    metadata: { generation: 1 },
                    spec,
                }),
            );
        expect(issues(2).length).toBeGreaterThan(0);
        expect(issues(3)).toEqual([]);
        expect(bareFileVersion("KeyChain", spec)).toBe(3);
    });

    it("accepts the authorizationServer usage type only from v4 on", () => {
        const spec = {
            id: "authorization-server",
            usageType: "authorizationServer",
            keySource: { type: "regenerate" },
        };
        const issues = (version: number) =>
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("KeyChain", version),
                    metadata: { generation: 1 },
                    spec,
                }),
            );
        expect(issues(3).length).toBeGreaterThan(0);
        expect(issues(4)).toEqual([]);
        expect(bareFileVersion("KeyChain", spec)).toBe(4);
    });

    it("accepts credentialHeaders only from KeyChain v5 on", () => {
        const spec = {
            id: "issuer",
            usageType: "attestation",
            keySource: { type: "regenerate" },
            credentialHeaders: {
                x5u: true,
                thumbprint: true,
                protectedX5chain: true,
            },
        };
        const issues = (version: number, document = spec) =>
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("KeyChain", version),
                    metadata: { generation: 1 },
                    spec: document,
                }),
            );
        expect(issues(4).length).toBeGreaterThan(0);
        expect(issues(5)).toEqual([]);
        expect(bareFileVersion("KeyChain", spec)).toBe(5);
        // protectedX5chain needs neither x5u nor thumbprint.
        expect(
            issues(5, {
                ...spec,
                credentialHeaders: { protectedX5chain: true },
            } as typeof spec),
        ).toEqual([]);
    });

    it("accepts the federation entity fields only from IssuanceConfig v5 on", () => {
        const spec = {
            authorizationServers: [{ id: "issuer", type: "built-in" }],
            federation: {
                entityId: "https://issuer.example.org",
                trustAnchors: [
                    {
                        entityId: "https://ta.example.org",
                        entityConfigurationUri:
                            "https://ta.example.org/.well-known/openid-federation",
                    },
                ],
                entityTypes: ["openid_credential_verifier"],
            },
        };
        const issues = (version: number) =>
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("IssuanceConfig", version),
                    metadata: { generation: 1 },
                    spec,
                }),
            );
        expect(issues(4).map((issue) => issue.message)).toContain(
            "Unknown property: entityTypes",
        );
        expect(issues(5)).toEqual([]);
    });

    it("accepts a key chain type only from v2 on", () => {
        const document = (version: number, type: string) =>
            normalizeDocument({
                $schema: schemaUrl("KeyChain", version),
                metadata: { generation: 1 },
                spec: {
                    id: "issuer",
                    usageType: "attestation",
                    type,
                    keySource: { type: "regenerate" },
                },
            });
        expect(validateConfigDocument(document(2, "internalChain"))).toEqual(
            [],
        );
        expect(
            validateConfigDocument(document(1, "internalChain")).map(
                (issue) => issue.message,
            ),
        ).toContain("Unknown property: type");
        expect(validateConfigDocument(document(2, "external"))).not.toEqual(
            [],
        );
    });

    it("keeps every version and the bare form in the editor schema of a key chain", async () => {
        const { readFile } = await import("node:fs/promises");
        const { Ajv2020 } = await import("ajv/dist/2020.js");
        // The unversioned file that editors associate with key-chains/*.json.
        const validate = new Ajv2020({
            strict: false,
            validateFormats: false,
        }).compile(
            JSON.parse(
                await readFile(
                    new URL(
                        "../../../schemas/KeyChainConfigFile.schema.json",
                        import.meta.url,
                    ),
                    "utf8",
                ),
            ),
        );
        const jwk = { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" };
        const spec = {
            id: "issuer",
            usageType: "attestation",
            keySource: { type: "private-jwk", jwk },
        };
        const envelope = (version: number, type?: string) => ({
            $schema: schemaUrl("KeyChain", version),
            metadata: { generation: 1 },
            spec: { ...spec, ...(type ? { type } : {}) },
        });
        expect(validate(envelope(1))).toBe(true);
        expect(validate(envelope(2, "internalChain"))).toBe(true);
        expect(validate(envelope(1, "internalChain"))).toBe(false);
        expect(
            validate({
                id: "issuer",
                usageType: "attestation",
                type: "internalChain",
                key: jwk,
            }),
        ).toBe(true);
    });

    it.each([
        ["KeyChain", { type: "standalone" }, 2],
        ["KeyChain", {}, 1],
        ["Client", { type: "standalone" }, 1],
        [
            "KmsConfig",
            { providers: [{ id: "db", type: "db", algorithms: ["ES384"] }] },
            2,
        ],
        [
            "KmsConfig",
            {
                providers: [
                    { id: "db", type: "db" },
                    { id: "hsm", type: "pkcs11", defaultAlgorithm: "ES384" },
                ],
            },
            2,
        ],
        ["KmsConfig", { providers: [{ id: "db", type: "db" }] }, 1],
        [
            "KmsConfig",
            {
                providers: [
                    { id: "db", type: "db" },
                    {
                        id: "hsm",
                        type: "pkcs11",
                        algorithms: ["ES256"],
                        tenants: ["tenant-a"],
                    },
                ],
            },
            3,
        ],
        ["Tenant", { name: "Demo", defaultKeyChains: { access: "access" } }, 3],
        ["Tenant", { name: "Demo", defaultAccessKeyChainId: "access" }, 2],
        ["Tenant", { name: "Demo" }, 1],
        [
            "PresentationConfig",
            { id: "age", allowedOrigins: ["https://shop.example"] },
            4,
        ],
        [
            "PresentationConfig",
            { id: "age", registration_cert: { privacy_policy: "https://a.example" } },
            5,
        ],
        [
            "PresentationConfig",
            { id: "age", registration_cert: { purpose: [] } },
            5,
        ],
        [
            "PresentationConfig",
            { id: "age", registration_cert: { body: { purpose: [] } } },
            1,
        ],
        [
            "PresentationConfig",
            {
                id: "qeaa",
                dcql_query: {
                    credentials: [
                        {
                            id: "qeaa",
                            trusted_authorities: [
                                {
                                    type: "etsi_tl",
                                    values: [
                                        {
                                            format: "trusted-list",
                                            url: "https://tl.example/lotl.xml",
                                            signingCertificates: ["MIIB"],
                                        },
                                    ],
                                },
                            ],
                        },
                    ],
                },
            },
            4,
        ],
        ["PresentationConfig", { id: "age" }, 1],
        [
            "PresentationConfig",
            {
                id: "pid",
                dcql_query: {
                    credentials: [
                        {
                            id: "pid",
                            trusted_authorities: [
                                {
                                    type: "etsi_tl",
                                    values: [{ trustListId: "issuers" }],
                                },
                            ],
                        },
                    ],
                },
            },
            1,
        ],
        [
            "TrustList",
            {
                entities: [
                    { type: "external", info: { name: "A" } },
                    { type: "external", info: { name: "B", website: "https://b.example/" } },
                ],
            },
            2,
        ],
        [
            "TrustList",
            { entities: [{ type: "external", info: { name: "A", phone: "+49-30-1" } }] },
            2,
        ],
        [
            "TrustList",
            { entities: [{ type: "external", info: { name: "A", contactUri: "a@example.com" } }] },
            1,
        ],
        ["TrustList", { entities: "none" }, 1],
        ["Client", { roles: ["clients:manage"], secret: "s3cret" }, 1],
        ["Client", { roles: ["clients:manage"], secret: { secretRef: "api" } }, 4],
        ["TrustList", { profile: "eaa-providers", entities: [] }, 3],
        [
            "TrustList",
            { scheme: { name: "DE:EN_Providers" }, entities: [{ type: "external", info: { name: "A" } }] },
            3,
        ],
    ] as const)("reads a bare %s file %o as v%i", (kind, spec, version) => {
        expect(bareFileVersion(kind, spec)).toBe(version);
    });

    it("wraps a bare 10.x trust list export as v2, whose upgrade asks for the scheme", () => {
        const spec = {
            id: "providers",
            entities: [
                {
                    type: "external",
                    issuerCertPem: "-----BEGIN CERTIFICATE-----",
                    revocationCertPem: "-----BEGIN CERTIFICATE-----",
                    info: {
                        name: "Provider",
                        contactUri: "info@example.com",
                        website: "https://example.com/",
                    },
                },
            ],
        };
        const version = bareFileVersion("TrustList", spec);
        const result = migrateDocument(
            { $schema: schemaUrl("TrustList", version), spec },
            () => [],
        );

        expect(version).toBe(2);
        // The v2 -> v3 step stops with its required input and keeps the file.
        expect(
            result.issues.map(({ severity, code, path }) => ({ severity, code, path })),
        ).toEqual([
            {
                severity: "required-input",
                code: "TRUST_LIST_SCHEME_MISSING",
                path: "/spec/scheme",
            },
        ]);
        expect(result.migrations).toEqual([]);
        expect(result.document.spec).toEqual(spec);
    });

    it("accepts only a bare kms.json, which the backend writes itself", () => {
        expect(
            CONFIG_RESOURCE_KINDS.filter((kind) => acceptsBareConfigFile(kind)),
        ).toEqual(["KmsConfig"]);
    });

    it("refuses other bare files with BARE_CONFIG_FILE and names the upgrade", () => {
        expect(bareConfigFileIssue("PresentationConfig")).toEqual({
            severity: "error",
            code: "BARE_CONFIG_FILE",
            path: "",
            message:
                "The file holds only the PresentationConfig content, without the document envelope ($schema, metadata, spec), which EUDIPLO 11.0 no longer reads. Run `eudiplo config upgrade <config-folder>` to turn such files into documents.",
        });
    });

    it("accepts approval only from CredentialConfig v8 on", () => {
        const spec = {
            id: "pid",
            config: { format: "dc+sd-jwt", display: [] },
            fields: [],
            approval: { fourEyes: true },
        };
        const v8 = { $schema: schemaUrl("CredentialConfig", 8), spec };
        expect(
            validateConfigDocument({ ...v8, metadata: { generation: 1 } }),
        ).toEqual([]);
        const v7 = { $schema: schemaUrl("CredentialConfig", 7), spec };
        expect(
            validateConfigDocument({ ...v7, metadata: { generation: 1 } }).length,
        ).toBeGreaterThan(0);
        // A bare file with approval reads as v8.
        expect(bareFileVersion("CredentialConfig", spec)).toBe(8);
    });

    it("upgrades a v1 credential configuration to v9 unchanged", () => {
        const v1 = {
            $schema: schemaUrl("CredentialConfig", 1),
            metadata: { generation: 2 },
            spec: {
                id: "pid",
                config: { format: "dc+sd-jwt", display: [] },
                fields: [],
            },
        };
        const result = migrateDocument(v1, validateConfigDocument);
        expect(result.issues).toEqual([]);
        expect(result.migrations).toEqual([
            "credential-config-v2-x509-trusted-authority",
            "credential-config-v3-claim-constraint-keywords",
            "credential-config-v4-display-colors-locales",
            "credential-config-v5-claim-date-format",
            "credential-config-v6-issuance-policy",
            "credential-config-v7-subject-binding",
            "credential-config-v8-approval",
            "credential-config-v9-mdoc-image-bytes",
            "credential-config-v10-disabled",
            "credential-config-v11-claim-sources",
            "credential-config-v12-type-metadata",
            "credential-config-v13-wallet-attestation-revocation",
            "credential-config-v14-schema-domain",
            "credential-config-v15-authorization-servers",
        ]);
        expect(result.document.$schema).toBe(schemaUrl("CredentialConfig"));
        expect(result.document.spec).toEqual(v1.spec);
        expect(result.document.metadata).toEqual({ generation: 2 });
        // Repeating the upgrade on the result is a no-op.
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });

    describe("CredentialConfig v9 mDOC image bytes", () => {
        const mdl = (fields: unknown[], docType = "org.iso.18013.5.1.mDL") => ({
            $schema: schemaUrl("CredentialConfig", 8),
            spec: {
                id: "mdl",
                config: { format: "mso_mdoc", docType, display: [] },
                fields,
            },
        });

        it("sets format byte on string image fields with a warning, and again as a no-op", () => {
            const v8 = mdl([
                { path: ["given_name"], type: "string" },
                { path: ["portrait"], type: "string" },
                {
                    path: ["org.iso.18013.5.1", "signature_usual_mark"],
                    type: "string",
                },
            ]);
            const result = migrateDocument(v8, validateConfigDocument);
            expect(result.migrations).toEqual([
                "credential-config-v9-mdoc-image-bytes",
                "credential-config-v10-disabled",
                "credential-config-v11-claim-sources",
                "credential-config-v12-type-metadata",
                "credential-config-v13-wallet-attestation-revocation",
                "credential-config-v14-schema-domain",
                "credential-config-v15-authorization-servers",
            ]);
            expect(result.issues).toEqual([
                expect.objectContaining({
                    severity: "warning",
                    code: "MDOC_IMAGE_FORMAT_BYTE",
                    path: "/spec/fields/1/format",
                }),
                expect.objectContaining({
                    severity: "warning",
                    path: "/spec/fields/2/format",
                }),
            ]);
            const fields = (result.document.spec as { fields: object[] })
                .fields;
            expect(fields[0]).not.toHaveProperty("format");
            expect(fields[1]).toMatchObject({ format: "byte" });
            expect(fields[2]).toMatchObject({ format: "byte" });
            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig"),
            );
            // The input is not changed, and the result needs no upgrade.
            expect(v8.spec.fields[1]).not.toHaveProperty("format");
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });

        it("asks for a decision on an image field of another type or format", () => {
            const result = migrateDocument(
                mdl([{ path: ["portrait"], type: "string", format: "date" }]),
                validateConfigDocument,
            );
            expect(result.issues).toEqual([
                expect.objectContaining({
                    severity: "required-input",
                    code: "MDOC_IMAGE_FORMAT_BYTE",
                    path: "/spec/fields/0",
                }),
            ]);
        });

        it("leaves other namespaces and SD-JWT VC configurations unchanged", () => {
            const other = mdl(
                [{ path: ["portrait"], type: "string" }],
                "org.example.card",
            );
            expect(
                migrateDocument(other, validateConfigDocument).document.spec,
            ).toEqual(other.spec);
            const sdJwt = {
                $schema: schemaUrl("CredentialConfig", 8),
                spec: {
                    id: "pid",
                    config: { format: "dc+sd-jwt", display: [] },
                    fields: [{ path: ["portrait"], type: "string" }],
                },
            };
            const result = migrateDocument(sdJwt, validateConfigDocument);
            expect(result.issues).toEqual([]);
            expect(result.document.spec).toEqual(sdJwt.spec);
        });

        it("accepts format byte only from v9 on, and reads a bare file with it as v9", () => {
            const spec = {
                id: "pid",
                config: { format: "dc+sd-jwt", display: [] },
                fields: [{ path: ["picture"], type: "string", format: "byte" }],
            };
            const issues = (version: number) =>
                validateConfigDocument(
                    normalizeDocument({
                        $schema: schemaUrl("CredentialConfig", version),
                        spec,
                    }),
                );
            expect(issues(9)).toEqual([]);
            expect(issues(8).length).toBeGreaterThan(0);
            expect(bareFileVersion("CredentialConfig", spec)).toBe(9);
        });
    });

    describe("CredentialConfig v10 disabled", () => {
        const v9 = {
            $schema: schemaUrl("CredentialConfig", 9),
            spec: {
                id: "pid",
                config: { format: "dc+sd-jwt", display: [] },
                fields: [],
                approval: { fourEyes: true },
            },
        };

        it("upgrades a v9 file unchanged, and again as a no-op", () => {
            const result = migrateDocument(v9, validateConfigDocument);
            expect(result.issues).toEqual([]);
            expect(result.migrations).toEqual([
                "credential-config-v10-disabled",
                "credential-config-v11-claim-sources",
                "credential-config-v12-type-metadata",
                "credential-config-v13-wallet-attestation-revocation",
                "credential-config-v14-schema-domain",
                "credential-config-v15-authorization-servers",
            ]);
            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig"),
            );
            expect(result.document.spec).toEqual(v9.spec);
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });

        it("accepts disabled in v10 and refuses it in v9", () => {
            const spec = { ...v9.spec, disabled: true };
            expect(
                validateConfigDocument({
                    $schema: schemaUrl("CredentialConfig", 10),
                    spec,
                }).length,
            ).toBe(0);
            expect(
                validateConfigDocument({ ...v9, spec }).length,
            ).toBeGreaterThan(0);
        });

        it("reads a bare file with disabled as v10", () => {
            expect(
                bareFileVersion("CredentialConfig", {
                    ...v9.spec,
                    disabled: false,
                }),
            ).toBe(10);
        });
    });

    describe("IssuanceConfig v11 wallet-initiated requests", () => {
        const spec = {
            authorizationServers: [
                {
                    id: "vp-as",
                    type: "oid4vp",
                    presentationConfigId: "pid",
                    walletInitiatedRedirectUris: ["https://wallet.example/cb"],
                },
            ],
        };
        const issues = (version: number) =>
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("IssuanceConfig", version),
                    spec,
                }),
            ).map((issue) => issue.message);

        it("accepts walletInitiatedRedirectUris only from v11 on, and detects it in a bare file", () => {
            expect(issues(11)).toEqual([]);
            expect(issues(10).length).toBeGreaterThan(0);
            expect(bareFileVersion("IssuanceConfig", spec)).toBe(11);

            // The built-in server accepts them anyway and has no such field.
            const entry = (server: object) =>
                validateConfigDocument(
                    normalizeDocument({
                        $schema: schemaUrl("IssuanceConfig", 11),
                        spec: { authorizationServers: [server] },
                    }),
                );
            const walletInitiatedRedirectUris = ["https://wallet.example/cb"];
            expect(
                entry({
                    id: "idp",
                    type: "chained",
                    upstream: { issuer: "https://idp.example", clientId: "c" },
                    walletInitiatedRedirectUris,
                }),
            ).toEqual([]);
            expect(
                entry({
                    id: "issuer",
                    type: "built-in",
                    walletInitiatedRedirectUris,
                }).length,
            ).toBeGreaterThan(0);
        });

        it("upgrades a v10 file unchanged, and again as a no-op", () => {
            const v10 = {
                $schema: schemaUrl("IssuanceConfig", 10),
                metadata: { generation: 1 },
                spec: {
                    authorizationServers: [
                        {
                            id: "vp-as",
                            type: "oid4vp",
                            presentationConfigId: "pid",
                        },
                    ],
                },
            };
            const result = migrateDocument(v10, validateConfigDocument);
            expect(result.migrations).toEqual([
                "issuance-config-v11-wallet-initiated",
                "issuance-config-v12-schema-domain",
            ]);
            expect(result.issues).toEqual([]);
            expect(result.document.$schema).toBe(
                schemaUrl("IssuanceConfig"),
            );
            expect(result.document.spec).toEqual(v10.spec);
            expect(result.document.metadata).toEqual(v10.metadata);
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });
    });

    describe("IssuanceConfig v10 refresh token claims", () => {
        const spec = {
            authorizationServers: [
                {
                    id: "issuer",
                    type: "built-in",
                    token: { refreshTokenClaims: "token" },
                },
            ],
        };

        it("accepts refreshTokenClaims only from v10 on, and detects it in a bare file", () => {
            expect(
                validateConfigDocument(
                    normalizeDocument({
                        $schema: schemaUrl("IssuanceConfig", 10),
                        spec,
                    }),
                ),
            ).toEqual([]);
            expect(
                validateConfigDocument(
                    normalizeDocument({
                        $schema: schemaUrl("IssuanceConfig", 9),
                        spec,
                    }),
                ).map((issue) => issue.message),
            ).toContain("Unknown property: refreshTokenClaims");
            expect(bareFileVersion("IssuanceConfig", spec)).toBe(10);
        });

        it("upgrades a v9 file unchanged, and again as a no-op", () => {
            const v9 = {
                $schema: schemaUrl("IssuanceConfig", 9),
                metadata: { generation: 1 },
                spec: {
                    authorizationServers: [
                        {
                            id: "issuer",
                            type: "built-in",
                            token: { refreshTokenEnabled: true },
                        },
                    ],
                },
            };
            const result = migrateDocument(v9, validateConfigDocument);
            expect(result.migrations).toEqual([
                "issuance-config-v10-refresh-token-claims",
                "issuance-config-v11-wallet-initiated",
                "issuance-config-v12-schema-domain",
            ]);
            expect(result.issues).toEqual([]);
            expect(result.document.$schema).toBe(
                schemaUrl("IssuanceConfig"),
            );
            expect(result.document.spec).toEqual(v9.spec);
            expect(result.document.metadata).toEqual(v9.metadata);
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });
    });

    describe("IssuanceConfig v9 authentic sources", () => {
    const authorizationServers = [{ id: "issuer", type: "built-in" }];
    const authenticSources = [
        {
            type: "etsi-119478",
            id: "registry",
            issuer: "https://as.example",
            authorizationEndpoint: "https://as.example/authorize",
            tokenEndpoint: "https://as.example/token",
            retrieveEndpoint: "https://asip.example/retrieve",
            clientId: "eudiplo",
            keyChainId: "client-key",
            holderBinding: {
                from: "access_token",
                fields: [{ presented: ["family_name"], source: ["family_name"] }],
            },
        },
    ];

    it("accepts authenticSources only from v9 on, and detects them in a bare file", () => {
        const spec = { authorizationServers, authenticSources };
        expect(
            validateConfigDocument(
                normalizeDocument({ $schema: schemaUrl("IssuanceConfig", 9), spec }),
            ),
        ).toEqual([]);
        expect(
            validateConfigDocument(
                normalizeDocument({ $schema: schemaUrl("IssuanceConfig", 8), spec }),
            ).map((issue) => issue.message),
        ).toContain("Unknown property: authenticSources");
        expect(bareFileVersion("IssuanceConfig", spec)).toBe(9);
    });

    it("refuses a holder binding that is none", () => {
        const spec = {
            authorizationServers,
            authenticSources: [{ ...authenticSources[0], holderBinding: "none" }],
        };
        expect(
            validateConfigDocument(
                normalizeDocument({ $schema: schemaUrl("IssuanceConfig", 9), spec }),
            ),
        ).not.toEqual([]);
    });
});

describe("CredentialConfig v11 claim sources", () => {
        const v10 = {
            $schema: schemaUrl("CredentialConfig", 10),
            spec: {
                id: "residence",
                config: { format: "dc+sd-jwt", display: [] },
                fields: [],
                attributeProviderId: "cases",
            },
        };
        const claimSources = {
            claims: [
                {
                    path: ["address"],
                    sources: [{ type: "attributeProvider", id: "cases" }],
                    maxAgeSeconds: 3600,
                    onMissing: "defer",
                },
            ],
        };

        it("upgrades a v10 file unchanged, and again as a no-op", () => {
            const result = migrateDocument(v10, validateConfigDocument);
            expect(result.issues).toEqual([]);
            expect(result.migrations).toEqual([
                "credential-config-v11-claim-sources",
                "credential-config-v12-type-metadata",
                "credential-config-v13-wallet-attestation-revocation",
                "credential-config-v14-schema-domain",
                "credential-config-v15-authorization-servers",
            ]);
            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig"),
            );
            expect(result.document.spec).toEqual(v10.spec);
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });

        it("accepts claimSources in v11 and refuses them in v10", () => {
            const spec = {
                ...v10.spec,
                attributeProviderId: undefined,
                claimSources,
            };
            expect(
                validateConfigDocument({
                    $schema: schemaUrl("CredentialConfig", 11),
                    spec,
                }),
            ).toEqual([]);
            expect(
                validateConfigDocument({ ...v10, spec }).length,
            ).toBeGreaterThan(0);
        });

        it("reads a bare file with claimSources as v11", () => {
            expect(
                bareFileVersion("CredentialConfig", {
                    ...v10.spec,
                    claimSources,
                }),
            ).toBe(11);
        });

        it("reads a bare file with only an authentic source step as v11", () => {
            expect(
                bareFileVersion("CredentialConfig", {
                    ...v10.spec,
                    iaeActions: [
                        {
                            type: "authentic_source_authorization",
                            authenticSourceId: "registry",
                        },
                    ],
                }),
            ).toBe(11);
            expect(
                bareFileVersion("CredentialConfig", {
                    ...v10.spec,
                    iaeActions: [{ type: "redirect_to_web", url: "https://x" }],
                }),
            ).toBeLessThan(11);
        });
    });

    describe("CredentialConfig v12 type metadata", () => {
        const v11 = {
            $schema: schemaUrl("CredentialConfig", 11),
            spec: {
                id: "payment",
                config: { format: "dc+sd-jwt", display: [] },
                fields: [],
                vct: { name: "Payment credential" },
            },
        };
        const vct = {
            name: "Payment credential",
            category: "urn:eu:europa:ec:eudi:sua:sca",
            transaction_data_types: {
                "urn:eudi:sca:payment:1": {
                    schema: "urn:eudi:sca:payment:1",
                    ui_labels_uri: "https://bank.example/labels.json",
                },
            },
            display: [{ locale: "en", name: "Payment card" }],
            claims: [{ path: ["iban"], sd: "always" }],
        };

        it("upgrades a v11 file unchanged, and again as a no-op", () => {
            const result = migrateDocument(v11, validateConfigDocument);
            expect(result.issues).toEqual([]);
            expect(result.migrations).toEqual([
                "credential-config-v12-type-metadata",
                "credential-config-v13-wallet-attestation-revocation",
                "credential-config-v14-schema-domain",
                "credential-config-v15-authorization-servers",
            ]);
            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig"),
            );
            expect(result.document.spec).toEqual(v11.spec);
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });

        it("accepts the new type metadata members in v12 and refuses them in v11", () => {
            const spec = { ...v11.spec, vct };
            expect(
                validateConfigDocument({
                    $schema: schemaUrl("CredentialConfig", 12),
                    spec,
                }),
            ).toEqual([]);
            expect(
                validateConfigDocument({ ...v11, spec }).length,
            ).toBeGreaterThan(0);
        });

        it("reads a bare file with new type metadata members as v12", () => {
            for (const key of Object.keys(vct).filter((k) => k !== "name"))
                expect(
                    bareFileVersion("CredentialConfig", {
                        ...v11.spec,
                        vct: { [key]: vct[key as keyof typeof vct] },
                    }),
                ).toBe(12);
            expect(bareFileVersion("CredentialConfig", v11.spec)).toBeLessThan(
                12,
            );
            expect(
                bareFileVersion("CredentialConfig", {
                    ...v11.spec,
                    vct: "urn:example:payment",
                }),
            ).toBeLessThan(12);
        });
    });

    describe("CredentialConfig v13 wallet attestation revocation", () => {
        const v12 = {
            $schema: schemaUrl("CredentialConfig", 12),
            spec: {
                id: "pid",
                config: {
                    format: "dc+sd-jwt",
                    display: [],
                    keyAttestationsRequired: {},
                },
                fields: [],
                statusManagement: true,
                revokeWithWalletUnit: true,
            },
        };

        it("upgrades a v12 file unchanged, and again as a no-op", () => {
            const result = migrateDocument(v12, validateConfigDocument);
            expect(result.issues).toEqual([]);
            expect(result.migrations).toEqual([
                "credential-config-v13-wallet-attestation-revocation",
                "credential-config-v14-schema-domain",
                "credential-config-v15-authorization-servers",
            ]);
            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig"),
            );
            expect(result.document.spec).toEqual(v12.spec);
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });

        it("accepts timeGranularity from v13 on, and reads a bare file with it as v13", () => {
            const spec = { ...v12.spec, lifeTime: 300, timeGranularity: 1 };
            const v13 = { $schema: schemaUrl("CredentialConfig", 13), spec };
            const messages = (file: typeof v13) =>
                migrateDocument(file, validateConfigDocument).issues.map(
                    ({ message }) => message,
                );
            expect(messages(v13)).toEqual([]);
            expect(messages({ ...v12, spec })).toEqual([
                "Unknown property: timeGranularity",
            ]);
            expect(bareFileVersion("CredentialConfig", spec)).toBe(13);
        });

        it("reads a bare file that revokes without a key attestation as v13", () => {
            const { keyAttestationsRequired: _, ...config } = v12.spec.config;
            expect(
                bareFileVersion("CredentialConfig", { ...v12.spec, config }),
            ).toBe(13);
            expect(bareFileVersion("CredentialConfig", v12.spec)).toBeLessThan(
                13,
            );
            expect(
                bareFileVersion("CredentialConfig", {
                    ...v12.spec,
                    config,
                    revokeWithWalletUnit: false,
                }),
            ).toBeLessThan(13);
        });
    });

    describe("CredentialConfig v15 authorization servers", () => {
        const v14 = {
            $schema: schemaUrl("CredentialConfig", 14),
            spec: {
                id: "pid",
                config: { format: "dc+sd-jwt", display: [] },
                fields: [],
            },
        };
        const messages = (file: { $schema: string; spec: object }) =>
            migrateDocument(file, validateConfigDocument).issues.map(
                ({ message }) => message,
            );

        it("upgrades a v14 file unchanged, and again as a no-op", () => {
            const result = migrateDocument(v14, validateConfigDocument);
            expect(result.issues).toEqual([]);
            expect(result.migrations).toEqual([
                "credential-config-v15-authorization-servers",
            ]);
            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig"),
            );
            expect(result.document.spec).toEqual(v14.spec);
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });

        it("accepts authorizationServers from v15 on, and reads a bare file with it as v15", () => {
            const spec = { ...v14.spec, authorizationServers: ["keycloak"] };
            expect(
                messages({ $schema: schemaUrl("CredentialConfig", 15), spec }),
            ).toEqual([]);
            expect(messages({ ...v14, spec })).toEqual([
                "Unknown property: authorizationServers",
            ]);
            expect(bareFileVersion("CredentialConfig", spec)).toBe(15);
            expect(bareFileVersion("CredentialConfig", v14.spec)).toBeLessThan(
                15,
            );
        });

        it("refuses a list that names no authorization server", () => {
            expect(
                messages({
                    $schema: schemaUrl("CredentialConfig", 15),
                    spec: { ...v14.spec, authorizationServers: [] },
                }),
            ).not.toEqual([]);
        });
    });

    describe("CredentialConfig v6 issuance policy", () => {
        const v5 = {
            $schema: schemaUrl("CredentialConfig", 5),
            spec: {
                id: "pid",
                config: { format: "dc+sd-jwt", display: [] },
                fields: [],
            },
        };

        it("upgrades a v5 file unchanged, and again as a no-op", () => {
            const result = migrateDocument(v5, validateConfigDocument);
            expect(result.issues).toEqual([]);
            expect(result.migrations).toEqual([
                "credential-config-v6-issuance-policy",
                "credential-config-v7-subject-binding",
                "credential-config-v8-approval",
                "credential-config-v9-mdoc-image-bytes",
                "credential-config-v10-disabled",
                "credential-config-v11-claim-sources",
                "credential-config-v12-type-metadata",
                "credential-config-v13-wallet-attestation-revocation",
                "credential-config-v14-schema-domain",
                "credential-config-v15-authorization-servers",
            ]);
            expect(result.document.spec).toEqual(v5.spec);
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });

        it("reads a bare file with policyId as v6", () => {
            expect(
                bareFileVersion("CredentialConfig", {
                    ...v5.spec,
                    policyId: "qeaa",
                }),
            ).toBe(6);
            expect(bareFileVersion("CredentialConfig", v5.spec)).toBe(1);
        });

        it("accepts policyId only from v6 on", () => {
            const spec = { ...v5.spec, policyId: "qeaa" };
            const issues = (version: number) =>
                validateConfigDocument(
                    normalizeDocument({
                        $schema: schemaUrl("CredentialConfig", version),
                        spec,
                    }),
                ).map(({ code }) => code);
            expect(issues(5)).toEqual(["CONFIG_SCHEMA_VALIDATION_FAILED"]);
            expect(issues(6)).toEqual([]);
        });
    });

    it("upgrades an IssuancePolicy v1 document to v2 unchanged", () => {
        const v1 = {
            $schema: schemaUrl("IssuancePolicy", 1),
            metadata: { generation: 1 },
            spec: {
                id: "approved",
                oid: "1.3.6.1.4.1.99999.2",
                rules: { issuanceMode: "deferred-with-approval" },
            },
        };
        const result = migrateDocument(v1, validateConfigDocument);
        expect(result.issues).toEqual([]);
        expect(result.migrations).toEqual(["issuance-policy-v2-approval-mode", "issuance-policy-v3-schema-domain"]);
        expect(result.document.$schema).toBe(schemaUrl("IssuancePolicy"));
        expect(result.document.spec).toEqual(v1.spec);
    });

    it("validates an IssuancePolicy v1 document", () => {
        const issues = (spec: Record<string, unknown>) =>
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("IssuancePolicy", 1),
                    spec,
                }),
            ).map(({ path }) => path);
        expect(
            issues({
                id: "qeaa",
                oid: "1.3.6.1.4.1.99999.1",
                rules: {
                    maxCredentialLifetimeSeconds: 31536000,
                    statusManagementRequired: true,
                    issuanceMode: "immediate",
                },
            }),
        ).toEqual([]);
        expect(issues({ id: "qeaa", oid: "not-an-oid", rules: {} })).toEqual([
            "/spec/oid",
        ]);
        expect(
            issues({ id: "qeaa", oid: "1.2", rules: { unknown: true } }),
        ).toHaveLength(1);
    });

    describe("CredentialConfig v3 claim constraints", () => {
        const fields = [
            {
                path: ["birth_date"],
                type: "string",
                constraints: {
                    pattern: "^\\d{4}-\\d{2}-\\d{2}$",
                    widget: {
                        formlyConfig: {
                            template: "<img src=x onerror=alert(1)>",
                            props: { safeHtml: true },
                        },
                    },
                },
            },
            {
                path: ["nationalities"],
                type: "array",
                constraints: {
                    items: { type: "string", "x-ui/hint": "Code" },
                },
                children: [
                    {
                        path: [null],
                        type: "string",
                        constraints: { minLength: 2, format: "iso-3166" },
                    },
                ],
            },
        ];
        const v2 = {
            $schema: schemaUrl("CredentialConfig", 2),
            spec: {
                id: "pid",
                config: { format: "dc+sd-jwt", display: [] },
                fields,
            },
        };

        it("drops keywords outside the allow-list with a warning each", () => {
            const result = migrateDocument(v2, validateConfigDocument);

            expect(result.migrations).toEqual([
                "credential-config-v3-claim-constraint-keywords",
                "credential-config-v4-display-colors-locales",
                "credential-config-v5-claim-date-format",
                "credential-config-v6-issuance-policy",
                "credential-config-v7-subject-binding",
                "credential-config-v8-approval",
                "credential-config-v9-mdoc-image-bytes",
                "credential-config-v10-disabled",
                "credential-config-v11-claim-sources",
                "credential-config-v12-type-metadata",
                "credential-config-v13-wallet-attestation-revocation",
                "credential-config-v14-schema-domain",
                "credential-config-v15-authorization-servers",
            ]);
            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig"),
            );
            expect(result.document.spec.fields).toEqual([
                {
                    path: ["birth_date"],
                    type: "string",
                    constraints: { pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
                },
                {
                    path: ["nationalities"],
                    type: "array",
                    constraints: { items: { type: "string" } },
                    children: [
                        {
                            path: [null],
                            type: "string",
                            constraints: { minLength: 2 },
                        },
                    ],
                },
            ]);
            expect(
                result.issues.map(({ severity, code, path }) => ({
                    severity,
                    code,
                    path,
                })),
            ).toEqual(
                [
                    "/spec/fields/0/constraints/widget",
                    "/spec/fields/1/constraints/items/x-ui~1hint",
                    "/spec/fields/1/children/0/constraints/format",
                ].map((path) => ({
                    severity: "warning",
                    code: "CLAIM_CONSTRAINT_KEYWORD_REMOVED",
                    path,
                })),
            );
            expect(validateConfigDocument(result.document)).toEqual([]);
            // Repeating the upgrade on the result is a no-op.
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });

        it("upgrades allow-listed constraints unchanged", () => {
            const spec = {
                ...v2.spec,
                fields: [
                    {
                        path: ["extras"],
                        type: "object",
                        constraints: {
                            additionalProperties: true,
                            propertyNames: { pattern: "^[a-z]+$" },
                            anyOf: [{ minProperties: 1 }, false],
                        },
                    },
                ],
            };
            const result = migrateDocument(
                { ...v2, spec },
                validateConfigDocument,
            );

            expect(result.issues).toEqual([]);
            expect(result.document.spec).toEqual(spec);
        });

        it("stops at a claim pattern RE2 cannot run and leaves it to the author", () => {
            const spec = {
                ...v2.spec,
                fields: [
                    {
                        path: ["name"],
                        type: "string",
                        constraints: { pattern: "^(?=a)\\w+$", widget: {} },
                    },
                ],
            };
            const result = migrateDocument(
                { ...v2, spec },
                validateConfigDocument,
            );

            expect(
                result.issues.map(({ severity, code, path }) => ({
                    severity,
                    code,
                    path,
                })),
            ).toEqual([
                {
                    severity: "warning",
                    code: "CLAIM_CONSTRAINT_KEYWORD_REMOVED",
                    path: "/spec/fields/0/constraints/widget",
                },
                {
                    severity: "required-input",
                    code: "CLAIM_PATTERN_UNSUPPORTED",
                    path: "/spec/fields/0/constraints/pattern",
                },
            ]);
            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig", 2),
            );
        });

        it("validates constraint keywords only from v3 on", () => {
            const withVersion = (version: number) =>
                validateConfigDocument(
                    normalizeDocument({
                        $schema: schemaUrl("CredentialConfig", version),
                        spec: v2.spec,
                    }),
                ).map((issue) => issue.path);

            expect(withVersion(2)).toEqual([]);
            expect(withVersion(3)).toContain("/spec/fields/0/constraints");
        });
    });

    describe("CredentialConfig v5 claim date formats", () => {
        const fields = [
            {
                namespace: "eu.europa.ec.eudi.pid.1",
                path: ["birth_date"],
                type: "string",
                format: "date",
            },
            {
                path: ["address"],
                type: "object",
                children: [
                    { path: ["since"], type: "string", format: "date-time" },
                ],
            },
        ];
        const document = (version: number, spec: Record<string, unknown>) => ({
            $schema: schemaUrl("CredentialConfig", version),
            spec: {
                id: "pid",
                config: {
                    format: "mso_mdoc",
                    docType: "eu.europa.ec.eudi.pid.1",
                    display: [],
                },
                ...spec,
            },
        });

        it("upgrades a v4 file unchanged, and again as a no-op", () => {
            const v4 = document(4, {
                fields: [{ path: ["birth_date"], type: "string" }],
            });
            const result = migrateDocument(v4, validateConfigDocument);

            expect(result.issues).toEqual([]);
            expect(result.migrations).toEqual([
                "credential-config-v5-claim-date-format",
                "credential-config-v6-issuance-policy",
                "credential-config-v7-subject-binding",
                "credential-config-v8-approval",
                "credential-config-v9-mdoc-image-bytes",
                "credential-config-v10-disabled",
                "credential-config-v11-claim-sources",
                "credential-config-v12-type-metadata",
                "credential-config-v13-wallet-attestation-revocation",
                "credential-config-v14-schema-domain",
                "credential-config-v15-authorization-servers",
            ]);
            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig"),
            );
            expect(result.document.spec).toEqual(v4.spec);
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });

        it("accepts format on v5 fields only", () => {
            expect(validateConfigDocument(document(5, { fields }))).toEqual([]);
            expect(
                validateConfigDocument(document(4, { fields })).length,
            ).toBeGreaterThan(0);
        });

        it("refuses other formats", () => {
            expect(
                validateConfigDocument(
                    document(5, {
                        fields: [
                            { path: ["mail"], type: "string", format: "email" },
                        ],
                    }),
                ).length,
            ).toBeGreaterThan(0);
        });

        it("reads a bare file with a format, nested ones included, as v5", () => {
            expect(bareFileVersion("CredentialConfig", { fields })).toBe(5);
            expect(
                bareFileVersion("CredentialConfig", { fields: [fields[1]] }),
            ).toBe(5);
            expect(
                bareFileVersion("CredentialConfig", {
                    fields: [{ path: ["name"], type: "string" }],
                }),
            ).toBe(1);
        });
    });

    describe("CredentialConfig v7 subject binding", () => {
        const subjectBinding = {
            credentialQueryId: "pid",
            fields: [
                {
                    presented: ["family_name"],
                    source: ["surname"],
                    normalize: ["case", "diacritics"],
                },
            ],
            onMismatch: "defer",
        };
        const document = (version: number, spec: Record<string, unknown>) => ({
            $schema: schemaUrl("CredentialConfig", version),
            spec: {
                id: "pid",
                config: { format: "dc+sd-jwt", display: [] },
                fields: [],
                ...spec,
            },
        });

        it("accepts subjectBinding on v7 files only", () => {
            expect(
                validateConfigDocument(document(7, { subjectBinding })),
            ).toEqual([]);
            expect(
                JSON.stringify(
                    validateConfigDocument(document(6, { subjectBinding })),
                ),
            ).toContain("subjectBinding");
        });

        it("upgrades a v6 file unchanged, and again as a no-op", () => {
            const v6 = document(6, {});
            const result = migrateDocument(v6, validateConfigDocument);

            expect(result.issues).toEqual([]);
            expect(result.migrations).toEqual([
                "credential-config-v7-subject-binding",
                "credential-config-v8-approval",
                "credential-config-v9-mdoc-image-bytes",
                "credential-config-v10-disabled",
                "credential-config-v11-claim-sources",
                "credential-config-v12-type-metadata",
                "credential-config-v13-wallet-attestation-revocation",
                "credential-config-v14-schema-domain",
                "credential-config-v15-authorization-servers",
            ]);
            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig"),
            );
            expect(result.document.spec).toEqual(v6.spec);
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });

        it("reads a bare file with subjectBinding as v7", () => {
            expect(
                bareFileVersion("CredentialConfig", { subjectBinding }),
            ).toBe(7);
            expect(
                bareFileVersion("CredentialConfig", {
                    policyId: "qeaa",
                    subjectBinding,
                }),
            ).toBe(7);
        });
    });

    describe("CredentialConfig v4 display entries", () => {
        const v3 = (display: unknown[]) => ({
            $schema: schemaUrl("CredentialConfig", 3),
            spec: {
                id: "pid",
                config: { format: "dc+sd-jwt", display },
                fields: [],
            },
        });

        it("upgrades readable colors and distinct locales unchanged", () => {
            const display = [
                {
                    name: "PID",
                    locale: "en-US",
                    background_color: "#12107C",
                    text_color: "rgb(255, 255, 255)",
                },
                { name: "PID", locale: "de-DE", text_color: "hsl(0, 0%, 0%)" },
            ];
            const result = migrateDocument(v3(display), validateConfigDocument);

            expect(result.issues).toEqual([]);
            expect(result.migrations).toEqual([
                "credential-config-v4-display-colors-locales",
                "credential-config-v5-claim-date-format",
                "credential-config-v6-issuance-policy",
                "credential-config-v7-subject-binding",
                "credential-config-v8-approval",
                "credential-config-v9-mdoc-image-bytes",
                "credential-config-v10-disabled",
                "credential-config-v11-claim-sources",
                "credential-config-v12-type-metadata",
                "credential-config-v13-wallet-attestation-revocation",
                "credential-config-v14-schema-domain",
                "credential-config-v15-authorization-servers",
            ]);
            expect(result.document.spec.config).toEqual({
                format: "dc+sd-jwt",
                display,
            });
        });

        it("trims colors and removes the ones wallets cannot read with a warning", () => {
            const result = migrateDocument(
                v3([
                    {
                        name: "PID",
                        locale: "en-US",
                        background_color: " #fff ",
                        text_color: "navy",
                    },
                ]),
                validateConfigDocument,
            );

            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig"),
            );
            expect(result.document.spec.config).toEqual({
                format: "dc+sd-jwt",
                display: [
                    { name: "PID", locale: "en-US", background_color: "#fff" },
                ],
            });
            expect(
                result.issues.map(({ severity, code, path }) => ({
                    severity,
                    code,
                    path,
                })),
            ).toEqual([
                {
                    severity: "warning",
                    code: "DISPLAY_COLOR_REMOVED",
                    path: "/spec/config/display/0/text_color",
                },
            ]);
            expect(validateConfigDocument(result.document)).toEqual([]);
            // Repeating the upgrade on the result is a no-op.
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });

        it("repairs what it can and removes empty colors without a warning", () => {
            const result = migrateDocument(
                v3([
                    {
                        name: "PID",
                        locale: "en-US",
                        background_color: "",
                        text_color: "RGB(255, 255, 255)",
                    },
                    { name: "PID", locale: "de-DE", background_color: " " },
                ]),
                validateConfigDocument,
            );

            expect(result.document.spec.config).toEqual({
                format: "dc+sd-jwt",
                display: [
                    { name: "PID", locale: "en-US", text_color: "rgb(255, 255, 255)" },
                    { name: "PID", locale: "de-DE" },
                ],
            });
            expect(result.issues).toEqual([]);
            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig"),
            );
        });

        it("reports a removed color and a repeated locale of one entry together", () => {
            const result = migrateDocument(
                v3([
                    { name: "PID", locale: "en-US" },
                    { name: "PID", locale: "en-US", text_color: "navy" },
                ]),
                validateConfigDocument,
            );

            expect(result.issues.map(({ severity, code }) => ({ severity, code }))).toEqual([
                { severity: "warning", code: "DISPLAY_COLOR_REMOVED" },
                { severity: "required-input", code: "DISPLAY_LOCALE_DUPLICATE" },
            ]);
            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig", 3),
            );
        });

        it("stops at a repeated locale and leaves the choice to the author", () => {
            const result = migrateDocument(
                v3([
                    { name: "PID", locale: "en-US" },
                    { name: "PID (copy)", locale: "en-us" },
                ]),
                validateConfigDocument,
            );

            expect(
                result.issues.map(({ severity, code, path }) => ({
                    severity,
                    code,
                    path,
                })),
            ).toEqual([
                {
                    severity: "required-input",
                    code: "DISPLAY_LOCALE_DUPLICATE",
                    path: "/spec/config/display/1/locale",
                },
            ]);
            expect(result.document.$schema).toBe(
                schemaUrl("CredentialConfig", 3),
            );
        });

        it("validates colors and locales only from v4 on", () => {
            const spec = v3([
                { name: "PID", locale: "en-US", text_color: "navy" },
                { name: "PID", locale: "en-US" },
            ]).spec;
            const withVersion = (version: number) =>
                validateConfigDocument(
                    normalizeDocument({
                        $schema: schemaUrl("CredentialConfig", version),
                        spec,
                    }),
                ).map(({ code, path, message }) => ({ code, path, message }));

            expect(withVersion(3)).toEqual([]);
            expect(withVersion(4)).toEqual([
                {
                    code: "CONFIG_SCHEMA_VALIDATION_FAILED",
                    path: "/spec/config/display/0/text_color",
                    message: DISPLAY_COLOR_MESSAGE,
                },
                {
                    code: "DISPLAY_LOCALE_DUPLICATE",
                    path: "/spec/config/display/1/locale",
                    message:
                        "Locale en-US is already used by display entry 1. OID4VCI allows one display entry per language.",
                },
            ]);
        });
    });

    it.each([
        "issuance:approve",
        "secrets:manage",
    ])("accepts %s only from Client v4 on", (role) => {
        const spec = { clientId: "approver", roles: [role] };
        const at = (version: number) =>
            validateConfigDocument({
                $schema: schemaUrl("Client", version),
                metadata: { generation: 1 },
                spec,
            });
        expect(at(4)).toEqual([]);
        expect(at(3).length).toBeGreaterThan(0);
    });

    it("accepts kms:manage only from Client v5 on", () => {
        const at = (version: number) =>
            validateConfigDocument({
                $schema: schemaUrl("Client", version),
                metadata: { generation: 1 },
                spec: { clientId: "kms", roles: ["kms:manage"] },
            });
        expect(at(5)).toEqual([]);
        expect(at(4).length).toBeGreaterThan(0);
    });

    it("upgrades a v1 client to v2 unchanged", () => {
        const v1 = {
            $schema: schemaUrl("Client", 1),
            metadata: { generation: 3 },
            spec: { clientId: "shop-backend", roles: ["issuance:offer"] },
        };
        const result = migrateDocument(v1, validateConfigDocument);
        expect(result.issues).toEqual([]);
        expect(result.migrations).toEqual([
            "client-v2-read-and-status-roles",
            "client-v3-role-model",
            "client-v4-issuance-approve",
            "client-v5-kms-manage",
            "client-v6-schema-domain",
        ]);
        expect(result.document.$schema).toBe(schemaUrl("Client"));
        expect(result.document.spec).toEqual(v1.spec);
        expect(result.document.metadata).toEqual({ generation: 3 });
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });

    describe("Client v2 to v3", () => {
        const v2 = (roles: string[]) => ({
            $schema: schemaUrl("Client", 2),
            metadata: { generation: 1 },
            spec: { clientId: "admin", roles },
        });

        it("adds the roles that now hold the rights of the narrowed roles", () => {
            const result = migrateDocument(
                v2(["clients:manage", "issuance:manage"]),
                validateConfigDocument,
            );
            expect(result.migrations).toEqual([
                "client-v3-role-model",
                "client-v4-issuance-approve",
                "client-v5-kms-manage",
                "client-v6-schema-domain",
            ]);
            expect(result.document.spec.roles).toEqual([
                "clients:manage",
                "issuance:manage",
                "audit:read",
                "keys:manage",
            ]);
            expect(result.issues).toEqual([
                expect.objectContaining({
                    severity: "warning",
                    code: "CLIENT_ROLES_ADDED",
                    path: "/spec/roles",
                }),
            ]);
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });

        it("keeps clients that need no new role unchanged", () => {
            for (const roles of [
                ["issuance:offer"],
                ["clients:manage", "audit:read"],
                ["presentation:manage", "keys:manage"],
                ["tenant:admin", "clients:manage"],
            ]) {
                const result = migrateDocument(v2(roles), validateConfigDocument);
                expect(result.document.spec.roles).toEqual(roles);
                expect(result.issues).toEqual([]);
            }
        });

        it("names the v2 specs it turns into a v3 spec", () => {
            const [v6, v5, v4, v3, v2Step] = earlierSpecs("Client", {
                clientId: "admin",
                roles: ["clients:manage", "presentation:manage", "audit:read", "keys:manage"],
            });
            expect(v6.version).toBe(6);
            expect(v5.version).toBe(5);
            expect(v4.version).toBe(4);
            expect(v3.version).toBe(3);
            expect(v2Step.version).toBe(2);
            const withoutAllowLists = v2Step.specs.filter(
                (spec) =>
                    !("allowedIssuanceConfigs" in spec) &&
                    !("allowedPresentationConfigs" in spec),
            );
            expect(withoutAllowLists.map((spec) => spec.roles)).toEqual([
                ["clients:manage", "presentation:manage", "audit:read", "keys:manage"],
                ["clients:manage", "presentation:manage", "audit:read"],
                ["clients:manage", "presentation:manage"],
            ]);
        });

        const withAllowLists = (
            allowedPresentationConfigs: string[] | null,
            allowedIssuanceConfigs: string[] | null,
        ) => ({
            $schema: schemaUrl("Client", 2),
            metadata: { generation: 1 },
            spec: {
                clientId: "shop",
                secret: "!generate",
                roles: ["issuance:offer", "presentation:request"],
                allowedPresentationConfigs,
                allowedIssuanceConfigs,
            },
        });

        it("removes empty allow-lists, which allowed every configuration", () => {
            const result = migrateDocument(
                withAllowLists([], []),
                validateConfigDocument,
            );
            expect(result.migrations).toEqual([
                "client-v3-role-model",
                "client-v4-issuance-approve",
                "client-v5-kms-manage",
                "client-v6-schema-domain",
            ]);
            expect(result.document.spec).toEqual({
                clientId: "shop",
                secret: "!generate",
                roles: ["issuance:offer", "presentation:request"],
            });
            expect(result.issues).toEqual([
                expect.objectContaining({
                    severity: "warning",
                    code: "CLIENT_EMPTY_ALLOW_LIST_REMOVED",
                    path: "/spec/allowedPresentationConfigs",
                }),
                expect.objectContaining({
                    severity: "warning",
                    code: "CLIENT_EMPTY_ALLOW_LIST_REMOVED",
                    path: "/spec/allowedIssuanceConfigs",
                }),
            ]);
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        });

        it("adds roles and removes an empty allow-list in one step", () => {
            const result = migrateDocument(
                {
                    $schema: schemaUrl("Client", 2),
                    metadata: { generation: 1 },
                    spec: {
                        clientId: "admin",
                        roles: ["clients:manage"],
                        allowedIssuanceConfigs: [],
                    },
                },
                validateConfigDocument,
            );
            expect(result.document.spec).toEqual({
                clientId: "admin",
                roles: ["clients:manage", "audit:read"],
            });
            expect(result.issues.map((issue) => issue.code)).toEqual([
                "CLIENT_EMPTY_ALLOW_LIST_REMOVED",
                "CLIENT_ROLES_ADDED",
            ]);
        });

        it("keeps listed and null allow-lists", () => {
            const result = migrateDocument(
                withAllowLists(["age"], null),
                validateConfigDocument,
            );
            expect(result.document.spec.allowedPresentationConfigs).toEqual([
                "age",
            ]);
            expect(result.document.spec.allowedIssuanceConfigs).toBeNull();
            expect(result.issues).toEqual([]);
        });

        it("keeps an empty allow-list of a v3 file, which allows none", () => {
            const v3 = {
                ...withAllowLists(["age"], []),
                $schema: schemaUrl("Client", 3),
            };
            const result = migrateDocument(v3, validateConfigDocument);
            expect(result.migrations).toEqual([
                "client-v4-issuance-approve",
                "client-v5-kms-manage",
                "client-v6-schema-domain",
            ]);
            expect(result.document.spec.allowedIssuanceConfigs).toEqual([]);
        });

        it("names the v2 specs with empty allow-lists among the earlier specs", () => {
            for (const v2 of [
                withAllowLists([], []),
                withAllowLists(["age"], []),
                {
                    ...withAllowLists([], null),
                    spec: {
                        allowedPresentationConfigs: [],
                        clientId: "admin",
                        roles: ["clients:manage"],
                    },
                },
            ]) {
                const { document } = migrateDocument(
                    v2,
                    validateConfigDocument,
                );
                const v2Step = earlierSpecs("Client", document.spec).find(
                    ({ version }) => version === 2,
                )!;
                expect(v2Step.specs.map((spec) => JSON.stringify(spec))).toContain(
                    JSON.stringify(v2.spec),
                );
            }
        });
    });

    it("upgrades a v1 KMS configuration to v3 unchanged", () => {
        const v1 = {
            $schema: schemaUrl("KmsConfig", 1),
            metadata: { generation: 1 },
            spec: { providers: [{ id: "db", type: "db" }] },
        };
        const result = migrateDocument(v1, validateConfigDocument);
        expect(result.issues).toEqual([]);
        expect(result.migrations).toEqual([
            "kms-config-v2-algorithms",
            "kms-config-v3-tenants",
            "kms-config-v4-schema-domain",
        ]);
        expect(result.document.$schema).toBe(schemaUrl("KmsConfig"));
        expect(result.document.spec).toEqual(v1.spec);
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });

    it("upgrades a v2 KMS configuration to v3 unchanged", () => {
        const v2 = {
            $schema: schemaUrl("KmsConfig", 2),
            metadata: { generation: 2 },
            spec: {
                defaultProvider: "vault",
                providers: [
                    { id: "db", type: "db" },
                    {
                        id: "vault",
                        type: "vault",
                        vaultUrl: "${VAULT_URL}",
                        vaultToken: "${VAULT_TOKEN}",
                        algorithms: ["ES256", "ES384"],
                    },
                ],
            },
        };
        const result = migrateDocument(v2, validateConfigDocument);
        expect(result.issues).toEqual([]);
        expect(result.migrations).toEqual(["kms-config-v3-tenants", "kms-config-v4-schema-domain"]);
        expect(result.document.$schema).toBe(schemaUrl("KmsConfig"));
        expect(result.document.spec).toEqual(v2.spec);
        expect(result.document.metadata).toEqual(v2.metadata);
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });

    it("upgrades a v1 tenant to v6 unchanged", () => {
        const v1 = {
            $schema: schemaUrl("Tenant", 1),
            metadata: { generation: 4 },
            spec: { name: "Demo Tenant", description: "Demo" },
        };
        const result = migrateDocument(v1, validateConfigDocument);
        expect(result.issues).toEqual([]);
        expect(result.migrations).toEqual([
            "tenant-v2-default-access-key-chain",
            "tenant-v3-default-key-chains",
            "tenant-v4-key-chain-defaults",
            "tenant-v5-retention",
            "tenant-v6-status-list-publication",
            "tenant-v7-schema-domain",
        ]);
        expect(result.document.$schema).toBe(schemaUrl("Tenant"));
        expect(result.document.spec).toEqual(v1.spec);
        expect(result.document.metadata).toEqual({ generation: 4 });
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });

    it("upgrades a v4 tenant with session settings to v5 unchanged, and v5 accepts the retention fields", () => {
        const v4 = {
            $schema: schemaUrl("Tenant", 4),
            metadata: { generation: 1 },
            spec: {
                name: "Demo Tenant",
                sessionConfig: { ttlSeconds: 3600, cleanupMode: "anonymize" },
            },
        };
        const result = migrateDocument(v4, validateConfigDocument);
        expect(result.issues).toEqual([]);
        expect(result.migrations).toEqual([
            "tenant-v5-retention",
            "tenant-v6-status-list-publication",
            "tenant-v7-schema-domain",
        ]);
        expect(result.document.$schema).toBe(schemaUrl("Tenant"));
        expect(result.document.spec).toEqual(v4.spec);
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
        const v5 = {
            ...result.document,
            spec: {
                name: "Demo Tenant",
                sessionConfig: {
                    ttlSeconds: 3600,
                    evidenceRetentionSeconds: 31536000,
                    logRetentionSeconds: 2592000,
                    keepIssuanceRecords: true,
                },
            },
        };
        expect(migrateDocument(v5, validateConfigDocument).issues).toEqual([]);
    });

    it("upgrades a v5 tenant to v6 unchanged, and v6 accepts a status list publication target", () => {
        const v5 = {
            $schema: schemaUrl("Tenant", 5),
            metadata: { generation: 1 },
            spec: { name: "Demo Tenant", statusListConfig: { ttl: 3600 } },
        };
        const result = migrateDocument(v5, validateConfigDocument);
        expect(result.issues).toEqual([]);
        expect(result.migrations).toEqual([
            "tenant-v6-status-list-publication",
            "tenant-v7-schema-domain",
        ]);
        expect(result.document.spec).toEqual(v5.spec);
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
        const v6 = {
            ...result.document,
            spec: {
                name: "Demo Tenant",
                statusListPublication: {
                    type: "s3",
                    endpoint: "https://s3.eu-central-1.amazonaws.com",
                    region: "eu-central-1",
                    bucket: "status",
                    accessKeyId: "AKIAEXAMPLE",
                    secretAccessKey: "${env:DEMO__STATUS_SECRET}",
                    publicBaseUrl: "https://status.example.com",
                },
            },
        };
        expect(migrateDocument(v6, validateConfigDocument).issues).toEqual([]);
    });

    it("reads a bare tenant file with a publication target as v6", () => {
        expect(
            bareFileVersion("Tenant", {
                name: "Demo",
                statusListPublication: { type: "s3" },
            }),
        ).toBe(6);
    });

    it("moves the v2 default access key chain into defaultKeyChains", () => {
        const v2 = {
            $schema: schemaUrl("Tenant", 2),
            metadata: { generation: 2 },
            spec: { name: "Demo Tenant", defaultAccessKeyChainId: "access" },
        };
        const result = migrateDocument(v2, validateConfigDocument, undefined, 3);
        expect(result.issues).toEqual([]);
        expect(result.migrations).toEqual(["tenant-v3-default-key-chains"]);
        expect(result.document.$schema).toBe(schemaUrl("Tenant", 3));
        expect(result.document.spec).toEqual({
            name: "Demo Tenant",
            defaultKeyChains: { access: "access" },
        });
    });

    it.each([
        [2, { defaultAccessKeyChainId: "access" }],
        [3, { defaultKeyChains: { access: "access" } }],
    ])(
        "drops the default key chains of a tenant v%i with a warning",
        (version, fields) => {
            const result = migrateDocument(
                {
                    $schema: schemaUrl("Tenant", version),
                    metadata: { generation: 2 },
                    spec: { name: "Demo Tenant", ...fields },
                },
                validateConfigDocument,
            );
            expect(result.document.$schema).toBe(schemaUrl("Tenant"));
            expect(result.document.spec).toEqual({ name: "Demo Tenant" });
            expect(result.document.metadata).toEqual({ generation: 2 });
            expect(result.issues).toEqual([
                expect.objectContaining({
                    severity: "warning",
                    code: "DEFAULT_KEY_CHAINS_MOVED",
                    path: "/spec/defaultKeyChains",
                }),
            ]);
            expect(
                migrateDocument(result.document, validateConfigDocument)
                    .migrations,
            ).toEqual([]);
        },
    );

    it("accepts defaultKeyChains only in tenant v3", () => {
        const spec = {
            name: "Demo Tenant",
            defaultKeyChains: { access: "access" },
        };
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("Tenant", 3),
                    metadata: { generation: 1 },
                    spec,
                }),
            ),
        ).toEqual([]);
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("Tenant", 2),
                    metadata: { generation: 1 },
                    spec,
                }),
            ).length,
        ).toBeGreaterThan(0);
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("Tenant", 4),
                    metadata: { generation: 1 },
                    spec,
                }),
            ).length,
        ).toBeGreaterThan(0);
    });

    it("accepts key chain defaults with an access key chain or none", () => {
        for (const spec of [{ access: "access" }, {}])
            expect(
                validateConfigDocument(
                    normalizeDocument({
                        $schema: schemaUrl("KeyChainDefaults"),
                        metadata: { generation: 1 },
                        spec,
                    }),
                ),
            ).toEqual([]);
        for (const spec of [{ access: "" }, { signing: "sign" }])
            expect(
                validateConfigDocument(
                    normalizeDocument({
                        $schema: schemaUrl("KeyChainDefaults"),
                        metadata: { generation: 1 },
                        spec,
                    }),
                ).length,
            ).toBeGreaterThan(0);
    });

    it("accepts the authorizationServer entry only from KeyChainDefaults v2 on", () => {
        const spec = { access: "registrar", authorizationServer: "authorization-server" };
        const issues = (version: number) =>
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("KeyChainDefaults", version),
                    metadata: { generation: 1 },
                    spec,
                }),
            );
        expect(issues(1).length).toBeGreaterThan(0);
        expect(issues(2)).toEqual([]);
        expect(bareFileVersion("KeyChainDefaults", spec)).toBe(2);
        expect(bareFileVersion("KeyChainDefaults", { access: "a" })).toBe(1);
        const result = migrateDocument(
            {
                $schema: schemaUrl("KeyChainDefaults", 1),
                metadata: { generation: 1 },
                spec: { access: "registrar" },
            },
            validateConfigDocument,
        );
        expect(result.migrations).toEqual(["key-chain-defaults-v2-authorization-server", "key-chain-defaults-v3-schema-domain"]);
        expect(result.document.spec).toEqual({ access: "registrar" });
    });

    it.each([
        ["WebhookEndpoint", 3, ["webhook-endpoint-v2-events", "webhook-endpoint-v3-deferred-events", "webhook-endpoint-v4-schema-domain"]],
        ["AttributeProvider", 2, ["attribute-provider-v2-secret-ref", "attribute-provider-v3-schema-domain"]],
    ] as const)("accepts an API key that names a secret only from %s v%i on", (kind, first, steps) => {
        const key = (value: unknown) => ({
            id: "crm",
            name: "CRM",
            url: "https://crm.example/hook",
            auth: { type: "apiKey", config: { headerName: "x-api-key", value } },
        });
        const issues = (version: number, spec: Record<string, unknown>) =>
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl(kind, version),
                    metadata: { generation: 1 },
                    spec,
                }),
            );
        const named = key({ secretRef: "crm-key" });
        expect(issues(first, named)).toEqual([]);
        expect(issues(first - 1, named).length).toBeGreaterThan(0);
        expect(issues(first, key({ secretRef: "Not An ID" })).length).toBeGreaterThan(0);
        expect(issues(first, key({ secretRef: "crm-key", value: "x" })).length).toBeGreaterThan(0);
        expect(bareFileVersion(kind, named)).toBe(first);
        expect(bareFileVersion(kind, key("literal"))).toBe(1);

        const v1 = {
            $schema: schemaUrl(kind, 1),
            metadata: { generation: 1 },
            spec: key("literal"),
        };
        const result = migrateDocument(v1, validateConfigDocument);
        expect(result.migrations).toEqual(steps);
        expect(result.document.$schema).toBe(schemaUrl(kind));
        expect(result.document.spec).toEqual(key("literal"));
        expect(result.issues).toEqual([]);
        const again = migrateDocument(result.document, validateConfigDocument);
        expect(again.migrations).toEqual([]);
    });

    it("accepts an upstream client secret that names a secret only from IssuanceConfig v8 on", () => {
        const spec = (clientSecret: unknown) => ({
            authorizationServers: [
                {
                    type: "chained",
                    id: "idp",
                    upstream: {
                        issuer: "https://idp.example",
                        clientId: "eudiplo",
                        clientSecret,
                    },
                },
            ],
        });
        const issues = (version: number, value: Record<string, unknown>) =>
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("IssuanceConfig", version),
                    metadata: { generation: 1 },
                    spec: value,
                }),
            );
        const named = spec({ secretRef: "idp-secret" });
        expect(issues(8, named)).toEqual([]);
        expect(issues(7, named).length).toBeGreaterThan(0);
        expect(issues(8, spec({ secretRef: "Not An ID" })).length).toBeGreaterThan(0);
        expect(bareFileVersion("IssuanceConfig", named)).toBe(8);
        expect(bareFileVersion("IssuanceConfig", spec("literal"))).toBe(1);

        const v7 = {
            $schema: schemaUrl("IssuanceConfig", 7),
            metadata: { generation: 1 },
            spec: spec("literal"),
        };
        expect(issues(7, spec("literal"))).toEqual([]);
        const result = migrateDocument(v7, validateConfigDocument);
        expect(result.migrations).toEqual(["issuance-config-v8-signed-metadata",
            "issuance-config-v9-authentic-sources",
            "issuance-config-v10-refresh-token-claims",
            "issuance-config-v11-wallet-initiated",
            "issuance-config-v12-schema-domain"]);
        expect(result.document.$schema).toBe(schemaUrl("IssuanceConfig"));
        expect(result.document.spec).toEqual(spec("literal"));
        expect(result.issues).toEqual([]);
        const again = migrateDocument(result.document, validateConfigDocument);
        expect(again.migrations).toEqual([]);
    });

    it("accepts the events of a webhook endpoint only from WebhookEndpoint v2 on", () => {
        const spec = {
            id: "orders",
            name: "Orders",
            url: "https://orders.example/hook",
            auth: { type: "none" },
            events: ["presentation.result", "session.fetched"],
        };
        const issues = (version: number, value: Record<string, unknown> = spec) =>
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("WebhookEndpoint", version),
                    metadata: { generation: 1 },
                    spec: value,
                }),
            );
        expect(issues(1).length).toBeGreaterThan(0);
        expect(issues(2)).toEqual([]);
        expect(issues(2, { ...spec, events: [] }).length).toBeGreaterThan(0);
        expect(issues(2, { ...spec, events: ["session.started"] }).length).toBeGreaterThan(0);
        const { events: _, ...withoutEvents } = spec;
        expect(bareFileVersion("WebhookEndpoint", spec)).toBe(2);
        expect(bareFileVersion("WebhookEndpoint", withoutEvents)).toBe(1);
        const v1 = {
            $schema: schemaUrl("WebhookEndpoint", 1),
            metadata: { generation: 1 },
            spec: withoutEvents,
        };
        expect(issues(1, withoutEvents)).toEqual([]);
        const result = migrateDocument(v1, validateConfigDocument);
        expect(result.migrations).toEqual([
            "webhook-endpoint-v2-events",
            "webhook-endpoint-v3-deferred-events",
            "webhook-endpoint-v4-schema-domain",
        ]);
        expect(result.document.$schema).toBe(schemaUrl("WebhookEndpoint"));
        expect(result.document.spec).toEqual(withoutEvents);
        expect(result.issues).toEqual([]);
        const again = migrateDocument(result.document, validateConfigDocument);
        expect(again.migrations).toEqual([]);
        expect(again.document).toEqual(result.document);
    });

    it("accepts the deferred events of a webhook endpoint only from WebhookEndpoint v3 on", () => {
        const spec = {
            id: "attribute-provider",
            name: "Attribute provider",
            url: "https://provider.example/hook",
            auth: { type: "none" },
            events: ["deferred.pending", "deferred.completed"],
        };
        const document = (version: number, value: Record<string, unknown> = spec) => ({
            $schema: schemaUrl("WebhookEndpoint", version),
            metadata: { generation: 1 },
            spec: value,
        });
        const issues = (version: number, value?: Record<string, unknown>) =>
            validateConfigDocument(normalizeDocument(document(version, value)));
        expect(issues(2).length).toBeGreaterThan(0);
        for (const event of [
            "deferred.pending",
            "deferred.completed",
            "deferred.failed",
            "deferred.approved",
            "deferred.rejected",
            "deferred.delivered",
        ]) {
            expect(issues(3, { ...spec, events: [event] })).toEqual([]);
        }
        expect(issues(3, { ...spec, events: ["deferred.expired"] }).length).toBeGreaterThan(0);

        const v2 = { ...spec, events: ["presentation.result"] };
        const result = migrateDocument(document(2, v2), validateConfigDocument);
        expect(result.migrations).toEqual(["webhook-endpoint-v3-deferred-events", "webhook-endpoint-v4-schema-domain"]);
        expect(result.document.$schema).toBe(schemaUrl("WebhookEndpoint"));
        expect(result.document.spec).toEqual(v2);
        expect(result.issues).toEqual([]);
        expect(migrateDocument(result.document, validateConfigDocument).migrations).toEqual([]);
    });

    it("accepts a default access key chain only from tenant v2 on", () => {
        const spec = { name: "Demo Tenant", defaultAccessKeyChainId: "access" };
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("Tenant", 2),
                    metadata: { generation: 1 },
                    spec,
                }),
            ),
        ).toEqual([]);
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("Tenant", 1),
                    metadata: { generation: 1 },
                    spec,
                }),
            ).length,
        ).toBeGreaterThan(0);
    });

    it("accepts provider algorithms only from KMS configuration v2 on", () => {
        const spec = {
            providers: [
                {
                    id: "db",
                    type: "db",
                    algorithms: ["ES256", "ES384"],
                    defaultAlgorithm: "ES384",
                },
            ],
        };
        expect(
            validateConfigDocument(
                normalizeDocument({ $schema: schemaUrl("KmsConfig", 2), spec }),
            ),
        ).toEqual([]);
        expect(
            validateConfigDocument(
                normalizeDocument({ $schema: schemaUrl("KmsConfig", 1), spec }),
            ).length,
        ).toBeGreaterThan(0);
    });

    it("accepts provider tenants only from KMS configuration v3 on", () => {
        const spec = {
            providers: [
                { id: "db", type: "db" },
                {
                    id: "hsm",
                    type: "vault",
                    vaultUrl: "https://vault.example",
                    vaultToken: "${VAULT_TOKEN}",
                    tenants: ["tenant-a"],
                },
            ],
        };
        expect(
            validateConfigDocument(
                normalizeDocument({ $schema: schemaUrl("KmsConfig", 3), spec }),
            ),
        ).toEqual([]);
        expect(
            validateConfigDocument(
                normalizeDocument({ $schema: schemaUrl("KmsConfig", 2), spec }),
            ).length,
        ).toBeGreaterThan(0);
    });

    it("accepts a KMS credential that names a secret only from KMS configuration v3 on", () => {
        const spec = {
            providers: [
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "https://vault.example",
                    vaultToken: { secretRef: "vault-token" },
                },
            ],
        };
        expect(
            validateConfigDocument(
                normalizeDocument({ $schema: schemaUrl("KmsConfig", 3), spec }),
            ),
        ).toEqual([]);
        expect(
            validateConfigDocument(
                normalizeDocument({ $schema: schemaUrl("KmsConfig", 2), spec }),
            ).length,
        ).toBeGreaterThan(0);
        expect(bareFileVersion("KmsConfig", spec)).toBe(3);
        expect(
            bareFileVersion("KmsConfig", {
                providers: [
                    {
                        id: "csc",
                        type: "csc",
                        authorizeAuthData: [
                            { id: "PIN", value: { secretRef: "pin" } },
                        ],
                    },
                ],
            }),
        ).toBe(3);
        expect(
            bareFileVersion("KmsConfig", {
                providers: [{ id: "vault", type: "vault", vaultToken: "t" }],
            }),
        ).toBe(1);
    });

    it.each(["audit:read", "sessions:read", "credentials:status", "keys:manage"])(
        "accepts the client role %s only from v2 on",
        (role) => {
            const spec = { clientId: "support", roles: [role] };
            expect(
                validateConfigDocument(
                    normalizeDocument({ $schema: schemaUrl("Client", 2), spec }),
                ),
            ).toEqual([]);
            expect(
                validateConfigDocument(
                    normalizeDocument({ $schema: schemaUrl("Client", 1), spec }),
                ).map((issue) => issue.path),
            ).toContain("/spec/roles/0");
        },
    );

    it("accepts an x509 schema metadata trusted authority only from v2 on", () => {
        const spec = {
            id: "pid",
            config: { format: "dc+sd-jwt", display: [] },
            fields: [],
            schemaMeta: {
                id: "https://schemas.example/pid",
                version: "1.0.0",
                attestationLoS: "iso_18045_high",
                bindingType: "key",
                trustedAuthorities: [
                    {
                        frameworkType: "x509",
                        value: "cm9vdCBjZXJ0aWZpY2F0ZQ==",
                    },
                ],
            },
        };
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("CredentialConfig", 2),
                    spec,
                }),
            ),
        ).toEqual([]);
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("CredentialConfig", 1),
                    spec,
                }),
            ).map((issue) => issue.path),
        ).toContain("/spec/schemaMeta/trustedAuthorities/0/frameworkType");
    });

    it("accepts a wallet attestation status check mode only from v4 on", () => {
        const spec = {
            walletAttestationStatusCheckMode: "strict",
            authorizationServers: [
                {
                    id: "issuer",
                    type: "built-in",
                    walletAttestationStatusCheckMode: "disabled",
                },
            ],
        };
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("IssuanceConfig", 4),
                    spec,
                }),
            ),
        ).toEqual([]);
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("IssuanceConfig", 3),
                    spec,
                }),
            ).map((issue) => issue.message),
        ).toContain("Unknown property: walletAttestationStatusCheckMode");
    });

    it("refuses missing migration steps", () =>
        expect(() => migrateDocument(file, () => [], [], 2)).toThrow(
            "No unique migration",
        ));
});

describe("IssuanceConfig v4 to v5", () => {
    const v4 = (entityId?: string) => ({
        $schema: schemaUrl("IssuanceConfig", 4),
        spec: {
            authorizationServers: [{ type: "built-in", id: "issuer" }],
            federation: {
                ...(entityId === undefined ? {} : { entityId }),
                trustAnchors: [
                    {
                        entityId: "https://ta.example.org",
                        entityConfigurationUri:
                            "https://ta.example.org/.well-known/openid-federation",
                    },
                ],
            },
        },
    });

    it.each([
        undefined,
        "https://issuer.example.org/issuers/tenant",
        "http://localhost:3000/issuers/root",
    ])("upgrades the entity id %s without an issue", (entityId) => {
        const result = migrateDocument(v4(entityId), validateConfigDocument);

        expect(result.migrations).toEqual([
            "issuance-config-v5-federation-entity",
            "issuance-config-v6-access-token-signing-key",
            "issuance-config-v7-registration-certificate-import-only",
            "issuance-config-v8-signed-metadata",
            "issuance-config-v9-authentic-sources",
            "issuance-config-v10-refresh-token-claims",
            "issuance-config-v11-wallet-initiated",
            "issuance-config-v12-schema-domain",
        ]);
        expect(result.issues).toEqual([]);
        expect(result.document.spec).toEqual(v4(entityId).spec);
    });

    it.each([
        "issuer",
        "https://issuer.example.org/?tenant=a",
        "https://issuer.example.org#entity",
    ])("asks for a new entity id instead of %s and keeps the value", (entityId) => {
        const result = migrateDocument(v4(entityId), () => []);

        expect(result.issues).toEqual([
            expect.objectContaining({
                severity: "required-input",
                code: "FEDERATION_ENTITY_ID_INVALID",
                path: "/spec/federation/entityId",
            }),
        ]);
        expect(
            (result.document.spec.federation as { entityId: string }).entityId,
        ).toBe(entityId);
    });
});

describe("IssuanceConfig v5 to v6", () => {
    const v5 = (signingKeyId?: string) => ({
        $schema: schemaUrl("IssuanceConfig", 5),
        metadata: { generation: 1 },
        spec: {
            ...(signingKeyId === undefined ? {} : { signingKeyId }),
            authorizationServers: [
                {
                    type: "built-in",
                    id: "issuer",
                    token: { lifetimeSeconds: 600 },
                },
            ],
        },
    });

    it("drops a set signingKeyId with a warning and leaves the token settings alone", () => {
        const result = migrateDocument(v5("attestation"), validateConfigDocument);

        expect(result.migrations).toEqual([
            "issuance-config-v6-access-token-signing-key",
            "issuance-config-v7-registration-certificate-import-only",
            "issuance-config-v8-signed-metadata",
            "issuance-config-v9-authentic-sources",
            "issuance-config-v10-refresh-token-claims",
            "issuance-config-v11-wallet-initiated",
            "issuance-config-v12-schema-domain",
        ]);
        expect(result.issues).toEqual([
            expect.objectContaining({
                severity: "warning",
                code: "ISSUANCE_SIGNING_KEY_ID_REMOVED",
                path: "/spec/signingKeyId",
            }),
        ]);
        expect(result.document.$schema).toBe(schemaUrl("IssuanceConfig"));
        expect(result.document.spec).toEqual(v5().spec);
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });

    it("warns about a token.signingKeyId, which must now name an authorization server key chain", () => {
        const document = v5();
        (document.spec.authorizationServers[0].token as Record<string, unknown>).signingKeyId =
            "credential-key";

        const result = migrateDocument(document, validateConfigDocument);

        expect(result.issues).toEqual([
            expect.objectContaining({
                severity: "warning",
                code: "AUTHORIZATION_SERVER_KEY_CHAIN_REQUIRED",
                path: "/spec/authorizationServers/0/token/signingKeyId",
            }),
        ]);
        expect(result.document.spec).toEqual(document.spec);
    });

    it("upgrades a configuration without signingKeyId unchanged", () => {
        const result = migrateDocument(v5(), validateConfigDocument);

        expect(result.issues).toEqual([]);
        expect(result.document.spec).toEqual(v5().spec);
    });

    it("accepts the top-level signingKeyId only up to v5", () => {
        const issues = (version: number) =>
            validateConfigDocument(
                normalizeDocument({ ...v5("key"), $schema: schemaUrl("IssuanceConfig", version) }),
            );
        expect(issues(5)).toEqual([]);
        expect(issues(6).map((issue) => issue.message)).toContain(
            "Unknown property: signingKeyId",
        );
    });
});

describe("PresentationConfig v1 to v2", () => {
    const dcql_query = {
        credentials: [
            {
                id: "pid",
                format: "dc+sd-jwt",
                meta: { vct_values: ["urn:eudi:pid:de:1"] },
                trusted_authorities: [{ type: "etsi_tl", values: [{ trustListId: "pid-issuers" }] }],
            },
        ],
    };
    const privacy = {
        privacy_policy: "https://verifier.example/privacy",
        support_uri: "https://verifier.example/support",
    };
    const spec = {
        id: "pid",
        dcql_query,
        registration_cert: {
            body: {
                ...privacy,
                provided_attestations: [{ vct: "urn:eudi:pid:de:1" }],
            },
        },
    };
    const v1 = { $schema: schemaUrl("PresentationConfig", 1), spec };

    it("drops the unused provided_attestations with a warning", () => {
        const result = migrateDocument(v1, validateConfigDocument);

        expect(result.document.$schema).toBe(schemaUrl("PresentationConfig"));
        expect(result.migrations).toEqual([
            "presentation-config-v2-provides-attestations",
            "presentation-config-v3-typed-claim-values",
            "presentation-config-v4-allowed-origins",
            "presentation-config-v5-registration-certificate",
            "presentation-config-v6-allow-untrusted-issuers",
            "presentation-config-v7-schema-domain",
            "presentation-config-v8-drop-unrequested-claims",
        ]);
        expect(result.document.spec.registration_cert).toEqual({
            privacy_policy: privacy.privacy_policy,
        });
        expect(result.issues).toEqual([
            expect.objectContaining({
                severity: "warning",
                code: "PROVIDED_ATTESTATIONS_REMOVED",
                path: "/spec/registration_cert/body/provided_attestations",
            }),
            expect.objectContaining({
                severity: "warning",
                code: "REGISTRATION_CERT_FIELD_REMOVED",
                path: "/spec/registration_cert/body/support_uri",
            }),
            expect.objectContaining({
                severity: "warning",
                code: "REGISTRATION_CERT_NOT_REQUESTED",
                path: "/spec/registration_cert",
            }),
        ]);
    });

    it("upgrades documents without the field unchanged and only once", () => {
        const plain = migrateDocument(
            {
                $schema: schemaUrl("PresentationConfig", 1),
                spec: { id: "pid", dcql_query },
            },
            validateConfigDocument,
        );
        expect(plain.issues).toEqual([]);
        expect(plain.document.$schema).toBe(schemaUrl("PresentationConfig"));
        expect(plain.document.spec).toEqual({ id: "pid", dcql_query });

        const again = migrateDocument(
            migrateDocument(v1, validateConfigDocument).document,
            validateConfigDocument,
        );
        expect(again.migrations).toEqual([]);
        expect(again.issues).toEqual([]);
    });

    it("validates provides_attestations only from v2 on", () => {
        const withField = (version: number) =>
            normalizeDocument({
                $schema: schemaUrl("PresentationConfig", version),
                spec: {
                    ...spec,
                    registration_cert: {
                        body: {
                            ...privacy,
                            provides_attestations: ["urn:eudi:pid:de:1"],
                        },
                    },
                },
            });
        const unknownProperty = (name: string) =>
            expect.arrayContaining([
                expect.objectContaining({
                    message: `Unknown property: ${name}`,
                }),
            ]);

        expect(validateConfigDocument(withField(2))).toEqual([]);
        expect(validateConfigDocument(withField(1))).toEqual(
            unknownProperty("provides_attestations"),
        );
        expect(
            validateConfigDocument(
                normalizeDocument({
                    ...v1,
                    $schema: schemaUrl("PresentationConfig", 2),
                }),
            ),
        ).toEqual(unknownProperty("provided_attestations"));
    });
});

describe("PresentationConfig v2 to v3", () => {
    const withValues = (version: number, values: unknown[]) => ({
        $schema: schemaUrl("PresentationConfig", version),
        spec: {
            id: "age",
            dcql_query: {
                credentials: [
                    {
                        id: "pid",
                        format: "dc+sd-jwt",
                        meta: { vct_values: ["urn:eudi:pid:de:1"] },
                        trusted_authorities: [{ type: "etsi_tl", values: [{ trustListId: "pid-issuers" }] }],
                        claims: [{ path: ["age_equal_or_over", "18"], values }],
                    },
                ],
            },
        },
    });

    it("upgrades string claim values unchanged and only once", () => {
        const v2 = withValues(2, ["gold", "platinum"]);
        const result = migrateDocument(v2, validateConfigDocument);

        expect(result.issues).toEqual([]);
        expect(result.migrations).toEqual([
            "presentation-config-v3-typed-claim-values",
            "presentation-config-v4-allowed-origins",
            "presentation-config-v5-registration-certificate",
            "presentation-config-v6-allow-untrusted-issuers",
            "presentation-config-v7-schema-domain",
            "presentation-config-v8-drop-unrequested-claims",
        ]);
        expect(result.document.$schema).toBe(
            schemaUrl("PresentationConfig"),
        );
        expect(result.document.spec).toEqual(v2.spec);
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });

    it("accepts integer and boolean claim values only from v3 on", () => {
        const typed = [true, 18, "18"];
        expect(
            validateConfigDocument(normalizeDocument(withValues(3, typed))),
        ).toEqual([]);
        expect(
            validateConfigDocument(normalizeDocument(withValues(2, typed))),
        ).not.toEqual([]);
    });

    it("stops the upgrade on empty claim values", () => {
        const result = migrateDocument(
            withValues(2, []),
            validateConfigDocument,
        );

        expect(result.migrations).toEqual([]);
        expect(result.document.$schema).toBe(
            schemaUrl("PresentationConfig", 2),
        );
        expect(result.issues).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    severity: "error",
                    path: "/spec/dcql_query/credentials/0/claims/0/values",
                    message: "must NOT have fewer than 1 items",
                }),
            ]),
        );
    });
});

describe("PresentationConfig v3 to v4", () => {
    const spec = {
        id: "age",
        dcql_query: {
            credentials: [
                {
                    id: "pid",
                    format: "dc+sd-jwt",
                    meta: { vct_values: ["urn:eudi:pid:de:1"] },
                    trusted_authorities: [{ type: "etsi_tl", values: [{ trustListId: "pid-issuers" }] }],
                },
            ],
        },
    };
    const withOrigins = (version: number, allowedOrigins: unknown) =>
        normalizeDocument({
            $schema: schemaUrl("PresentationConfig", version),
            spec: { ...spec, allowedOrigins },
        });

    it("upgrades a v3 document unchanged and only once", () => {
        const v3 = { $schema: schemaUrl("PresentationConfig", 3), spec };
        const result = migrateDocument(v3, validateConfigDocument);

        expect(result.issues).toEqual([]);
        expect(result.migrations).toEqual([
            "presentation-config-v4-allowed-origins",
            "presentation-config-v5-registration-certificate",
            "presentation-config-v6-allow-untrusted-issuers",
            "presentation-config-v7-schema-domain",
            "presentation-config-v8-drop-unrequested-claims",
        ]);
        expect(result.document.$schema).toBe(
            schemaUrl("PresentationConfig"),
        );
        expect(result.document.spec).toEqual(spec);
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });

    it("accepts ETSI TS 119 612 Trusted List references only from v4 on", () => {
        const withTrustedList = (version: number) =>
            normalizeDocument({
                $schema: schemaUrl("PresentationConfig", version),
                spec: {
                    ...spec,
                    dcql_query: {
                        credentials: [
                            {
                                ...spec.dcql_query.credentials[0],
                                trusted_authorities: [
                                    {
                                        type: "etsi_tl",
                                        values: [
                                            {
                                                format: "trusted-list",
                                                url: "https://tl.example/lotl.xml",
                                                signingCertificates: ["MIIB"],
                                                schemeTerritories: ["DE"],
                                            },
                                        ],
                                    },
                                ],
                            },
                        ],
                    },
                },
            });

        expect(validateConfigDocument(withTrustedList(4))).toEqual([]);
        expect(validateConfigDocument(withTrustedList(3))).not.toEqual([]);
    });

    it("accepts allowedOrigins only from v4 on", () => {
        expect(
            validateConfigDocument(withOrigins(4, ["https://shop.example"])),
        ).toEqual([]);
        expect(
            validateConfigDocument(withOrigins(3, ["https://shop.example"])),
        ).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    message: "Unknown property: allowedOrigins",
                }),
            ]),
        );
    });

    it.each([
        "https://shop.example/checkout",
        "https://shop.example/",
        "https://Shop.example",
        "https://shop.example:443",
        "http://shop.example:80",
        "shop.example",
    ])("refuses the allowed origin %s", (origin) => {
        expect(validateConfigDocument(withOrigins(4, [origin]))).not.toEqual(
            [],
        );
    });
});

describe("TrustList v1 to v2", () => {
    const entity = (info: Record<string, unknown>) => ({
        type: "internal",
        issuerKeyChainId: "issuer",
        revocationKeyChainId: "status",
        info: { name: "Example", ...info },
    });
    const document = (version: number, info: Record<string, unknown>) =>
        normalizeDocument({
            $schema: schemaUrl("TrustList", version),
            spec: { id: "eaa-providers", entities: [entity(info)] },
        });
    const address = {
        contactUri: "info@example.com",
        website: "https://example.com/",
    };
    const issues = (result: ReturnType<typeof migrateDocument>) =>
        result.issues.map(({ severity, code, path }) => ({
            severity,
            code,
            path,
        }));
    const websiteMissing = (index = 0) => ({
        severity: "required-input",
        code: "TRUST_LIST_WEBSITE_MISSING",
        path: `/spec/entities/${index}/info/website`,
    });

    it("asks for a web site, which v1 cannot carry, for every entity", () => {
        const result = migrateDocument(
            normalizeDocument({
                $schema: schemaUrl("TrustList", 1),
                spec: {
                    id: "eaa-providers",
                    entities: [
                        entity({ contactUri: "info@example.com" }),
                        entity({ contactUri: "mailto:info@example.com" }),
                    ],
                },
            }),
            validateConfigDocument,
        );

        expect(issues(result)).toEqual([websiteMissing(0), websiteMissing(1)]);
        expect(result.migrations).toEqual([]);
        expect(result.document.$schema).toBe(schemaUrl("TrustList", 1));
        expect(result.issues[0].message).toContain(schemaUrl("TrustList", 3));
    });

    it("asks for the e-mail address an entity lacks", () => {
        const result = migrateDocument(document(1, {}), validateConfigDocument);

        expect(issues(result)).toEqual([
            {
                severity: "required-input",
                code: "TRUST_LIST_CONTACT_URI_MISSING",
                path: "/spec/entities/0/info/contactUri",
            },
            websiteMissing(),
        ]);
    });

    it("names an e-mail address it cannot publish", () => {
        const result = migrateDocument(
            document(1, { contactUri: "https://example.com/contact" }),
            validateConfigDocument,
        );

        expect(issues(result)).toEqual([
            {
                severity: "required-input",
                code: "TRUST_LIST_CONTACT_URI_INVALID",
                path: "/spec/entities/0/info/contactUri",
            },
            websiteMissing(),
        ]);
    });

    it("names the codes to write for a lower-case country, GB and an upper-case lang", () => {
        const result = migrateDocument(
            normalizeDocument({
                $schema: schemaUrl("TrustList", 1),
                spec: {
                    id: "eaa-providers",
                    entities: [
                        entity({
                            contactUri: address.contactUri,
                            lang: "DE-AT",
                            country: " de",
                        }),
                        entity({ contactUri: address.contactUri, country: "gb" }),
                        entity({ contactUri: address.contactUri, country: "DE" }),
                    ],
                },
            }),
            validateConfigDocument,
        );

        expect(issues(result)).toEqual([
            {
                severity: "required-input",
                code: "TRUST_LIST_COUNTRY_INVALID",
                path: "/spec/entities/0/info/country",
            },
            {
                severity: "required-input",
                code: "TRUST_LIST_LANGUAGE_INVALID",
                path: "/spec/entities/0/info/lang",
            },
            websiteMissing(0),
            {
                severity: "required-input",
                code: "TRUST_LIST_COUNTRY_INVALID",
                path: "/spec/entities/1/info/country",
            },
            websiteMissing(1),
            websiteMissing(2),
        ]);
        expect(result.issues.map(({ message }) => message)).toEqual(
            expect.arrayContaining([
                expect.stringMatching(/^Write "DE" instead of " de"\./),
                expect.stringMatching(/^Write "de-at" instead of "DE-AT"\./),
                expect.stringMatching(/^Write "UK" instead of "gb"\./),
            ]),
        );
    });

    it("stops at values it cannot fix", () => {
        const result = migrateDocument(
            document(1, {
                contactUri: address.contactUri,
                country: "Germany",
                lang: "en_US",
                uri: "example.com",
            }),
            validateConfigDocument,
        );

        expect(issues(result)).toEqual([
            {
                severity: "required-input",
                code: "TRUST_LIST_COUNTRY_INVALID",
                path: "/spec/entities/0/info/country",
            },
            {
                severity: "required-input",
                code: "TRUST_LIST_LANGUAGE_INVALID",
                path: "/spec/entities/0/info/lang",
            },
            {
                severity: "required-input",
                code: "TRUST_LIST_URI_INVALID",
                path: "/spec/entities/0/info/uri",
            },
            websiteMissing(),
        ]);
        expect(result.document.$schema).toBe(schemaUrl("TrustList", 1));
    });

    it("stops at a two-letter code that is no ISO 3166-1 code", () => {
        // 9.x published any two characters; a non-string fails v1 itself.
        const result = migrateDocument(
            document(1, { contactUri: address.contactUri, country: "xx" }),
            validateConfigDocument,
        );

        expect(issues(result)).toEqual([
            {
                severity: "required-input",
                code: "TRUST_LIST_COUNTRY_INVALID",
                path: "/spec/entities/0/info/country",
            },
            websiteMissing(),
        ]);
    });

    it("accepts conforming v2 files without migrating them", () => {
        const v2 = document(2, {
            ...address,
            lang: "de-at",
            country: "DE",
            uri: "https://example.com/about",
            phone: "tel:+49-30-1234567",
        });

        expect(validateConfigDocument(v2)).toEqual([]);
        // Up to v3, which asks for the scheme information only.
        const result = migrateDocument(v2, validateConfigDocument);
        expect(result.migrations).toEqual([]);
        expect(issues(result)).toEqual([
            {
                severity: "required-input",
                code: "TRUST_LIST_SCHEME_MISSING",
                path: "/spec/scheme",
            },
        ]);
        expect(
            migrateDocument(v2, validateConfigDocument, undefined, 2),
        ).toMatchObject({ migrations: [], issues: [] });
        expect(
            validateConfigDocument(
                document(2, { ...address, contactUri: "mailto:info@example.com" }),
            ),
        ).toEqual([]);
    });

    it("refuses lower-case codes and names in v2 files", () => {
        expect(
            validateConfigDocument(document(2, { ...address, country: "EL" })),
        ).toEqual([]);
        for (const country of ["de", "Germany", "GB", "12"]) {
            expect(
                validateConfigDocument(document(2, { ...address, country })),
            ).not.toEqual([]);
        }
    });

    it.each([
        { website: address.website },
        { contactUri: address.contactUri },
        { ...address, contactUri: "not an address" },
        { ...address, contactUri: "https://example.com/contact" },
        { ...address, website: "ftp://example.com/" },
        { ...address, website: "example.com" },
        { ...address, phone: "0301234567" },
    ])("refuses the v2 electronic address %j", (info) => {
        expect(validateConfigDocument(document(2, info))).not.toEqual([]);
    });
});

describe("TrustList v2 to v3", () => {
    const info = {
        name: "Example",
        contactUri: "info@example.com",
        website: "https://example.com/",
    };
    const entity = (extra: Record<string, unknown> = {}) => ({
        type: "internal",
        issuerKeyChainId: "issuer",
        revocationKeyChainId: "status",
        info,
        ...extra,
    });
    const v2 = (entities: unknown[]) =>
        normalizeDocument({
            $schema: schemaUrl("TrustList", 2),
            spec: { id: "list", entities },
        });
    const scheme = {
        name: "Example EAA providers",
        operatorAddress: {
            streetAddress: "Example Street 1",
            country: "DE",
            contactUri: "info@example.com",
            website: "https://example.com/",
        },
        policyUri: "https://example.com/policy",
    };
    const codes = (result: ReturnType<typeof migrateDocument>) =>
        result.issues.map(({ severity, code, path }) => ({
            severity,
            code,
            path,
        }));
    const migrate = (entities: unknown[]) =>
        migrateDocument(v2(entities), validateConfigDocument);

    it("asks for the scheme of an attestation provider list and keeps the v2 file", () => {
        const result = migrate([
            entity(),
            entity({ providerType: "attestation-provider" }),
        ]);

        expect(codes(result)).toEqual([
            {
                severity: "required-input",
                code: "TRUST_LIST_SCHEME_MISSING",
                path: "/spec/scheme",
            },
        ]);
        expect(result.migrations).toEqual([]);
        expect(result.document.$schema).toBe(schemaUrl("TrustList", 2));
        expect(result.issues[0].message).toContain(schemaUrl("TrustList", 3));
    });

    it("asks for the Annex E fields of a wallet provider list", () => {
        const result = migrate([entity({ providerType: "wallet-provider" })]);

        expect(codes(result)).toEqual([
            {
                severity: "required-input",
                code: "TRUST_LIST_SCHEME_MISSING",
                path: "/spec/scheme",
            },
            {
                severity: "required-input",
                code: "TRUST_LIST_WALLET_SOLUTION_MISSING",
                path: "/spec/entities/0/walletSolution",
            },
            {
                severity: "required-input",
                code: "TRUST_LIST_ENTITY_MEMBER_STATE_MISSING",
                path: "/spec/entities/0/info/memberState",
            },
            {
                severity: "required-input",
                code: "TRUST_LIST_ENTITY_COUNTRY_MISSING",
                path: "/spec/entities/0/info/country",
            },
            {
                severity: "required-input",
                code: "TRUST_LIST_ENTITY_PHONE_MISSING",
                path: "/spec/entities/0/info/phone",
            },
            {
                severity: "required-input",
                code: "TRUST_LIST_ENTITY_STREET_ADDRESS_MISSING",
                path: "/spec/entities/0/info/streetAddress",
            },
            {
                severity: "required-input",
                code: "TRUST_LIST_ENTITY_URI_MISSING",
                path: "/spec/entities/0/info/uri",
            },
        ]);
    });

    it("stops at a list that mixes wallet and attestation providers", () => {
        const result = migrate([
            entity({ providerType: "wallet-provider" }),
            entity(),
        ]);

        expect(codes(result)).toEqual([
            {
                severity: "required-input",
                code: "TRUST_LIST_PROFILE_MIXED",
                path: "/spec/entities",
            },
            {
                severity: "required-input",
                code: "TRUST_LIST_SCHEME_MISSING",
                path: "/spec/scheme",
            },
        ]);
    });

    it("accepts v3 files with a profile, scheme and wallet solution, and leaves them as they are", () => {
        const v3 = normalizeDocument({
            $schema: schemaUrl("TrustList", 3),
            spec: {
                id: "list",
                profile: "wallet-providers",
                scheme: {
                    ...scheme,
                    informationUri: "https://example.com/scheme",
                },
                entities: [
                    entity({
                        info: {
                            ...info,
                            country: "DE",
                            phone: "+49-30-1234567",
                            uri: "https://example.com/terms",
                            streetAddress: "Example Street 1",
                            tradeName: "VATDE-123456789",
                            memberState: "DE",
                        },
                        walletSolution: {
                            name: "Example Wallet",
                            uniqueIdentifier: "urn:example:wallet:1",
                        },
                    }),
                ],
            },
        });

        expect(validateConfigDocument(v3)).toEqual([]);
        expect(migrateDocument(v3, validateConfigDocument)).toMatchObject({
            document: { spec: v3.spec },
            migrations: ["trust-list-v4-schema-domain"],
            issues: [],
        });
    });

    it.each([
        { providerType: "wallet-provider" },
        { walletSolution: { name: "x" } },
    ])("refuses the v3 entity field %j", (extra) => {
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("TrustList", 3),
                    spec: { id: "list", scheme, entities: [entity(extra)] },
                }),
            ),
        ).not.toEqual([]);
    });

    it("refuses a v3 file without scheme", () => {
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("TrustList", 3),
                    spec: { id: "list", entities: [entity()] },
                }),
            ),
        ).not.toEqual([]);
    });
});

describe("retiredConfigIssue", () => {
    it("reports a registrar configuration and ignores names of Object.prototype members", () => {
        expect(
            retiredConfigIssue({
                $schema: "https://eudiplo.dev/schemas/v2/RegistrarConfigFile.schema.json",
            })?.code,
        ).toBe("REGISTRAR_CONFIG_REMOVED");
        for (const name of ["constructor", "valueOf", "toString", "hasOwnProperty"]) {
            expect(
                retiredConfigIssue({
                    $schema: `https://eudiplo.dev/schemas/v1/${name}.schema.json`,
                }),
            ).toBeUndefined();
        }
    });
});

describe("IssuanceConfig v6 to v7", () => {
    const servers = [{ id: "issuer", type: "built-in" }];
    const v6 = (registrationCertificate: Record<string, unknown>) => ({
        $schema: schemaUrl("IssuanceConfig", 6),
        spec: { authorizationServers: servers, registrationCertificate },
    });

    it("drops mode and renewal and keeps an imported certificate", () => {
        const result = migrateDocument(
            v6({
                enabled: true,
                mode: "import",
                jwt: "a.b.c",
                renewal: "manual",
                supportUri: "https://issuer.example/support",
            }),
            validateConfigDocument,
        );

        expect(result.migrations).toEqual([
            "issuance-config-v7-registration-certificate-import-only",
            "issuance-config-v8-signed-metadata",
            "issuance-config-v9-authentic-sources",
            "issuance-config-v10-refresh-token-claims",
            "issuance-config-v11-wallet-initiated",
            "issuance-config-v12-schema-domain",
        ]);
        expect(result.issues).toEqual([]);
        expect(result.document.spec.registrationCertificate).toEqual({
            enabled: true,
            jwt: "a.b.c",
            supportUri: "https://issuer.example/support",
        });
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });

    it.each([
        ["generate mode", { enabled: true, mode: "generate" }],
        ["the default mode", { enabled: true, privacyPolicy: "https://p" }],
        ["generate mode with renewal", { enabled: true, renewal: "manual" }],
    ])("warns that a certificate in %s is no longer generated", (_, settings) => {
        const result = migrateDocument(v6(settings), validateConfigDocument);

        expect(result.issues).toEqual([
            expect.objectContaining({
                severity: "warning",
                code: "ISSUER_REGISTRATION_CERTIFICATE_NOT_GENERATED",
                path: "/spec/registrationCertificate",
            }),
        ]);
        expect(result.document.spec.registrationCertificate).not.toHaveProperty(
            "mode",
        );
        expect(result.document.spec.registrationCertificate).not.toHaveProperty(
            "renewal",
        );
    });

    it.each([
        ["generate mode", { enabled: true, mode: "generate", jwt: "a.b.c" }],
        ["the default mode", { enabled: true, jwt: "a.b.c" }],
    ])(
        "drops a JWT that %s did not serve, so the issuer metadata does not start to carry it",
        (_, settings) => {
            const result = migrateDocument(v6(settings), validateConfigDocument);

            expect(result.document.spec.registrationCertificate).toEqual({
                enabled: true,
            });
            expect(result.issues.map(({ code }) => code)).toEqual([
                "ISSUER_REGISTRATION_CERTIFICATE_JWT_DROPPED",
                "ISSUER_REGISTRATION_CERTIFICATE_NOT_GENERATED",
            ]);
        },
    );

    it("does not warn for a disabled certificate", () => {
        const result = migrateDocument(
            v6({ enabled: false, mode: "generate" }),
            validateConfigDocument,
        );
        expect(result.issues).toEqual([]);
        expect(result.document.spec.registrationCertificate).toEqual({
            enabled: false,
        });
    });

    it("accepts mode and renewal only before v7", () => {
        const spec = {
            authorizationServers: servers,
            registrationCertificate: { enabled: true, mode: "import", jwt: "a" },
        };
        expect(
            validateConfigDocument(
                normalizeDocument({ $schema: schemaUrl("IssuanceConfig", 6), spec }),
            ),
        ).toEqual([]);
        expect(
            validateConfigDocument(
                normalizeDocument({ $schema: schemaUrl("IssuanceConfig", 7), spec }),
            ),
        ).toContainEqual(
            expect.objectContaining({
                code: "CONFIG_SCHEMA_VALIDATION_FAILED",
                message: "Unknown property: mode",
            }),
        );
    });
});

describe("IssuanceConfig v7 to v8", () => {
    const authorizationServers = [{ id: "issuer", type: "built-in" }];

    it("accepts signedMetadata only from v8 on", () => {
        const spec = {
            authorizationServers,
            signedMetadata: { keyChainId: "issuer-access", lifetimeSeconds: 600 },
        };
        expect(
            validateConfigDocument(
                normalizeDocument({ $schema: schemaUrl("IssuanceConfig", 8), spec }),
            ),
        ).toEqual([]);
        expect(
            validateConfigDocument(
                normalizeDocument({ $schema: schemaUrl("IssuanceConfig", 7), spec }),
            ).map((issue) => issue.message),
        ).toContain("Unknown property: signedMetadata");
    });

    it("accepts turning signing off or a lifetime alone, and refuses a lifetime under a minute", () => {
        const validate = (signedMetadata: unknown) =>
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("IssuanceConfig", 8),
                    spec: { authorizationServers, signedMetadata },
                }),
            );
        for (const signedMetadata of [
            {},
            { enabled: false },
            { lifetimeSeconds: 600 },
            { lifetimeSeconds: 31536000 },
            null,
        ]) {
            expect(validate(signedMetadata)).toEqual([]);
        }
        for (const signedMetadata of [
            { keyChainId: "k", lifetimeSeconds: 59 },
            { lifetimeSeconds: 31536001 },
            { keyChainId: "" },
            { signed: true },
        ]) {
            expect(validate(signedMetadata)).not.toEqual([]);
        }
    });

    it("upgrades a v7 file unchanged, once", () => {
        const v7 = {
            $schema: schemaUrl("IssuanceConfig", 7),
            metadata: { generation: 3 },
            spec: { authorizationServers, offerLifetimeSeconds: 600 },
        };
        const result = migrateDocument(v7, validateConfigDocument);

        expect(result.migrations).toEqual(["issuance-config-v8-signed-metadata",
            "issuance-config-v9-authentic-sources",
            "issuance-config-v10-refresh-token-claims",
            "issuance-config-v11-wallet-initiated",
            "issuance-config-v12-schema-domain"]);
        expect(result.issues).toEqual([]);
        expect(result.document.spec).toEqual(v7.spec);
        expect(result.document.metadata).toEqual(v7.metadata);
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });
});

describe("PresentationConfig v4 to v5", () => {
    const dcql_query = {
        credentials: [
            {
                id: "pid",
                format: "dc+sd-jwt",
                meta: { vct_values: ["urn:eudi:pid:de:1"] },
                trusted_authorities: [{ type: "etsi_tl", values: [{ trustListId: "pid-issuers" }] }],
            },
        ],
    };
    const purpose = [
        { lang: "de", content: "Altersprüfung" },
        { lang: "en", content: "Age check" },
    ];
    const v4 = (fields: Record<string, unknown>) => ({
        $schema: schemaUrl("PresentationConfig", 4),
        spec: { id: "age", dcql_query, ...fields },
    });
    const upgrade = (fields: Record<string, unknown>) =>
        migrateDocument(v4(fields), validateConfigDocument);

    it("keeps the JWT and moves purpose and privacy policy out of body", () => {
        const result = upgrade({
            registration_cert: {
                jwt: "a.b.c",
                body: {
                    purpose,
                    privacy_policy: "https://verifier.example/privacy",
                },
            },
        });

        expect(result.migrations).toEqual([
            "presentation-config-v5-registration-certificate",
            "presentation-config-v6-allow-untrusted-issuers",
            "presentation-config-v7-schema-domain",
            "presentation-config-v8-drop-unrequested-claims",
        ]);
        expect(result.issues).toEqual([]);
        expect(result.document.spec.registration_cert).toEqual({
            jwt: "a.b.c",
            purpose,
            privacy_policy: "https://verifier.example/privacy",
        });
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });

    it("drops the registrar-only fields with a warning each", () => {
        const result = upgrade({
            registration_cert: {
                id: "cert-1",
                body: {
                    purpose,
                    support_uri: "https://verifier.example/support",
                    intermediary: "https://intermediary.example",
                    credentials: [{ format: "dc+sd-jwt" }],
                    provides_attestations: ["urn:eudi:pid:de:1"],
                },
            },
        });

        expect(result.document.spec.registration_cert).toEqual({ purpose });
        expect(result.issues.map((issue) => [issue.code, issue.path])).toEqual([
            ["REGISTRATION_CERT_FIELD_REMOVED", "/spec/registration_cert/id"],
            [
                "REGISTRATION_CERT_FIELD_REMOVED",
                "/spec/registration_cert/body/support_uri",
            ],
            [
                "REGISTRATION_CERT_FIELD_REMOVED",
                "/spec/registration_cert/body/intermediary",
            ],
            [
                "REGISTRATION_CERT_FIELD_REMOVED",
                "/spec/registration_cert/body/credentials",
            ],
            [
                "REGISTRATION_CERT_FIELD_REMOVED",
                "/spec/registration_cert/body/provides_attestations",
            ],
            ["REGISTRATION_CERT_NOT_REQUESTED", "/spec/registration_cert"],
        ]);
        expect(result.issues.every((issue) => issue.severity === "warning")).toBe(
            true,
        );
    });

    it("removes a registration_cert that is left empty", () => {
        const result = upgrade({ registration_cert: { id: "cert-1" } });
        expect(result.document.spec).not.toHaveProperty("registration_cert");
        expect(result.issues.map((issue) => issue.code)).toEqual([
            "REGISTRATION_CERT_FIELD_REMOVED",
            "REGISTRATION_CERT_NOT_REQUESTED",
        ]);
    });

    it("keeps a null registration_cert", () => {
        const result = upgrade({ registration_cert: null });
        expect(result.issues).toEqual([]);
        expect(result.document.spec.registration_cert).toBeNull();
    });

    it("drops empty values and incomplete purposes, which v5 refuses", () => {
        const result = upgrade({
            registration_cert: {
                jwt: "",
                body: {
                    privacy_policy: " ",
                    purpose: [{ lang: "en", content: "" }, ...purpose],
                },
            },
        });
        expect(result.document.spec.registration_cert).toEqual({ purpose });
        expect(result.issues.map((issue) => issue.code)).toEqual([
            "REGISTRATION_CERT_PURPOSE_INCOMPLETE",
            "REGISTRATION_CERT_NOT_REQUESTED",
        ]);
    });

    it("maps the flat form fields when no registration_cert is set", () => {
        const result = upgrade({
            registrationCertImportJwt: "a.b.c",
            registrationCertImportId: "cert-1",
            registrationCertBodyPrivacyPolicy: "https://verifier.example/privacy",
            registrationCertBodySupportUri: "https://verifier.example/support",
            registrationCertBodyIntermediary: "",
            registrationCertBodyPurpose: purpose,
        });

        expect(result.document.spec).toEqual({
            id: "age",
            dcql_query,
            registration_cert: {
                jwt: "a.b.c",
                purpose,
                privacy_policy: "https://verifier.example/privacy",
            },
        });
        expect(result.issues.map((issue) => [issue.code, issue.path])).toEqual([
            ["REGISTRATION_CERT_FIELD_REMOVED", "/spec/registrationCertImportId"],
            [
                "REGISTRATION_CERT_FIELD_REMOVED",
                "/spec/registrationCertBodySupportUri",
            ],
        ]);
    });

    it("drops the flat form fields next to a registration_cert, which took precedence", () => {
        const result = upgrade({
            registration_cert: { jwt: "a.b.c" },
            registrationCertImportJwt: "x.y.z",
            registrationCertBodyPurpose: purpose,
        });
        expect(result.issues).toEqual([]);
        expect(result.document.spec).toEqual({
            id: "age",
            dcql_query,
            registration_cert: { jwt: "a.b.c" },
        });
    });

    it("accepts purpose and privacy_policy only from v5 on", () => {
        const spec = {
            id: "age",
            dcql_query,
            registration_cert: { purpose, privacy_policy: "https://p" },
        };
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("PresentationConfig", 5),
                    spec,
                }),
            ),
        ).toEqual([]);
        expect(
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("PresentationConfig", 4),
                    spec,
                }),
            ).length,
        ).toBeGreaterThan(0);
    });
});

describe("retired resource kinds", () => {
    const registrar = {
        $schema: "https://eudiplo.dev/schemas/v1/RegistrarConfigFile.schema.json",
        spec: { registrarUrl: "https://registrar.example" },
    };

    it("reports a registrar configuration as skipped", () => {
        const issue = retiredConfigIssue(registrar, "registrar.json");
        expect(issue).toEqual(
            expect.objectContaining({
                severity: "warning",
                code: "REGISTRAR_CONFIG_REMOVED",
            }),
        );
        expect(issue?.message).toMatch(/^registrar\.json is skipped/);
        expect(isRetiredConfigIssue(issue!)).toBe(true);
    });

    it("reports nothing for current kinds or unknown input", () => {
        expect(
            retiredConfigIssue({ $schema: schemaUrl("Tenant"), spec: {} }),
        ).toBeUndefined();
        expect(retiredConfigIssue("registrar.json")).toBeUndefined();
        expect(retiredConfigIssue({ spec: {} })).toBeUndefined();
    });

    it("no longer reads a registrar configuration as a document", () => {
        expect(() => normalizeDocument(registrar)).toThrow(
            "Unknown configuration schema",
        );
        expect(CONFIG_RESOURCE_KINDS).not.toContain("RegistrarConfig");
    });

    it("names registrar.json as a retired tenant folder file", () => {
        expect(RETIRED_TENANT_FOLDER_FILES).toEqual([
            {
                file: "registrar.json",
                issue: expect.objectContaining({
                    code: "REGISTRAR_CONFIG_REMOVED",
                }),
            },
        ]);
    });
});

describe("PresentationConfig v5 to v6", () => {
    const untrusted = {
        id: "pid",
        format: "dc+sd-jwt",
        meta: { vct_values: ["urn:eudi:pid:de:1"] },
    };
    const trusted = {
        ...untrusted,
        id: "mdl",
        trusted_authorities: [
            { type: "etsi_tl", values: [{ trustListId: "pid-issuers" }] },
        ],
    };
    const v5 = (spec: Record<string, unknown>) => ({
        $schema: schemaUrl("PresentationConfig", 5),
        spec: { id: "age", ...spec },
    });

    it("upgrades a document whose queries name trusted authorities unchanged and only once", () => {
        const document = v5({ dcql_query: { credentials: [trusted] } });
        const result = migrateDocument(document, validateConfigDocument);

        expect(result.migrations).toEqual([
            "presentation-config-v6-allow-untrusted-issuers",
            "presentation-config-v7-schema-domain",
            "presentation-config-v8-drop-unrequested-claims",
        ]);
        expect(result.issues).toEqual([]);
        expect(result.document.$schema).toBe(schemaUrl("PresentationConfig"));
        expect(result.document.spec).toEqual(document.spec);
        expect(
            migrateDocument(result.document, validateConfigDocument).migrations,
        ).toEqual([]);
    });

    it("asks for a decision about queries without trusted authorities and does not opt in", () => {
        const result = migrateDocument(
            v5({ dcql_query: { credentials: [untrusted, trusted] } }),
            validateConfigDocument,
        );

        expect(result.document.spec).not.toHaveProperty(
            "allowUntrustedIssuers",
        );
        expect(result.issues).toEqual([
            expect.objectContaining({
                severity: "required-input",
                code: "TRUSTED_AUTHORITY_REQUIRED",
                path: "/spec/dcql_query/credentials",
                message: expect.stringContaining(
                    "Credential queries without trusted_authorities: pid.",
                ),
            }),
        ]);
    });

    it("accepts allowUntrustedIssuers only from v6 on", () => {
        const spec = {
            id: "age",
            allowUntrustedIssuers: true,
            dcql_query: { credentials: [untrusted] },
        };
        const errors = (version: number) =>
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("PresentationConfig", version),
                    spec,
                }),
            );
        expect(errors(5)).not.toEqual([]);
        expect(errors(6)).toEqual([]);
    });

    it("reads a bare file with allowUntrustedIssuers as v6", () => {
        expect(
            bareFileVersion("PresentationConfig", {
                id: "age",
                allowUntrustedIssuers: false,
            }),
        ).toBe(6);
    });

    it("accepts allowOverasking only from v6 on", () => {
        const spec = {
            id: "age",
            allowOverasking: true,
            dcql_query: { credentials: [trusted] },
        };
        const errors = (version: number) =>
            validateConfigDocument(
                normalizeDocument({
                    $schema: schemaUrl("PresentationConfig", version),
                    spec,
                }),
            );
        expect(errors(5)).not.toEqual([]);
        expect(errors(6)).toEqual([]);
    });

    it("upgrades a v5 document with a registration certificate without setting allowOverasking", () => {
        const document = v5({
            dcql_query: { credentials: [trusted] },
            registration_cert: { jwt: "e30.e30." },
        });
        const result = migrateDocument(document, validateConfigDocument);

        expect(result.issues).toEqual([]);
        expect(result.document.spec).toEqual(document.spec);
        expect(result.document.spec).not.toHaveProperty("allowOverasking");
    });

    it("accepts dropUnrequestedClaims only from v8 on and upgrades a v7 document unchanged", () => {
        const document = (version: number, extra = {}) =>
            normalizeDocument({
                $schema: schemaUrl("PresentationConfig", version),
                spec: {
                    id: "age",
                    dcql_query: { credentials: [trusted] },
                    ...extra,
                },
            });
        const optIn = { dropUnrequestedClaims: true };
        expect(validateConfigDocument(document(7, optIn))).not.toEqual([]);
        expect(validateConfigDocument(document(8, optIn))).toEqual([]);

        const v7 = document(7);
        const upgraded = migrateDocument(v7, validateConfigDocument);
        expect(upgraded.issues).toEqual([]);
        expect(upgraded.document.spec).toEqual(v7.spec);
        const again = migrateDocument(
            upgraded.document,
            validateConfigDocument,
        );
        expect(again.document).toEqual(upgraded.document);
    });

    it("reads a bare file with dropUnrequestedClaims as v8", () => {
        expect(
            bareFileVersion("PresentationConfig", {
                id: "age",
                allowOverasking: true,
                dropUnrequestedClaims: false,
            }),
        ).toBe(8);
    });

    it("reads a bare file with allowOverasking as v6", () => {
        expect(
            bareFileVersion("PresentationConfig", {
                id: "age",
                allowOverasking: false,
            }),
        ).toBe(6);
    });
});
