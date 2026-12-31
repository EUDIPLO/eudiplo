import { createHash } from "node:crypto";
import {
    access,
    mkdir,
    mkdtemp,
    readFile,
    rm,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/runtime.js";
import type { CommandContext } from "../src/types.js";

const folders: string[] = [];
afterEach(async () => {
    await Promise.all(
        folders
            .splice(0)
            .map((folder) => rm(folder, { recursive: true, force: true })),
    );
});
async function setup() {
    const cwd = await mkdtemp(join(tmpdir(), "eudiplo-upgrade-"));
    folders.push(cwd);
    const output = { stdout: "", stderr: "" };
    const context: CommandContext = {
        cwd,
        installationMethod: "npm",
        env: {},
        stdout: {
            write: (text) => {
                output.stdout += String(text);
                return true;
            },
        },
        stderr: {
            write: (text) => {
                output.stderr += String(text);
                return true;
            },
        },
        fetch: vi.fn(() => {
            throw new Error("Upgrade must remain offline");
        }),
    };
    return { cwd, context, output };
}
const legacy = {
    $schema: schemaUrl("Tenant"),
    metadata: { generation: 4 },
    spec: { name: "Example" },
};
const hash = (value: string | Uint8Array) =>
    createHash("sha256").update(value).digest("hex");
function bundle() {
    return {
        manifest: {
            format: "eudiplo.config-bundle",
            formatVersion: 1,
            tenant: "test",
            resources: [
                {
                    kind: "Tenant",
                    id: "tenant",
                    $schema: legacy.$schema,
                    path: "info.json",
                    sha256: hash(JSON.stringify(legacy)),
                },
            ],
            assets: [],
        },
        documents: [legacy],
        assets: [],
    };
}
describe("config upgrade", () => {
    it("keeps canonical documents unchanged offline", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "tenant.json");
        await writeFile(source, JSON.stringify(legacy));
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        expect(
            JSON.parse(await readFile(`${source}.upgraded.json`, "utf8")),
        ).toEqual({
            $schema: schemaUrl("Tenant"),
            metadata: { generation: legacy.metadata.generation },
            spec: legacy.spec,
        });
        expect(JSON.parse(await readFile(source, "utf8"))).toEqual(legacy);
        expect(context.fetch).not.toHaveBeenCalled();
    });
    it("checks the values of a file, not its escaped form, against the schema", async () => {
        const { cwd, context, output } = await setup();
        // 1000 characters as a value, the maximum; 1001 as the file writes it.
        const description = `${"x".repeat(989)}$\${VARIABLE}`;
        const anchor = (text: string) => ({
            $schema: schemaUrl("FederationTrustAnchor"),
            metadata: { generation: 1 },
            spec: {
                id: "anchor",
                entityId: "https://anchor.example",
                description: text,
                jwks: { keys: [{ kty: "EC", kid: "anchor-key" }] },
            },
        });
        const source = join(cwd, "anchor.json");
        const document = anchor(description);
        await writeFile(source, JSON.stringify(document));

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        expect(output.stderr).not.toContain("description");
        // The file keeps its escaped form.
        expect(
            JSON.parse(await readFile(`${source}.upgraded.json`, "utf8")),
        ).toEqual(document);

        // One character more is still refused.
        const tooLong = join(cwd, "too-long.json");
        await writeFile(tooLong, JSON.stringify(anchor(`x${description}`)));
        expect(await runCli(["config", "upgrade", tooLong], context)).toBe(1);
        expect(output.stderr).toContain("description");
    });
    it("preserves canonical singleton manifest IDs", async () => {
        const { cwd, context } = await setup();
        const input = bundle();
        const source = join(cwd, "bundle.json");
        await writeFile(source, JSON.stringify(input));
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const output = JSON.parse(
            await readFile(`${source}.upgraded.json`, "utf8"),
        );
        expect(output.manifest.resources[0].id).toBe("tenant");
        expect(output.documents[0].metadata).toEqual({ generation: 4 });
    });
    it("writes nothing for dry-run or invalid input", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "tenant.json");
        await writeFile(source, JSON.stringify(legacy));
        expect(
            await runCli(["config", "upgrade", source, "--dry-run"], context),
        ).toBe(0);
        await expect(access(`${source}.upgraded.json`)).rejects.toThrow();
        await writeFile(
            source,
            JSON.stringify({ ...legacy, spec: { name: 123 } }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        await expect(access(`${source}.upgraded.json`)).rejects.toThrow();
    });
    it("upgrades JSON bundle identifiers and checksums together", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "bundle.json");
        await writeFile(source, JSON.stringify(bundle()));
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const result = JSON.parse(
            await readFile(`${source}.upgraded.json`, "utf8"),
        );
        expect(result.manifest.formatVersion).toBe(2);
        expect(result.manifest.resources[0].$schema).toBe(schemaUrl("Tenant"));
        expect(result.manifest.resources[0].apiVersion).toBeUndefined();
        expect(result.manifest.resources[0].sha256).toBe(
            hash(JSON.stringify(result.documents[0])),
        );
    });
    it("upgrades ZIP bundles and preserves assets", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "bundle.zip");
        await writeFile(
            source,
            zipSync({
                "manifest.json": strToU8(
                    JSON.stringify({
                        ...bundle().manifest,
                        assets: [
                            {
                                path: "images/logo.png",
                                sha256: hash("image"),
                                contentType: "image/png",
                            },
                        ],
                    }),
                ),
                "info.json": strToU8(JSON.stringify(legacy)),
                "images/logo.png": strToU8("image"),
            }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const result = unzipSync(await readFile(`${source}.upgraded.zip`));
        const manifest = JSON.parse(strFromU8(result["manifest.json"]));
        expect(manifest.formatVersion).toBe(2);
        expect(manifest.resources[0].sha256).toBe(hash(result["info.json"]));
        expect(JSON.parse(strFromU8(result["info.json"])).$schema).toBe(
            schemaUrl("Tenant"),
        );
        expect(strFromU8(result["images/logo.png"])).toBe("image");
    });
    it("refuses corrupt bundle checksums", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "bundle.json");
        const input = bundle();
        input.manifest.resources[0].sha256 = "invalid";
        await writeFile(source, JSON.stringify(input));
        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        await expect(access(`${source}.upgraded.json`)).rejects.toThrow();
    });
    it("checks and upgrades tenant folders without changing sources or dropping assets", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "tenant-folder");
        await mkdir(join(source, "images"), { recursive: true });
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({ name: "Example" }),
        );
        await writeFile(join(source, "images", "logo.png"), "image");
        expect(
            await runCli(
                ["config", "upgrade", source, "--check", "--diff"],
                context,
            ),
        ).toBe(1);
        expect(output.stdout).toContain("1 require upgrading");
        await expect(access(`${source}.upgraded`)).rejects.toThrow();
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const result = JSON.parse(
            await readFile(join(`${source}.upgraded`, "info.json"), "utf8"),
        );
        expect(result).toMatchObject({
            $schema: schemaUrl("Tenant"),
            spec: { name: "Example" },
        });
        expect(
            await readFile(
                join(`${source}.upgraded`, "images", "logo.png"),
                "utf8",
            ),
        ).toBe("image");
        expect(
            await runCli(
                ["config", "upgrade", `${source}.upgraded`, "--check"],
                context,
            ),
        ).toBe(0);
        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        expect(
            JSON.parse(await readFile(join(source, "info.json"), "utf8")),
        ).toEqual({ name: "Example" });
    });
    it("upgrades a v1 client file to v5, keeping roles that need no addition", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "client-folder");
        await mkdir(join(source, "clients"), { recursive: true });
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: "Example" },
            }),
        );
        const spec = { clientId: "shop-backend", roles: ["issuance:offer"] };
        await writeFile(
            join(source, "clients", "shop-backend.json"),
            JSON.stringify({ $schema: schemaUrl("Client", 1), spec }),
        );

        expect(
            await runCli(["config", "upgrade", source, "--check"], context),
        ).toBe(1);
        expect(output.stdout).toContain(
            "clients/shop-backend.json: upgrade required",
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const result = JSON.parse(
            await readFile(
                join(`${source}.upgraded`, "clients", "shop-backend.json"),
                "utf8",
            ),
        );
        expect(result.$schema).toBe(
            "https://eudiplo.com/schemas/v6/ClientConfigFile.schema.json",
        );
        expect(result.spec).toEqual(spec);
    });
    it("adds the roles of the 11.0 role model to a v2 client file", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "client-roles-folder");
        await mkdir(join(source, "clients"), { recursive: true });
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: "Example" },
            }),
        );
        await writeFile(
            join(source, "clients", "admin.json"),
            JSON.stringify({
                $schema: schemaUrl("Client", 2),
                spec: {
                    clientId: "admin",
                    roles: ["clients:manage", "presentation:manage"],
                },
            }),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const result = JSON.parse(
            await readFile(
                join(`${source}.upgraded`, "clients", "admin.json"),
                "utf8",
            ),
        );
        expect(result.spec.roles).toEqual([
            "clients:manage",
            "presentation:manage",
            "audit:read",
            "keys:manage",
        ]);
    });

    it("removes an empty allow-list of a v2 client file, which allowed every configuration", async () => {
        const { cwd, context, output } = await setup();
        const file = join(cwd, "shop.json");
        await writeFile(
            file,
            JSON.stringify({
                $schema: schemaUrl("Client", 2),
                spec: {
                    clientId: "shop",
                    roles: ["issuance:offer"],
                    allowedIssuanceConfigs: [],
                    allowedPresentationConfigs: ["age"],
                },
            }),
        );

        expect(await runCli(["config", "upgrade", file], context)).toBe(0);
        const result = JSON.parse(
            await readFile(`${file}.upgraded.json`, "utf8"),
        );
        expect(result.$schema).toBe(schemaUrl("Client"));
        expect(result.spec).toEqual({
            clientId: "shop",
            roles: ["issuance:offer"],
            allowedPresentationConfigs: ["age"],
        });
        expect(output.stdout + output.stderr).toContain(
            "CLIENT_EMPTY_ALLOW_LIST_REMOVED",
        );
    });
    it("upgrades a v3 presentation configuration to v4 with the spec unchanged", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "presentation-folder");
        await mkdir(join(source, "presentation"), { recursive: true });
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: "Example" },
            }),
        );
        const spec = {
            id: "age",
            dcql_query: {
                credentials: [
                    {
                        id: "pid",
                        format: "dc+sd-jwt",
                        meta: { vct_values: ["urn:eudi:pid:de:1"] },
                        trusted_authorities: [
                            {
                                type: "etsi_tl",
                                values: [{ trustListId: "pid-issuers" }],
                            },
                        ],
                    },
                ],
            },
        };
        await writeFile(
            join(source, "presentation", "age.json"),
            JSON.stringify({
                $schema: schemaUrl("PresentationConfig", 3),
                spec,
            }),
        );

        expect(
            await runCli(["config", "upgrade", source, "--check"], context),
        ).toBe(1);
        expect(output.stdout).toContain(
            "presentation/age.json: upgrade required",
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const result = JSON.parse(
            await readFile(
                join(`${source}.upgraded`, "presentation", "age.json"),
                "utf8",
            ),
        );
        expect(result.$schema).toBe(
            "https://eudiplo.com/schemas/v8/PresentationConfigFile.schema.json",
        );
        expect(result.spec).toEqual(spec);
    });

    it("stops a v5 presentation configuration without trusted authorities until the operator decides", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "age.json");
        const credential = {
            id: "pid",
            format: "dc+sd-jwt",
            meta: { vct_values: ["urn:eudi:pid:de:1"] },
        };
        const write = (spec: Record<string, unknown>) =>
            writeFile(
                source,
                JSON.stringify({
                    $schema: schemaUrl("PresentationConfig", 5),
                    spec: { id: "age", ...spec },
                }),
            );

        await write({ dcql_query: { credentials: [credential] } });
        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        expect(output.stderr).toContain(
            "/spec/dcql_query/credentials: required-input TRUSTED_AUTHORITY_REQUIRED",
        );
        await expect(access(`${source}.upgraded.json`)).rejects.toThrow();

        // The decision: a file that opts in is current.
        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("PresentationConfig"),
                spec: {
                    id: "age",
                    allowUntrustedIssuers: true,
                    dcql_query: { credentials: [credential] },
                },
            }),
        );
        expect(
            await runCli(["config", "upgrade", source, "--check"], context),
        ).toBe(0);
    });

    it("accepts allowOverasking in a v6 presentation configuration and does not add it to an upgraded v5 file", async () => {
        const { cwd, context } = await setup();
        const credential = {
            id: "pid",
            format: "dc+sd-jwt",
            meta: { vct_values: ["urn:eudi:pid:de:1"] },
            trusted_authorities: [
                { type: "etsi_tl", values: [{ trustListId: "pid-issuers" }] },
            ],
        };
        const current = join(cwd, "current.json");
        await writeFile(
            current,
            JSON.stringify({
                $schema: schemaUrl("PresentationConfig", 6),
                spec: {
                    id: "current",
                    allowOverasking: true,
                    dcql_query: { credentials: [credential] },
                    registration_cert: { jwt: "e30.e30." },
                },
            }),
        );
        expect(await runCli(["config", "upgrade", current], context)).toBe(0);
        const upgraded = JSON.parse(
            await readFile(`${current}.upgraded.json`, "utf8"),
        );
        expect(upgraded.$schema).toBe(schemaUrl("PresentationConfig"));
        expect(upgraded.spec.allowOverasking).toBe(true);

        const source = join(cwd, "age.json");
        const spec = {
            id: "age",
            dcql_query: { credentials: [credential] },
            registration_cert: { jwt: "e30.e30." },
        };
        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("PresentationConfig", 5),
                spec,
            }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const result = JSON.parse(
            await readFile(`${source}.upgraded.json`, "utf8"),
        );
        expect(result.$schema).toBe(schemaUrl("PresentationConfig"));
        expect(result.spec).toEqual(spec);
        expect(result.spec).not.toHaveProperty("allowOverasking");
    });

    it("upgrades a v4 issuance configuration to v5 and blocks an invalid federation entity id", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "issuance.json");
        const spec = (entityId: string) => ({
            authorizationServers: [{ type: "built-in", id: "issuer" }],
            federation: {
                entityId,
                trustAnchors: [
                    {
                        entityId: "https://ta.example.org",
                        entityConfigurationUri:
                            "https://ta.example.org/.well-known/openid-federation",
                    },
                ],
            },
        });

        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("IssuanceConfig", 4),
                spec: spec("issuer"),
            }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        expect(output.stderr).toContain(
            "/spec/federation/entityId: required-input FEDERATION_ENTITY_ID_INVALID",
        );
        await expect(access(`${source}.upgraded.json`)).rejects.toThrow();

        const valid = spec("https://eudiplo.example/issuers/tenant");
        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("IssuanceConfig", 4),
                spec: valid,
            }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const result = JSON.parse(
            await readFile(`${source}.upgraded.json`, "utf8"),
        );
        expect(result.$schema).toBe(schemaUrl("IssuanceConfig"));
        expect(result.spec).toEqual(valid);
    });

    it("blocks a v1 trust list upgrade on a country name and on the web site v1 cannot carry", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "trust-list.json");
        const spec = (info: Record<string, unknown>) => ({
            id: "eaa-providers",
            entities: [
                {
                    type: "internal",
                    issuerKeyChainId: "issuer",
                    revocationKeyChainId: "status",
                    info: { name: "Example", ...info },
                },
            ],
        });

        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("TrustList", 1),
                spec: spec({ country: "Germany" }),
            }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        expect(output.stderr).toContain(
            "/spec/entities/0/info/country: required-input TRUST_LIST_COUNTRY_INVALID",
        );
        await expect(access(`${source}.upgraded.json`)).rejects.toThrow();

        // v1 has no website field, so a v1 file always needs one by hand.
        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("TrustList", 1),
                spec: spec({ country: "gb", contactUri: "info@example.com" }),
            }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        expect(output.stderr).toContain(
            "/spec/entities/0/info/country: required-input TRUST_LIST_COUNTRY_INVALID",
        );
        expect(output.stderr).toContain(
            "/spec/entities/0/info/website: required-input TRUST_LIST_WEBSITE_MISSING",
        );
        await expect(access(`${source}.upgraded.json`)).rejects.toThrow();
    });

    it("blocks a v2 trust list upgrade on the scheme, the profile of a mixed list and the Annex E fields", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "trust-list.json");
        const entity = (providerType?: string) => ({
            type: "internal",
            issuerKeyChainId: "issuer",
            revocationKeyChainId: "status",
            ...(providerType ? { providerType } : {}),
            info: {
                name: "Example",
                contactUri: "info@example.com",
                website: "https://example.com/",
            },
        });

        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("TrustList", 2),
                spec: { id: "wallets", entities: [entity("wallet-provider")] },
            }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        for (const line of [
            "/spec/scheme: required-input TRUST_LIST_SCHEME_MISSING",
            "/spec/entities/0/walletSolution: required-input TRUST_LIST_WALLET_SOLUTION_MISSING",
            "/spec/entities/0/info/phone: required-input TRUST_LIST_ENTITY_PHONE_MISSING",
        ]) {
            expect(output.stderr).toContain(line);
        }
        await expect(access(`${source}.upgraded.json`)).rejects.toThrow();

        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("TrustList", 2),
                spec: {
                    id: "mixed",
                    entities: [entity("wallet-provider"), entity()],
                },
            }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        expect(output.stderr).toContain(
            "/spec/entities: required-input TRUST_LIST_PROFILE_MIXED",
        );
    });

    it("upgrades a v2 credential configuration without unsupported constraint keywords", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "pid.json");
        const spec = (constraints: Record<string, unknown>) => ({
            id: "pid",
            config: { format: "dc+sd-jwt", display: [] },
            fields: [{ path: ["birth_date"], type: "string", constraints }],
        });
        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("CredentialConfig", 2),
                spec: spec({
                    pattern: "^\\d{4}$",
                    widget: { formlyConfig: { template: "<b>x</b>" } },
                    items: { type: "string", widget: {} },
                }),
            }),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        expect(output.stderr).toContain(
            "/spec/fields/0/constraints/widget: warning CLAIM_CONSTRAINT_KEYWORD_REMOVED",
        );
        expect(output.stderr).toContain(
            "/spec/fields/0/constraints/items/widget: warning CLAIM_CONSTRAINT_KEYWORD_REMOVED",
        );
        const upgraded = `${source}.upgraded.json`;
        const result = JSON.parse(await readFile(upgraded, "utf8"));
        expect(result.$schema).toBe(schemaUrl("CredentialConfig"));
        expect(result.spec).toEqual(
            spec({ pattern: "^\\d{4}$", items: { type: "string" } }),
        );
        expect(
            await runCli(["config", "upgrade", upgraded, "--check"], context),
        ).toBe(0);
    });

    it("upgrades a v3 credential configuration without display colors wallets cannot read", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "pid.json");
        const display = (entry: Record<string, unknown>) => ({
            id: "pid",
            config: {
                format: "dc+sd-jwt",
                display: [{ name: "PID", locale: "en-US", ...entry }],
            },
            fields: [],
        });
        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("CredentialConfig", 3),
                spec: display({
                    background_color: "#12107C",
                    text_color: "white",
                }),
            }),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        expect(output.stderr).toContain(
            "/spec/config/display/0/text_color: warning DISPLAY_COLOR_REMOVED",
        );
        const upgraded = `${source}.upgraded.json`;
        const result = JSON.parse(await readFile(upgraded, "utf8"));
        expect(result.$schema).toBe(schemaUrl("CredentialConfig"));
        expect(result.spec).toEqual(display({ background_color: "#12107C" }));
    });

    it("upgrades a v8 mDOC configuration with a portrait to format byte, with a warning", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "mdl.json");
        const spec = (portrait: Record<string, unknown>) => ({
            id: "mdl",
            config: {
                format: "mso_mdoc",
                docType: "org.iso.18013.5.1.mDL",
                display: [],
            },
            fields: [{ path: ["portrait"], ...portrait }],
        });
        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("CredentialConfig", 8),
                spec: spec({ type: "string" }),
            }),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        expect(output.stderr).toContain(
            "/spec/fields/0/format: warning MDOC_IMAGE_FORMAT_BYTE",
        );
        const upgraded = `${source}.upgraded.json`;
        const result = JSON.parse(await readFile(upgraded, "utf8"));
        expect(result.$schema).toBe(schemaUrl("CredentialConfig"));
        expect(result.spec).toEqual(spec({ type: "string", format: "byte" }));
        expect(
            await runCli(["config", "upgrade", upgraded, "--check"], context),
        ).toBe(0);
    });

    it("blocks the upgrade of an mDOC configuration whose portrait has another format", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "mdl.json");
        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("CredentialConfig", 8),
                spec: {
                    id: "mdl",
                    config: {
                        format: "mso_mdoc",
                        docType: "org.iso.18013.5.1.mDL",
                        display: [],
                    },
                    fields: [
                        { path: ["portrait"], type: "string", format: "date" },
                    ],
                },
            }),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        expect(output.stderr).toContain(
            "/spec/fields/0: required-input MDOC_IMAGE_FORMAT_BYTE",
        );
    });

    it("blocks the upgrade of a credential configuration with two display entries for one locale", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "pid.json");
        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("CredentialConfig", 3),
                spec: {
                    id: "pid",
                    config: {
                        format: "dc+sd-jwt",
                        display: [
                            { name: "PID", locale: "en-US" },
                            { name: "PID", locale: "en-US" },
                        ],
                    },
                    fields: [],
                },
            }),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        expect(output.stderr).toContain(
            "/spec/config/display/1/locale: required-input DISPLAY_LOCALE_DUPLICATE",
        );
    });

    it("blocks the upgrade of a credential configuration with a claim pattern RE2 cannot run", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "pid.json");
        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("CredentialConfig", 2),
                spec: {
                    id: "pid",
                    config: { format: "dc+sd-jwt", display: [] },
                    fields: [
                        {
                            path: ["name"],
                            type: "string",
                            constraints: { pattern: "^(?=a)\\w+$" },
                        },
                    ],
                },
            }),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        expect(output.stderr).toContain(
            "/spec/fields/0/constraints/pattern: required-input CLAIM_PATTERN_UNSUPPORTED",
        );
        await expect(access(`${source}.upgraded.json`)).rejects.toThrow();
    });

    it.each([1, 2])(
        "upgrades a v%i KMS configuration file to v3 with the spec unchanged",
        async (version) => {
            const { cwd, context } = await setup();
            const source = join(cwd, "kms-folder");
            await mkdir(source, { recursive: true });
            await writeFile(
                join(source, "info.json"),
                JSON.stringify({
                    $schema: schemaUrl("Tenant"),
                    metadata: { generation: 1 },
                    spec: { name: "Example" },
                }),
            );
            const spec = { providers: [{ id: "db", type: "db" }] };
            await writeFile(
                join(source, "kms.json"),
                JSON.stringify({
                    $schema: schemaUrl("KmsConfig", version),
                    spec,
                }),
            );

            expect(await runCli(["config", "upgrade", source], context)).toBe(
                0,
            );
            const result = JSON.parse(
                await readFile(join(`${source}.upgraded`, "kms.json"), "utf8"),
            );
            expect(result.$schema).toBe(
                "https://eudiplo.com/schemas/v4/KmsConfigFile.schema.json",
            );
            expect(result.spec).toEqual(spec);
        },
    );
    it("upgrades a v1 webhook endpoint file and a bare one with events to the current version", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "webhook-folder");
        await mkdir(join(source, "webhook-endpoints"), { recursive: true });
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: "Example" },
            }),
        );
        const v1 = {
            id: "orders",
            name: "Orders",
            url: "https://orders.example/hook",
            auth: { type: "none" },
        };
        await writeFile(
            join(source, "webhook-endpoints", "orders.json"),
            JSON.stringify({
                $schema: schemaUrl("WebhookEndpoint", 1),
                metadata: { generation: 1 },
                spec: v1,
            }),
        );
        const bare = {
            id: "sessions",
            name: "Sessions",
            url: "https://sessions.example/hook",
            auth: { type: "none" },
            events: ["session.fetched", "session.expired"],
        };
        await writeFile(
            join(source, "webhook-endpoints", "sessions.json"),
            JSON.stringify(bare),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const read = async (file: string) =>
            JSON.parse(
                await readFile(
                    join(`${source}.upgraded`, "webhook-endpoints", file),
                    "utf8",
                ),
            );
        const currentUrl =
            "https://eudiplo.com/schemas/v4/WebhookEndpointConfigFile.schema.json";
        const orders = await read("orders.json");
        expect(orders.$schema).toBe(currentUrl);
        expect(orders.spec).toEqual(v1);
        const sessions = await read("sessions.json");
        expect(sessions.$schema).toBe(currentUrl);
        expect(sessions.spec).toEqual(bare);
    });
    it("upgrades a v1 attribute provider file and wraps bare files that name a secret as the first version that allows it", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "secret-ref-folder");
        await mkdir(join(source, "attribute-providers"), { recursive: true });
        await mkdir(join(source, "webhook-endpoints"), { recursive: true });
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: "Example" },
            }),
        );
        const entry = (id: string, value: unknown) => ({
            id,
            name: id,
            url: `https://${id}.example/claims`,
            auth: {
                type: "apiKey",
                config: { headerName: "x-api-key", value },
            },
        });
        const v1 = entry("crm", "literal-key");
        await writeFile(
            join(source, "attribute-providers", "crm.json"),
            JSON.stringify({
                $schema: schemaUrl("AttributeProvider", 1),
                metadata: { generation: 1 },
                spec: v1,
            }),
        );
        const bareProvider = entry("members", { secretRef: "members-key" });
        await writeFile(
            join(source, "attribute-providers", "members.json"),
            JSON.stringify(bareProvider),
        );
        const bareEndpoint = entry("orders", { secretRef: "orders-key" });
        await writeFile(
            join(source, "webhook-endpoints", "orders.json"),
            JSON.stringify(bareEndpoint),
        );

        const bareIssuance = {
            display: [{ name: "Example", locale: "en" }],
            authorizationServers: [
                {
                    type: "chained",
                    id: "idp",
                    upstream: {
                        issuer: "https://idp.example",
                        clientId: "eudiplo",
                        clientSecret: { secretRef: "idp-secret" },
                    },
                },
            ],
        };
        await mkdir(join(source, "issuance"), { recursive: true });
        await writeFile(
            join(source, "issuance", "issuance.json"),
            JSON.stringify(bareIssuance),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const read = async (folder: string, file: string) =>
            JSON.parse(
                await readFile(
                    join(`${source}.upgraded`, folder, file),
                    "utf8",
                ),
            );
        const issuance = await read("issuance", "issuance.json");
        expect(issuance.$schema).toBe(
            "https://eudiplo.com/schemas/v12/IssuanceConfigFile.schema.json",
        );
        expect(issuance.spec).toEqual(bareIssuance);
        const providerUrl =
            "https://eudiplo.com/schemas/v3/AttributeProviderConfigFile.schema.json";
        const crm = await read("attribute-providers", "crm.json");
        expect(crm.$schema).toBe(providerUrl);
        expect(crm.spec).toEqual(v1);
        const members = await read("attribute-providers", "members.json");
        expect(members.$schema).toBe(providerUrl);
        expect(members.spec).toEqual(bareProvider);
        const orders = await read("webhook-endpoints", "orders.json");
        expect(orders.$schema).toBe(
            "https://eudiplo.com/schemas/v4/WebhookEndpointConfigFile.schema.json",
        );
        expect(orders.spec).toEqual(bareEndpoint);
    });
    it("wraps a bare credential configuration with subjectBinding as v7", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "subject-binding-folder");
        await mkdir(join(source, "issuance", "credentials"), {
            recursive: true,
        });
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: "Example" },
            }),
        );
        const bare = {
            id: "membership",
            config: { format: "dc+sd-jwt", display: [] },
            fields: [],
            subjectBinding: {
                fields: [{ presented: ["family_name"], source: ["surname"] }],
            },
        };
        await writeFile(
            join(source, "issuance", "credentials", "membership.json"),
            JSON.stringify(bare),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const upgraded = JSON.parse(
            await readFile(
                join(
                    `${source}.upgraded`,
                    "issuance",
                    "credentials",
                    "membership.json",
                ),
                "utf8",
            ),
        );
        expect(upgraded.$schema).toBe(schemaUrl("CredentialConfig"));
        expect(upgraded.spec).toEqual(bare);
    });
    it("wraps a bare credential configuration with authorizationServers as v15, and upgrades a v14 file unchanged", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "authorization-servers-folder");
        await mkdir(join(source, "issuance", "credentials"), {
            recursive: true,
        });
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: "Example" },
            }),
        );
        const bare = {
            id: "membership",
            config: { format: "dc+sd-jwt", display: [] },
            fields: [],
            authorizationServers: ["keycloak"],
        };
        const { authorizationServers: _, ...v14 } = { ...bare, id: "badge" };
        await writeFile(
            join(source, "issuance", "credentials", "membership.json"),
            JSON.stringify(bare),
        );
        await writeFile(
            join(source, "issuance", "credentials", "badge.json"),
            JSON.stringify({
                $schema: schemaUrl("CredentialConfig", 14),
                metadata: { generation: 1 },
                spec: v14,
            }),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const upgraded = async (file: string) =>
            JSON.parse(
                await readFile(
                    join(`${source}.upgraded`, "issuance", "credentials", file),
                    "utf8",
                ),
            );
        expect(await upgraded("membership.json")).toMatchObject({
            $schema: schemaUrl("CredentialConfig", 15),
            spec: bare,
        });
        expect(await upgraded("badge.json")).toMatchObject({
            $schema: schemaUrl("CredentialConfig", 15),
            spec: v14,
        });
    });
    it("wraps a bare credential configuration that revokes with the wallet attestation alone as v13", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "wallet-attestation-folder");
        await mkdir(join(source, "issuance", "credentials"), {
            recursive: true,
        });
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: "Example" },
            }),
        );
        const bare = {
            id: "membership",
            config: { format: "dc+sd-jwt", display: [] },
            fields: [],
            statusManagement: true,
            revokeWithWalletUnit: true,
        };
        await writeFile(
            join(source, "issuance", "credentials", "membership.json"),
            JSON.stringify(bare),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const upgraded = JSON.parse(
            await readFile(
                join(
                    `${source}.upgraded`,
                    "issuance",
                    "credentials",
                    "membership.json",
                ),
                "utf8",
            ),
        );
        expect(upgraded.$schema).toBe(schemaUrl("CredentialConfig"));
        expect(upgraded.spec).toEqual(bare);
    });
    it("wraps a bare credential configuration with disabled as v10", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "disabled-folder");
        await mkdir(join(source, "issuance", "credentials"), {
            recursive: true,
        });
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: "Example" },
            }),
        );
        const bare = {
            id: "membership",
            config: { format: "dc+sd-jwt", display: [] },
            fields: [],
            disabled: true,
        };
        await writeFile(
            join(source, "issuance", "credentials", "membership.json"),
            JSON.stringify(bare),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const upgraded = JSON.parse(
            await readFile(
                join(
                    `${source}.upgraded`,
                    "issuance",
                    "credentials",
                    "membership.json",
                ),
                "utf8",
            ),
        );
        expect(upgraded.$schema).toBe(schemaUrl("CredentialConfig"));
        expect(upgraded.spec).toEqual(bare);
    });
    it("keeps a bare kms.json, which the backend writes and reads, and --check passes", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "bare-kms-folder");
        await mkdir(source, { recursive: true });
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: "Example" },
            }),
        );
        const kms = JSON.stringify({
            providers: [{ id: "db", type: "db", algorithms: ["ES384"] }],
        });
        await writeFile(join(source, "kms.json"), kms);

        expect(
            await runCli(["config", "upgrade", source, "--check"], context),
        ).toBe(0);
        expect(output.stdout).toContain("kms.json: current");
        expect(output.stdout).toContain("2 current, 0 require upgrading");

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        expect(
            await readFile(join(`${source}.upgraded`, "kms.json"), "utf8"),
        ).toBe(kms);
    });

    it("wraps a bare 10.x trust list export as v2 and stops at the v2 -> v3 step", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "trust-list-export");
        await mkdir(join(source, "trust-lists"), { recursive: true });
        // The form of GET /api/trust-list/{id}/export in 10.x.
        await writeFile(
            join(source, "trust-lists", "providers.json"),
            JSON.stringify({
                id: "providers",
                description: "Attestation providers",
                entities: [
                    {
                        type: "internal",
                        issuerKeyChainId: "issuer",
                        revocationKeyChainId: "revocation",
                        info: {
                            name: "Provider",
                            contactUri: "info@example.com",
                            website: "https://example.com/",
                        },
                    },
                ],
            }),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        // Read as v2, so the v1 web site check does not apply; v3 asks for the scheme.
        expect(output.stderr).not.toContain("TRUST_LIST_WEBSITE_MISSING");
        expect(output.stderr).toContain(
            "/spec/scheme: required-input TRUST_LIST_SCHEME_MISSING",
        );
        await expect(
            access(join(`${source}.upgraded`, "trust-lists", "providers.json")),
        ).rejects.toThrow();
    });

    it("upgrades a bare 11.0 trust list export to a v3 document", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "trust-list-export");
        await mkdir(join(source, "trust-lists"), { recursive: true });
        // The form of GET /api/trust-list/{id}/export.
        const spec = {
            id: "providers",
            description: "Attestation providers",
            profile: "eaa-providers",
            scheme: {
                name: "Example EAA providers",
                operatorAddress: {
                    streetAddress: "Example Street 1",
                    country: "DE",
                    contactUri: "info@example.com",
                    website: "https://example.com/",
                },
                informationUri: "https://example.com/scheme",
                policyUri: "https://example.com/policy",
            },
            entities: [
                {
                    type: "internal",
                    issuerKeyChainId: "issuer",
                    revocationKeyChainId: "revocation",
                    info: {
                        name: "Provider",
                        contactUri: "info@example.com",
                        website: "https://example.com/",
                    },
                },
            ],
        };
        await writeFile(
            join(source, "trust-lists", "providers.json"),
            JSON.stringify(spec),
        );

        expect(
            await runCli(["config", "upgrade", source], context),
            output.stderr,
        ).toBe(0);
        const result = JSON.parse(
            await readFile(
                join(`${source}.upgraded`, "trust-lists", "providers.json"),
                "utf8",
            ),
        );
        expect(result).toEqual({
            $schema: schemaUrl("TrustList"),
            metadata: { generation: 1 },
            spec,
        });
    });

    it.each([
        ["a v1 registrar configuration file", 1],
        ["a bare registrar configuration file", undefined],
    ])(
        "leaves %s out of the upgraded folder with a warning",
        async (_name, version) => {
            const { cwd, context, output } = await setup();
            const source = join(cwd, "registrar-folder");
            await mkdir(source, { recursive: true });
            await writeFile(
                join(source, "info.json"),
                JSON.stringify({
                    $schema: schemaUrl("Tenant"),
                    metadata: { generation: 1 },
                    spec: { name: "Example" },
                }),
            );
            const spec = {
                registrarUrl: "https://registrar.example/api",
                oidcUrl: "https://auth.example/realms/registrar",
                clientId: "registrar-client",
                username: "verifier",
                password: "secret",
            };
            await writeFile(
                join(source, "registrar.json"),
                JSON.stringify(
                    version === undefined
                        ? spec
                        : {
                              $schema: `https://eudiplo.dev/schemas/v${version}/RegistrarConfigFile.schema.json`,
                              spec,
                          },
                ),
            );

            expect(
                await runCli(["config", "upgrade", source, "--check"], context),
            ).toBe(1);
            expect(await runCli(["config", "upgrade", source], context)).toBe(
                0,
            );
            expect(output.stderr).toContain(
                "registrar.json: warning REGISTRAR_CONFIG_REMOVED",
            );
            await expect(
                readFile(join(`${source}.upgraded`, "registrar.json"), "utf8"),
            ).rejects.toThrow("ENOENT");
            await expect(
                readFile(join(`${source}.upgraded`, "info.json"), "utf8"),
            ).resolves.toContain("Example");
        },
    );
    it("leaves a bare registrar.json of a tenant out when upgrading a configuration folder", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "config");
        const tenant = join(source, "acme");
        await mkdir(tenant, { recursive: true });
        await writeFile(
            join(tenant, "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: "Acme" },
            }),
        );
        await writeFile(
            join(tenant, "registrar.json"),
            JSON.stringify({ registrarUrl: "https://registrar.example/api" }),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        expect(output.stderr).toContain(
            `${join("acme", "registrar.json")}: warning REGISTRAR_CONFIG_REMOVED`,
        );
        await expect(
            readFile(
                join(`${source}.upgraded`, "acme", "registrar.json"),
                "utf8",
            ),
        ).rejects.toThrow("ENOENT");
    });
    it("refuses a single registrar configuration file with the reason", async () => {
        const { cwd, context, output } = await setup();
        const file = join(cwd, "registrar.json");
        await writeFile(
            file,
            JSON.stringify({
                $schema:
                    "https://eudiplo.dev/schemas/v1/RegistrarConfigFile.schema.json",
                spec: { registrarUrl: "https://registrar.example/api" },
            }),
        );

        expect(await runCli(["config", "upgrade", file], context)).toBe(1);
        expect(output.stderr).toContain(
            "no longer supports the registrar configuration",
        );
        await expect(access(`${file}.upgraded.json`)).rejects.toThrow();
    });
    it("drops the registrar configuration of a JSON bundle with a warning", async () => {
        const { cwd, context, output } = await setup();
        const tenant = {
            $schema: schemaUrl("Tenant"),
            metadata: { generation: 1 },
            spec: { name: "Example" },
        };
        const registrar = {
            $schema:
                "https://eudiplo.dev/schemas/v1/RegistrarConfigFile.schema.json",
            metadata: { generation: 1 },
            spec: { registrarUrl: "https://registrar.example/api" },
        };
        const hash = (value: unknown) =>
            createHash("sha256").update(JSON.stringify(value)).digest("hex");
        const resource = (
            kind: string,
            id: string,
            document: { $schema: string },
            path: string,
        ) => ({
            kind,
            id,
            $schema: document.$schema,
            path,
            sha256: hash(document),
            ownership: "unmanaged",
            generation: 1,
        });
        const file = join(cwd, "bundle.json");
        await writeFile(
            file,
            JSON.stringify({
                manifest: {
                    format: "eudiplo.config-bundle",
                    formatVersion: 2,
                    sourceVersion: "9.1.0",
                    exportedAt: new Date(0).toISOString(),
                    tenant: "acme",
                    resources: [
                        resource("Tenant", "tenant", tenant, "info.json"),
                        resource(
                            "RegistrarConfig",
                            "registrar",
                            registrar,
                            "registrar.json",
                        ),
                    ],
                    assets: [],
                    requirements: [],
                    warnings: [],
                },
                documents: [tenant, registrar],
                assets: [],
            }),
        );

        expect(await runCli(["config", "upgrade", file], context)).toBe(0);
        expect(output.stderr).toContain("warning REGISTRAR_CONFIG_REMOVED");
        const result = JSON.parse(
            await readFile(join(cwd, "bundle.json.upgraded.json"), "utf8"),
        );
        expect(result.documents).toEqual([tenant]);
        expect(
            result.manifest.resources.map((r: { path: string }) => r.path),
        ).toEqual(["info.json"]);
    });
    it("moves the purpose of a v4 presentation configuration up and warns about registrar-only fields", async () => {
        const { cwd, context, output } = await setup();
        const purpose = [{ lang: "en", content: "Age check" }];
        const file = join(cwd, "age.json");
        await writeFile(
            file,
            JSON.stringify({
                $schema: schemaUrl("PresentationConfig", 4),
                spec: {
                    id: "age",
                    dcql_query: {
                        credentials: [
                            {
                                id: "pid",
                                format: "dc+sd-jwt",
                                meta: { vct_values: ["urn:eudi:pid:de:1"] },
                                trusted_authorities: [
                                    {
                                        type: "etsi_tl",
                                        values: [
                                            { trustListId: "pid-issuers" },
                                        ],
                                    },
                                ],
                            },
                        ],
                    },
                    registration_cert: {
                        id: "cert-1",
                        body: {
                            purpose,
                            privacy_policy: "https://verifier.example/privacy",
                            support_uri: "https://verifier.example/support",
                        },
                    },
                },
            }),
        );

        expect(await runCli(["config", "upgrade", file], context)).toBe(0);
        const result = JSON.parse(
            await readFile(join(cwd, "age.json.upgraded.json"), "utf8"),
        );
        expect(result.$schema).toBe(schemaUrl("PresentationConfig"));
        expect(result.spec.registration_cert).toEqual({
            purpose,
            privacy_policy: "https://verifier.example/privacy",
        });
        expect(output.stderr).toContain(
            "/spec/registration_cert/id: warning REGISTRATION_CERT_FIELD_REMOVED",
        );
        expect(output.stderr).toContain(
            "/spec/registration_cert/body/support_uri: warning REGISTRATION_CERT_FIELD_REMOVED",
        );
        expect(output.stderr).toContain(
            "warning REGISTRATION_CERT_NOT_REQUESTED",
        );
    });
    it("warns that a v6 issuance configuration in generate mode gets no certificate", async () => {
        const { cwd, context, output } = await setup();
        const file = join(cwd, "issuance.json");
        await writeFile(
            file,
            JSON.stringify({
                $schema: schemaUrl("IssuanceConfig", 6),
                spec: {
                    authorizationServers: [{ id: "issuer", type: "built-in" }],
                    registrationCertificate: {
                        enabled: true,
                        mode: "generate",
                        renewal: "manual",
                    },
                },
            }),
        );

        expect(await runCli(["config", "upgrade", file], context)).toBe(0);
        const result = JSON.parse(
            await readFile(join(cwd, "issuance.json.upgraded.json"), "utf8"),
        );
        expect(result.$schema).toBe(schemaUrl("IssuanceConfig"));
        expect(result.spec.registrationCertificate).toEqual({ enabled: true });
        expect(output.stderr).toContain(
            "warning ISSUER_REGISTRATION_CERTIFICATE_NOT_GENERATED",
        );
    });
    it("upgrades a v1 tenant file to v4 with the spec unchanged", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "tenant-folder");
        await mkdir(source, { recursive: true });
        const spec = { name: "Example" };
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant", 1),
                metadata: { generation: 1 },
                spec,
            }),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const result = JSON.parse(
            await readFile(join(`${source}.upgraded`, "info.json"), "utf8"),
        );
        expect(result.$schema).toBe(
            "https://eudiplo.com/schemas/v7/TenantConfigFile.schema.json",
        );
        expect(result.spec).toEqual(spec);
    });
    it.each([
        ["a bare tenant file", { defaultKeyChains: { access: "access" } }],
        [
            "a v2 tenant file",
            {
                $schema: schemaUrl("Tenant", 2),
                metadata: { generation: 1 },
                spec: { name: "Example", defaultAccessKeyChainId: "access" },
            },
        ],
    ])(
        "drops the default key chains of %s with a warning",
        async (_name, file) => {
            const { cwd, context, output } = await setup();
            const source = join(cwd, "tenant-folder");
            await mkdir(source, { recursive: true });
            await writeFile(
                join(source, "info.json"),
                JSON.stringify(
                    "spec" in file ? file : { name: "Example", ...file },
                ),
            );

            expect(await runCli(["config", "upgrade", source], context)).toBe(
                0,
            );
            const result = JSON.parse(
                await readFile(join(`${source}.upgraded`, "info.json"), "utf8"),
            );
            expect(result.$schema).toBe(
                "https://eudiplo.com/schemas/v7/TenantConfigFile.schema.json",
            );
            expect(result.spec).toEqual({ name: "Example" });
            expect(output.stderr).toContain(
                "/spec/defaultKeyChains: warning DEFAULT_KEY_CHAINS_MOVED",
            );
        },
    );
    it("upgrades a bare key chain defaults file", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "tenant-folder");
        await mkdir(source, { recursive: true });
        await writeFile(
            join(source, "key-chain-defaults.json"),
            JSON.stringify({ access: "access" }),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        const result = JSON.parse(
            await readFile(
                join(`${source}.upgraded`, "key-chain-defaults.json"),
                "utf8",
            ),
        );
        expect(result).toEqual({
            $schema:
                "https://eudiplo.com/schemas/v3/KeyChainDefaultsConfigFile.schema.json",
            metadata: { generation: 1 },
            spec: { access: "access" },
        });
    });
    it("turns the bare files that validate refuses into documents it accepts, read as 10.x read them", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "acme");
        await mkdir(join(source, "clients"), { recursive: true });
        await mkdir(join(source, "presentation"), { recursive: true });
        await mkdir(join(source, "issuance", "credentials"), {
            recursive: true,
        });
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({ name: "Acme" }),
        );
        await writeFile(
            join(source, "clients", "portal.json"),
            JSON.stringify({ clientId: "portal", roles: ["issuance:offer"] }),
        );
        // `allowedOrigins` came with PresentationConfig v4, so 10.x read the
        // file as v4, not v1.
        await writeFile(
            join(source, "presentation", "age.json"),
            JSON.stringify({
                id: "age",
                allowedOrigins: ["https://shop.example"],
                dcql_query: {
                    credentials: [
                        {
                            id: "pid",
                            format: "dc+sd-jwt",
                            meta: { vct_values: ["urn:eudi:pid:1"] },
                            trusted_authorities: [
                                {
                                    type: "openid_federation",
                                    values: ["https://anchor.example"],
                                },
                            ],
                        },
                    ],
                },
            }),
        );
        // A claim field with `format` came with CredentialConfig v5.
        await writeFile(
            join(source, "issuance", "credentials", "pid.json"),
            JSON.stringify({
                config: {
                    format: "dc+sd-jwt",
                    display: [{ name: "PID", locale: "en-US" }],
                },
                fields: [
                    {
                        path: ["birthdate"],
                        type: "string",
                        format: "date",
                    },
                ],
            }),
        );

        expect(
            await runCli(["config", "validate", "tenant", source], context),
        ).toBe(1);
        for (const file of [
            "info.json",
            "clients/portal.json",
            "presentation/age.json",
            "issuance/credentials/pid.json",
        ])
            expect(output.stdout).toContain(file);
        expect(output.stdout).toContain("eudiplo config upgrade");

        output.stdout = "";
        const target = join(cwd, "acme-upgraded");
        expect(
            await runCli(
                ["config", "upgrade", source, "--output", target],
                context,
            ),
            output.stderr,
        ).toBe(0);
        // The version 10.x read each file as, then the migrations from it.
        expect(output.stdout).toContain(
            "presentation/age.json: migration presentation-config-v5-registration-certificate",
        );
        expect(output.stdout).not.toContain(
            "presentation/age.json: migration presentation-config-v2",
        );
        expect(output.stdout).not.toContain(
            "pid.json: migration credential-config-v2",
        );
        const read = async (file: string) =>
            JSON.parse(await readFile(join(target, file), "utf8"));
        expect(await read("info.json")).toEqual({
            $schema: schemaUrl("Tenant"),
            metadata: { generation: 1 },
            spec: { name: "Acme" },
        });
        // The ID comes from the file name, as the 10.x import gave it.
        expect((await read("issuance/credentials/pid.json")).spec.id).toBe(
            "pid",
        );

        output.stdout = "";
        expect(
            await runCli(["config", "validate", "tenant", target], context),
        ).toBe(0);
        expect(output.stdout).toContain("PASS acme-upgraded");
    });

    it("validates the entire folder before writing any output", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "folder");
        await mkdir(join(source, "clients"), { recursive: true });
        await writeFile(
            join(source, "info.json"),
            JSON.stringify({ name: "Example" }),
        );
        await writeFile(
            join(source, "clients", "invalid.json"),
            JSON.stringify({ clientId: 123 }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(1);
        await expect(access(`${source}.upgraded`)).rejects.toThrow();
    });
    it("upgrades key chains without type to the current format", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "folder");
        await mkdir(join(source, "key-chains"), { recursive: true });
        const key = { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" };
        const spec = { usageType: "attestation", key };
        await writeFile(
            join(source, "key-chains", "bare.json"),
            JSON.stringify({ id: "bare", ...spec }),
        );
        await writeFile(
            join(source, "key-chains", "enveloped.json"),
            JSON.stringify({
                $schema: schemaUrl("KeyChain", 1),
                metadata: { generation: 1 },
                spec: {
                    id: "enveloped",
                    usageType: "attestation",
                    keySource: { type: "private-jwk", jwk: key },
                },
            }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        for (const id of ["bare", "enveloped"]) {
            const result = JSON.parse(
                await readFile(
                    join(`${source}.upgraded`, "key-chains", `${id}.json`),
                    "utf8",
                ),
            );
            expect(result.$schema).toBe(schemaUrl("KeyChain"));
            expect(result.spec).not.toHaveProperty("type");
        }
    });
    it("upgrades a bare key chain export with type", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "folder");
        await mkdir(join(source, "key-chains"), { recursive: true });
        const key = { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" };
        await writeFile(
            join(source, "key-chains", "issuer.json"),
            JSON.stringify({
                id: "issuer",
                usageType: "attestation",
                type: "internalChain",
                key,
            }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        expect(
            JSON.parse(
                await readFile(
                    join(`${source}.upgraded`, "key-chains", "issuer.json"),
                    "utf8",
                ),
            ),
        ).toMatchObject({
            $schema: schemaUrl("KeyChain"),
            spec: {
                type: "internalChain",
                keySource: { type: "private-jwk", jwk: key },
            },
        });
    });
    it("upgrades a v5 issuance configuration to v6 without the top-level signingKeyId", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "issuance.json");
        const authorizationServers = [
            {
                type: "built-in",
                id: "issuer",
                token: { signingKeyId: "credential-key" },
            },
        ];
        await writeFile(
            source,
            JSON.stringify({
                $schema: schemaUrl("IssuanceConfig", 5),
                spec: { signingKeyId: "credential-key", authorizationServers },
            }),
        );

        expect(await runCli(["config", "upgrade", source], context)).toBe(0);

        expect(output.stdout + output.stderr).toContain(
            "/spec/signingKeyId: warning ISSUANCE_SIGNING_KEY_ID_REMOVED",
        );
        expect(output.stdout + output.stderr).toContain(
            "/spec/authorizationServers/0/token/signingKeyId: warning AUTHORIZATION_SERVER_KEY_CHAIN_REQUIRED",
        );
        const result = JSON.parse(
            await readFile(`${source}.upgraded.json`, "utf8"),
        );
        expect(result.$schema).toBe(schemaUrl("IssuanceConfig"));
        expect(result.spec).toEqual({ authorizationServers });
    });
    it("reads a bare authorization server key chain export as KeyChain v4", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "folder");
        await mkdir(join(source, "key-chains"), { recursive: true });
        await writeFile(
            join(source, "key-chains", "authorization-server.json"),
            JSON.stringify({
                id: "authorization-server",
                usageType: "authorizationServer",
                type: "standalone",
                key: { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" },
            }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        expect(
            JSON.parse(
                await readFile(
                    join(
                        `${source}.upgraded`,
                        "key-chains",
                        "authorization-server.json",
                    ),
                    "utf8",
                ),
            ),
        ).toMatchObject({
            $schema: schemaUrl("KeyChain"),
            spec: { usageType: "authorizationServer", type: "standalone" },
        });
    });
    it("upgrades a bare key chain export with credentialHeaders to KeyChain v5", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "folder");
        await mkdir(join(source, "key-chains"), { recursive: true });
        const key = { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" };
        await writeFile(
            join(source, "key-chains", "attestation.json"),
            JSON.stringify({
                id: "attestation",
                usageType: "attestation",
                type: "standalone",
                key,
                credentialHeaders: { x5u: true, thumbprint: true },
            }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        expect(
            JSON.parse(
                await readFile(
                    join(
                        `${source}.upgraded`,
                        "key-chains",
                        "attestation.json",
                    ),
                    "utf8",
                ),
            ),
        ).toMatchObject({
            $schema: schemaUrl("KeyChain"),
            spec: {
                usageType: "attestation",
                credentialHeaders: { x5u: true, thumbprint: true },
            },
        });
    });
    it("upgrades a bare federation key chain export to KeyChain v3", async () => {
        const { cwd, context } = await setup();
        const source = join(cwd, "folder");
        await mkdir(join(source, "key-chains"), { recursive: true });
        const key = { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" };
        await writeFile(
            join(source, "key-chains", "federation.json"),
            JSON.stringify({
                id: "federation",
                usageType: "federation",
                type: "standalone",
                key,
            }),
        );
        expect(await runCli(["config", "upgrade", source], context)).toBe(0);
        expect(
            JSON.parse(
                await readFile(
                    join(`${source}.upgraded`, "key-chains", "federation.json"),
                    "utf8",
                ),
            ),
        ).toMatchObject({
            $schema: schemaUrl("KeyChain"),
            spec: { usageType: "federation", type: "standalone" },
        });
    });
    it("does not expose secrets in a legacy folder upgrade diff", async () => {
        const { cwd, context, output } = await setup();
        const source = join(cwd, "folder");
        await mkdir(join(source, "clients"), { recursive: true });
        await writeFile(
            join(source, "clients", "client.json"),
            JSON.stringify({
                clientId: "client",
                secret: "never-print-this",
                roles: ["clients:manage"],
            }),
        );
        expect(
            await runCli(
                ["config", "upgrade", source, "--check", "--diff"],
                context,
            ),
        ).toBe(1);
        expect(output.stdout).toContain("[redacted]");
        expect(output.stdout + output.stderr).not.toContain("never-print-this");
    });
});
