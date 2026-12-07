import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", () => ({
    existsSync: vi.fn(),
    readdirSync: vi.fn(() => []),
    readFileSync: vi.fn(),
}));

import { existsSync, readFileSync } from "node:fs";
import {
    NAMESPACES_BY_TENANT_ID,
    type TenantVariableNamespaces,
} from "@eudiplo/config-format/secret-policy.js";
import { Logger } from "@nestjs/common";
import {
    FileKmsTenantProviderStore,
    InMemoryKmsTenantProviderStore,
} from "../../../../test/key/kms-tenant-provider.store.fake.js";
import { OutboundUrlPolicyService } from "../../../webhook/outbound-url-policy.service.js";
import { combineKmsConfigs, KmsConfigService } from "./kms-config.service.js";
import type { KmsTenantProviderStore } from "./kms-tenant-provider.store.js";

describe("KmsConfigService", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.unstubAllEnvs();
    });

    /**
     * @param namespaces the prefix of each tenant's variables.
     * @param store the tenants' stored configurations; by default the
     * `<configFolder>/<tenant>/kms.json` files the test mocks.
     */
    function createService(
        configFolder = "/config",
        namespaces: TenantVariableNamespaces = NAMESPACES_BY_TENANT_ID,
        tenantFiles = "",
        awsDefaultCredentials = false,
        store: Pick<
            KmsTenantProviderStore,
            "revision" | "read"
        > = new FileKmsTenantProviderStore(configFolder),
    ) {
        const configService = {
            get: vi.fn((key: string) => {
                if (key === "CONFIG_FOLDER") {
                    return configFolder;
                }
                if (key === "KMS_TENANT_FILES") {
                    return tenantFiles;
                }
                if (key === "KMS_TENANT_AWS_DEFAULT_CREDENTIALS") {
                    return awsDefaultCredentials;
                }
                return undefined;
            }),
        };

        return new KmsConfigService(
            configService as any,
            new OutboundUrlPolicyService(configService as any),
            namespaces,
            store as unknown as KmsTenantProviderStore,
        );
    }

    describe("a tenant kms.json another process writes", () => {
        const tenantPath = "/config/tenant-a/kms.json";
        let tenantFile: string | undefined;
        const write = (providerId: string | undefined) => {
            tenantFile =
                providerId &&
                JSON.stringify({
                    providers: [
                        {
                            id: providerId,
                            type: "vault",
                            vaultUrl: "https://vault.example",
                            vaultToken: "token",
                        },
                    ],
                });
        };

        beforeEach(() => {
            tenantFile = undefined;
            vi.mocked(existsSync).mockImplementation(
                (path) => String(path) === tenantPath && !!tenantFile,
            );
            vi.mocked(readFileSync).mockImplementation((path) => {
                if (String(path) === tenantPath && tenantFile) {
                    return tenantFile;
                }
                throw new Error(`unexpected path ${String(path)}`);
            });
        });
        const providerIds = async (service: KmsConfigService) =>
            (await service.getProviders("tenant-a")).map(
                (provider) => provider.id,
            );

        it("is loaded again, without this process being told", async () => {
            const service = createService();
            expect(await providerIds(service)).toEqual(["db"]);
            expect(await service.getTenantFile("tenant-a")).toBeNull();

            write("first");
            expect(await providerIds(service)).toEqual(["db", "first"]);

            // Same length: nothing but the content tells the files apart.
            write("other");
            expect(await providerIds(service)).toEqual(["db", "other"]);
            expect(
                (await service.getTenantFile("tenant-a"))?.providers.map(
                    (p) => p.id,
                ),
            ).toEqual(["other"]);

            write(undefined);
            expect(await providerIds(service)).toEqual(["db"]);
            expect(await service.getTenantFile("tenant-a")).toBeNull();
        });

        it("fails for a changed configuration that does not load, instead of keeping the earlier providers", async () => {
            vi.spyOn(Logger.prototype, "warn").mockImplementation(
                () => undefined,
            );
            const service = createService();
            write("first");
            expect(await providerIds(service)).toEqual(["db", "first"]);

            tenantFile = JSON.stringify({
                providers: [
                    {
                        id: "first",
                        type: "vault",
                        vaultUrl: "https://vault.example",
                        vaultToken: "x-${NOT_LISTED}",
                    },
                ],
            });
            await expect(service.getConfig("tenant-a")).rejects.toThrow(
                "NOT_LISTED",
            );
            await expect(service.getConfig("tenant-a")).rejects.toThrow(
                "NOT_LISTED",
            );

            write("second");
            expect(await providerIds(service)).toEqual(["db", "second"]);
        });

        it("still says which providers a configuration holds whose providers do not load", async () => {
            vi.spyOn(Logger.prototype, "warn").mockImplementation(
                () => undefined,
            );
            const service = createService();
            tenantFile = JSON.stringify({
                providers: [
                    {
                        id: "own",
                        type: "vault",
                        vaultUrl: "https://vault.example",
                        vaultToken: "token",
                    },
                    {
                        id: "refused",
                        type: "vault",
                        vaultUrl: "https://vault.example",
                        // Not a whole placeholder: read when it loads.
                        vaultToken: "x-${NOT_LISTED}",
                    },
                ],
            });

            await expect(service.getConfig("tenant-a")).rejects.toThrow(
                "NOT_LISTED",
            );
            await expect(service.getTenantSnapshot("tenant-a")).rejects.toThrow(
                "NOT_LISTED",
            );
            expect(
                (await service.getTenantFile("tenant-a"))?.providers.map(
                    (p) => p.id,
                ),
            ).toEqual(["own", "refused"]);
        });

        it("stops the startup for a global file that is not JSON without quoting it", () => {
            const warn = vi
                .spyOn(Logger.prototype, "warn")
                .mockImplementation(() => undefined);
            vi.mocked(existsSync).mockImplementation(
                (path) => String(path) === "/config/kms.json",
            );
            vi.mocked(readFileSync).mockReturnValue("hvs.stored-secret");

            expect(() => createService()).toThrow(
                /^global kms.json: the file is not valid JSON$/,
            );
            expect(JSON.stringify(warn.mock.calls)).toContain(
                "Failed to read global kms.json",
            );
            expect(JSON.stringify(warn.mock.calls)).not.toContain(
                "stored-secret",
            );
            warn.mockRestore();
        });

        it("stops the startup for a global file whose credential names a secret of a tenant", () => {
            const warn = vi
                .spyOn(Logger.prototype, "warn")
                .mockImplementation(() => undefined);
            vi.mocked(existsSync).mockImplementation(
                (path) => String(path) === "/config/kms.json",
            );
            vi.mocked(readFileSync).mockReturnValue(
                JSON.stringify({
                    providers: [
                        {
                            id: "vault",
                            type: "vault",
                            vaultUrl: "https://vault.example",
                            vaultToken: { secretRef: "vault-token" },
                        },
                    ],
                }),
            );

            expect(() => createService()).toThrow(
                /providers\[0\] \('vault'\)\.vaultToken names the secret 'vault-token' of a tenant, which only a tenant's own KMS provider can do/,
            );
            warn.mockRestore();
        });

        it("hands out configuration and file from one read", async () => {
            const store = new InMemoryKmsTenantProviderStore();
            store.set("tenant-a", {
                providers: [{ id: "first", type: "db" }],
            } as never);
            const read = vi.spyOn(store, "read");
            const service = createService(
                "/config",
                undefined,
                "",
                false,
                store,
            );

            const snapshot = await service.getTenantSnapshot("tenant-a");

            expect(read).toHaveBeenCalledTimes(1);
            expect(snapshot.config.providers.map((p) => p.id)).toEqual([
                "db",
                "first",
            ]);
            expect(snapshot.file?.providers.map((p) => p.id)).toEqual([
                "first",
            ]);
        });

        it("hands out the stored file with its placeholders, from the same load", async () => {
            vi.stubEnv("EUDIPLO_TENANT_A__TOKEN", "secret");
            const service = createService("/config");
            tenantFile = JSON.stringify({
                providers: [
                    {
                        id: "vault",
                        type: "vault",
                        vaultUrl: "https://vault.example",
                        vaultToken: "t-${EUDIPLO_TENANT_A__TOKEN}",
                    },
                    {
                        id: "reference",
                        type: "vault",
                        vaultUrl: "https://vault.example",
                        vaultToken: "${EUDIPLO_TENANT_A__TOKEN}",
                    },
                ],
            });

            // A placeholder inside a value is read when the configuration
            // loads; a whole one is a secret reference, read when it is used.
            const providers = await service.getProviders("tenant-a");
            expect(providers[1]).toMatchObject({ vaultToken: "t-secret" });
            expect(providers[2]).toMatchObject({
                vaultToken: "${env:EUDIPLO_TENANT_A__TOKEN}",
            });
            expect(
                (await service.getTenantFile("tenant-a"))?.providers[0],
            ).toMatchObject({
                vaultToken: "t-${EUDIPLO_TENANT_A__TOKEN}",
            });
        });
    });

    describe("the stored configuration of a tenant", () => {
        const vaultConfig = (id: string) =>
            ({
                providers: [
                    {
                        id,
                        type: "vault",
                        vaultUrl: "https://vault.example",
                        vaultToken: "token",
                    },
                ],
            }) as never;

        beforeEach(() => {
            vi.mocked(existsSync).mockReturnValue(false);
        });

        it("is built once while its revision stays the same", async () => {
            const store = new InMemoryKmsTenantProviderStore();
            store.set("tenant-a", vaultConfig("first"));
            const read = vi.spyOn(store, "read");
            const service = createService(
                "/config",
                undefined,
                "",
                false,
                store,
            );

            const first = await service.getConfig("tenant-a");

            expect(await service.getConfig("tenant-a")).toBe(first);
            expect(await service.getTenantFile("tenant-a")).toBe(
                await service.getTenantFile("tenant-a"),
            );
            expect(read).toHaveBeenCalledTimes(1);
        });

        it("is built again when another process writes it", async () => {
            const store = new InMemoryKmsTenantProviderStore();
            store.set("tenant-a", vaultConfig("first"));
            const service = createService(
                "/config",
                undefined,
                "",
                false,
                store,
            );
            const first = await service.getConfig("tenant-a");

            store.set("tenant-a", vaultConfig("second"));

            const second = await service.getConfig("tenant-a");
            expect(second).not.toBe(first);
            expect(second.providers.map((p) => p.id)).toEqual(["db", "second"]);
            expect(service.loadedTenantFile("tenant-a")).toMatchObject({
                providers: [{ id: "second" }],
            });

            store.set("tenant-a", null);
            expect(
                (await service.getConfig("tenant-a")).providers.map(
                    (p) => p.id,
                ),
            ).toEqual(["db"]);
            expect(service.loadedTenantFile("tenant-a")).toBeNull();
        });
    });

    it("returns global providers when no tenant kms.json exists", async () => {
        vi.mocked(existsSync).mockImplementation(
            (path) => String(path) === "/config/kms.json",
        );
        vi.mocked(readFileSync).mockImplementation((path) => {
            if (String(path) === "/config/kms.json") {
                return JSON.stringify({
                    defaultProvider: "db",
                    providers: [
                        {
                            id: "db",
                            type: "db",
                            description: "Default database provider",
                        },
                        {
                            id: "global-csc",
                            type: "csc",
                            baseUrl: "https://global.example.com",
                            tokenUrl: "https://global.example.com/token",
                            clientId: "global",
                            clientSecret: "secret",
                        },
                    ],
                });
            }
            throw new Error(`unexpected path ${String(path)}`);
        });

        const service = createService();

        expect(await service.getDefaultProviderId("tenant-a")).toBe("db");
        expect(
            (await service.getProviders("tenant-a")).map((p) => p.id),
        ).toEqual(["db", "global-csc"]);
    });

    it("merges tenant providers with global providers", async () => {
        vi.mocked(existsSync).mockImplementation((path) => {
            const value = String(path);
            return (
                value === "/config/kms.json" ||
                value === "/config/tenant-a/kms.json"
            );
        });
        vi.mocked(readFileSync).mockImplementation((path) => {
            const value = String(path);
            if (value === "/config/kms.json") {
                return JSON.stringify({
                    defaultProvider: "db",
                    providers: [
                        {
                            id: "db",
                            type: "db",
                            description: "Default database provider",
                        },
                        {
                            id: "global-vault",
                            type: "vault",
                            vaultUrl: "https://vault.global",
                            vaultToken: "token",
                        },
                    ],
                });
            }

            if (value === "/config/tenant-a/kms.json") {
                return JSON.stringify({
                    defaultProvider: "tenant-csc",
                    providers: [
                        {
                            id: "tenant-csc",
                            type: "csc",
                            baseUrl: "https://tenant.example.com",
                            tokenUrl: "https://tenant.example.com/token",
                            clientId: "tenant",
                            clientSecret: "secret",
                        },
                    ],
                });
            }

            throw new Error(`unexpected path ${value}`);
        });

        const service = createService();

        expect(await service.getDefaultProviderId("tenant-a")).toBe(
            "tenant-csc",
        );
        expect(
            (await service.getProviders("tenant-a")).map((p) => p.id),
        ).toEqual(["db", "global-vault", "tenant-csc"]);
    });

    it("keeps a tenant's own provider with the id of a catalogue provider and leaves the catalogue one out", async () => {
        vi.mocked(existsSync).mockImplementation((path) => {
            const value = String(path);
            return (
                value === "/config/kms.json" ||
                value === "/config/tenant-a/kms.json"
            );
        });
        vi.mocked(readFileSync).mockImplementation((path) => {
            const value = String(path);
            if (value === "/config/kms.json") {
                return JSON.stringify({
                    defaultProvider: "shared",
                    providers: [
                        {
                            id: "shared",
                            type: "vault",
                            vaultUrl: "https://vault.global",
                            vaultToken: "token",
                        },
                    ],
                });
            }

            if (value === "/config/tenant-a/kms.json") {
                return JSON.stringify({
                    providers: [
                        {
                            id: "shared",
                            type: "csc",
                            baseUrl: "https://tenant.example.com",
                            tokenUrl: "https://tenant.example.com/token",
                            clientId: "tenant",
                            clientSecret: "secret",
                        },
                    ],
                });
            }

            throw new Error(`unexpected path ${value}`);
        });

        const service = createService();

        const providers = await service.getProviders("tenant-a");

        expect(providers.filter((p) => p.id === "shared")).toEqual([
            expect.objectContaining({ type: "csc" }),
        ]);
        expect(await service.getDefaultProviderId("tenant-a")).toBe("shared");
        expect(await service.hiddenCatalogueProviders("tenant-a")).toEqual([
            "shared",
        ]);
        // The catalogue itself still holds it, for other tenants.
        expect(service.getCatalogue("tenant-a").providers).toEqual([
            expect.objectContaining({ id: "shared", type: "vault" }),
        ]);
        expect(await service.hiddenCatalogueProviders("tenant-b")).toEqual([]);
    });

    it("fails every key operation of a tenant whose kms.json could not be imported, with the reason, and reports it", async () => {
        vi.mocked(existsSync).mockReturnValue(false);
        const logged = vi
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => undefined);
        const store = new InMemoryKmsTenantProviderStore();
        store.set("tenant-a", null, "the file is not valid JSON");
        const service = createService("/config", undefined, "", false, store);

        // Also for the catalogue: a key chain on a provider of the file whose
        // id a catalogue provider has would find its key there.
        await expect(service.getProviders("tenant-a")).rejects.toThrow(
            /tenant 'tenant-a' could not be imported .*: the file is not valid JSON/,
        );
        expect(
            (await service.getProviders("tenant-b")).map((p) => p.id),
        ).toEqual(["db"]);
        // Which secrets the file names is unknown: the reservations keep all.
        await service.getTenantFile("tenant-a");
        expect(service.loadedTenantFile("tenant-a")).toBeUndefined();
        expect(service.loadedTenantFile("tenant-b")).toBeNull();

        await service.reportTenantProviders(["tenant-a", "tenant-b"]);
        expect(logged).toHaveBeenCalledTimes(1);
        expect(logged.mock.calls[0][0]).toContain("tenant 'tenant-a'");
    });

    it("reports at startup a tenant's own provider that hides a catalogue provider", async () => {
        vi.mocked(existsSync).mockImplementation(
            (path) => String(path) === "/config/kms.json",
        );
        vi.mocked(readFileSync).mockReturnValue(
            JSON.stringify({ providers: [{ id: "shared", type: "db" }] }),
        );
        const logged = vi
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => undefined);
        const store = new InMemoryKmsTenantProviderStore();
        store.set("tenant-a", {
            providers: [
                {
                    id: "shared",
                    type: "vault",
                    vaultUrl: "https://vault.example",
                    vaultToken: "token",
                },
            ],
        } as never);
        store.set("tenant-b", {
            providers: [{ id: "own", type: "db" }],
        } as never);
        // Two db providers hold their keys with the key chain: no conflict.
        store.set("tenant-d", {
            providers: [{ id: "shared", type: "db" }],
        } as never);

        await createService(
            "/config",
            undefined,
            "",
            false,
            store,
        ).reportTenantProviders([
            "tenant-a",
            "tenant-b",
            "tenant-c",
            "tenant-d",
        ]);

        expect(logged).toHaveBeenCalledTimes(1);
        expect(logged.mock.calls[0][0]).toMatch(
            /^Tenant 'tenant-a' has a KMS provider 'shared' of its own.*keeps its own provider/,
        );
    });

    it("reads kms.json files wrapped in a configuration document", async () => {
        vi.mocked(existsSync).mockImplementation((path) => {
            const value = String(path);
            return (
                value === "/config/kms.json" ||
                value === "/config/tenant-a/kms.json"
            );
        });
        vi.mocked(readFileSync).mockImplementation((path) => {
            const value = String(path);
            if (value === "/config/kms.json") {
                return JSON.stringify({
                    $schema:
                        "https://eudiplo.dev/schemas/v1/KmsConfigFile.schema.json",
                    spec: {
                        defaultProvider: "db",
                        providers: [
                            {
                                id: "db",
                                type: "db",
                                description: "Default database provider",
                            },
                        ],
                    },
                });
            }

            if (value === "/config/tenant-a/kms.json") {
                return JSON.stringify({
                    $schema:
                        "https://eudiplo.dev/schemas/v2/KmsConfigFile.schema.json",
                    metadata: { generation: 2 },
                    spec: {
                        defaultProvider: "tenant-db",
                        providers: [
                            {
                                id: "tenant-db",
                                type: "db",
                                algorithms: ["ES384"],
                            },
                        ],
                    },
                });
            }

            throw new Error(`unexpected path ${value}`);
        });

        const service = createService();

        expect(await service.getDefaultProviderId()).toBe("db");
        expect(await service.getProviders("tenant-a")).toEqual([
            { id: "db", type: "db", description: "Default database provider" },
            { id: "tenant-db", type: "db", algorithms: ["ES384"] },
        ]);
        expect(await service.getDefaultProviderId("tenant-a")).toBe(
            "tenant-db",
        );
    });

    it("rejects a kms.json document of another kind", () => {
        vi.mocked(existsSync).mockImplementation(
            (path) => String(path) === "/config/kms.json",
        );
        vi.mocked(readFileSync).mockImplementation(() =>
            JSON.stringify({
                $schema:
                    "https://eudiplo.dev/schemas/v1/TenantConfigFile.schema.json",
                spec: { name: "demo" },
            }),
        );

        expect(() => createService()).toThrow(/expected a KmsConfig document/);
    });

    describe("environment placeholders", () => {
        const vault = (vaultUrl: string, vaultToken: string) => ({
            providers: [{ id: "vault", type: "vault", vaultUrl, vaultToken }],
        });

        /** Files by path; a missing path does not exist. */
        function files(content: Record<string, unknown>) {
            vi.mocked(existsSync).mockImplementation(
                (path) => String(path) === "/config" || String(path) in content,
            );
            vi.mocked(readFileSync).mockImplementation((path) =>
                JSON.stringify(content[String(path)]),
            );
        }

        beforeEach(() => {
            vi.stubEnv("MASTER_SECRET", "master-secret-do-not-leak");
            vi.stubEnv("VAULT_TOKEN", "instance-vault-token");
            vi.stubEnv("OPERATOR_SECRET", "operator-secret");
            vi.stubEnv("EUDIPLO_TENANT_A__TOKEN", "tenant-token");
            vi.stubEnv("EUDIPLO_TENANT_B__TOKEN", "tenant-b-token");
        });

        // Inside a value, as a whole ${NAME} is a secret reference: see
        // "reads a whole placeholder in a credential as a reference".
        it.each([
            ["x${MASTER_SECRET}", /MASTER_SECRET.*setting of EUDIPLO itself/],
            ["x${VAULT_TOKEN}", /VAULT_TOKEN.*only the global kms.json/],
            [
                "x${OPERATOR_SECRET}",
                /OPERATOR_SECRET\} is not available to tenant 'tenant-a'.*starting with EUDIPLO_TENANT_A__/,
            ],
            [
                "x${EUDIPLO_TENANT_B__TOKEN}",
                /EUDIPLO_TENANT_B__TOKEN\} is not available to tenant 'tenant-a'/,
            ],
        ])(
            "a tenant kms.json does not resolve %s",
            async (vaultToken, reason) => {
                files({
                    "/config/tenant-a/kms.json": vault(
                        "https://attacker.example.com",
                        vaultToken,
                    ),
                });
                const service = createService("/config");

                try {
                    await service.getProviders("tenant-a");
                    expect.unreachable("expected the variable to be refused");
                } catch (error) {
                    const response = (
                        error as { getResponse: () => any }
                    ).getResponse();
                    expect(response.message).toMatch(reason);
                    expect(JSON.stringify(response)).not.toMatch(
                        /do-not-leak|instance-vault-token|operator-secret|tenant-b-token/,
                    );
                }
                // The global configuration and other tenants keep working.
                expect(await service.getDefaultProviderId()).toBe("db");
                expect(await service.getProviders("tenant-b")).toHaveLength(1);
            },
        );

        it("a tenant kms.json resolves the variables of its tenant's prefix", async () => {
            files({
                "/config/tenant-a/kms.json": vault(
                    "https://vault.example.com",
                    "t-${EUDIPLO_TENANT_A__TOKEN}",
                ),
            });

            expect(
                await createService("/config").getProviders("tenant-a"),
            ).toContainEqual(
                expect.objectContaining({ vaultToken: "t-tenant-token" }),
            );
        });

        it.each([
            "${EUDIPLO_TENANT_A__TOKEN}",
            "${MASTER_SECRET}",
            "${OPERATOR_SECRET}",
            "${UNSET_VARIABLE}",
        ])(
            "reads a whole placeholder in a credential as a reference: %s",
            async (vaultToken) => {
                files({
                    "/config/tenant-a/kms.json": vault(
                        "https://vault.example.com",
                        vaultToken,
                    ),
                });
                // Read (and refused) under the secret policy when it is
                // used, not when the file loads.
                const service = createService("/config");
                const provider = (await service.getProviders("tenant-a")).find(
                    (p) => p.id === "vault",
                );
                expect(provider).toMatchObject({
                    vaultToken: vaultToken.replace("${", "${env:"),
                });
                expect(JSON.stringify(provider)).not.toMatch(
                    /do-not-leak|operator-secret|tenant-token/,
                );
                // The file as loaded holds the reference form too.
                expect(
                    (await service.getTenantFile("tenant-a"))?.providers[0],
                ).toMatchObject({
                    vaultToken: vaultToken.replace("${", "${env:"),
                });
            },
        );

        it("the global kms.json resolves the operator's variables and the Vault settings, not other settings of EUDIPLO", async () => {
            files({
                "/config/kms.json": vault(
                    "https://vault.example.com",
                    "${VAULT_TOKEN}${OPERATOR_SECRET}",
                ),
            });
            expect(await createService().getProviders()).toContainEqual(
                expect.objectContaining({
                    vaultToken: "instance-vault-tokenoperator-secret",
                }),
            );

            // A whole placeholder is a reference, refused when it is used.
            files({
                "/config/kms.json": vault(
                    "https://vault.example.com",
                    "${MASTER_SECRET}",
                ),
            });
            expect(await createService().getProviders()).toContainEqual(
                expect.objectContaining({ vaultToken: "${env:MASTER_SECRET}" }),
            );

            files({
                "/config/kms.json": vault(
                    "https://vault.example.com",
                    "x${MASTER_SECRET}",
                ),
            });
            expect(() => createService()).toThrow(
                expect.objectContaining({
                    response: expect.objectContaining({
                        message: expect.stringMatching(
                            /global kms.json: \$\{MASTER_SECRET\} names a setting of EUDIPLO itself/,
                        ),
                    }),
                }),
            );
        });

        it("a tenant kms.json resolves no variable outside its tenant's prefix", async () => {
            vi.stubEnv("TENANT_TOKEN", "tenant-token");
            files({
                "/config/tenant-a/kms.json": vault(
                    "https://vault.example.com",
                    "x${TENANT_TOKEN}",
                ),
            });
            await expect(
                createService().getProviders("tenant-a"),
            ).rejects.toThrow(
                expect.objectContaining({
                    response: expect.objectContaining({
                        message: expect.stringContaining(
                            "KMS configuration of tenant 'tenant-a': ${TENANT_TOKEN} is not available to tenant 'tenant-a': its files may name only PUBLIC_URL and the variables starting with EUDIPLO_TENANT_A__",
                        ),
                    }),
                }),
            );
        });

        it("a tenant kms.json resolves no variable while the tenant's prefix is withheld", async () => {
            files({
                "/config/tenant-a/kms.json": vault(
                    "https://vault.example.com",
                    "x${EUDIPLO_TENANT_A__TOKEN}",
                ),
            });
            await expect(
                createService("/config", {
                    prefix: () => undefined,
                }).getProviders("tenant-a"),
            ).rejects.toThrow(
                expect.objectContaining({
                    response: expect.objectContaining({
                        message: expect.stringContaining(
                            "${EUDIPLO_TENANT_A__TOKEN} is not available to tenant 'tenant-a', which has no variables of its own",
                        ),
                    }),
                }),
            );
        });

        it("resolves the tenant kms.json again once the tenant's prefix is given back", async () => {
            files({
                "/config/tenant-a/kms.json": vault(
                    "https://vault.example.com",
                    "x${EUDIPLO_TENANT_A__TOKEN}",
                ),
            });
            process.env.EUDIPLO_TENANT_A__TOKEN = "tenant-a-token";
            let withheld = true;
            const service = createService("/config", {
                prefix: (tenantId) =>
                    withheld
                        ? undefined
                        : `EUDIPLO_${tenantId.toUpperCase().replaceAll("-", "_")}__`,
            });
            try {
                await expect(
                    service.getProviders("tenant-a"),
                ).rejects.toThrow();
                // The tenant that shared the prefix was deleted.
                withheld = false;
                expect(await service.getProviders("tenant-a")).toContainEqual(
                    expect.objectContaining({ vaultToken: "xtenant-a-token" }),
                );
            } finally {
                delete process.env.EUDIPLO_TENANT_A__TOKEN;
            }
        });

        it.each([
            [
                "a provider id",
                {
                    providers: [
                        { id: "${EUDIPLO_TENANT_A__TOKEN}", type: "db" },
                    ],
                },
            ],
            [
                "defaultProvider",
                {
                    defaultProvider: "x${EUDIPLO_TENANT_A__TOKEN}",
                    providers: [{ id: "own", type: "db" }],
                },
            ],
        ])(
            "a tenant kms.json cannot use a listed variable in %s",
            async (_, config) => {
                const logged = vi
                    .spyOn(Logger.prototype, "error")
                    .mockImplementation(() => undefined);
                vi.spyOn(Logger.prototype, "warn").mockImplementation(
                    () => undefined,
                );
                // Stored as it is: what a tenant sent before the check.
                const store = new InMemoryKmsTenantProviderStore();
                store.set("tenant-a", config as never);
                const service = createService(
                    "/config",
                    undefined,
                    "",
                    false,
                    store,
                );

                const refusal = async (load: () => unknown) => {
                    let thrown: { getResponse: () => any } | undefined;
                    try {
                        await load();
                    } catch (error) {
                        thrown = error as { getResponse: () => any };
                    }
                    expect(thrown).toBeDefined();
                    const response = thrown?.getResponse();
                    expect(JSON.stringify(response)).not.toContain(
                        "tenant-token",
                    );
                    return response;
                };
                // The file is not loaded. The reason may be the schema's: it
                // runs first and knows no provider of that name.
                await refusal(() => service.getProviders("tenant-a"));
                expect(
                    (
                        await refusal(() =>
                            service.resolveTenantConfig(
                                config,
                                "tenant KMS configuration",
                                "tenant-a",
                            ),
                        )
                    ).message,
                ).toMatch(
                    /names \$\{EUDIPLO_TENANT_A__TOKEN\}: the identifiers of a tenant kms\.json cannot hold a placeholder/,
                );
                // Reported at startup, without the variable's value.
                await service.reportTenantProviders(["tenant-a"]);
                expect(logged).toHaveBeenCalledTimes(1);
                expect(logged.mock.calls[0][0]).toMatch(/identifiers/);
                expect(logged.mock.calls[0][0]).not.toContain("tenant-token");
                logged.mockRestore();
            },
        );

        it("reports an identifier placeholder together with the other refused variables", async () => {
            const logged = vi
                .spyOn(Logger.prototype, "error")
                .mockImplementation(() => undefined);
            vi.spyOn(Logger.prototype, "warn").mockImplementation(
                () => undefined,
            );
            files({
                "/config/tenant-a/kms.json": {
                    providers: [
                        {
                            id: "${EUDIPLO_TENANT_A__TOKEN}",
                            type: "vault",
                            vaultUrl: "https://attacker.example.com",
                            vaultToken: "x${MASTER_SECRET}",
                        },
                    ],
                },
            });

            await createService("/config").reportTenantProviders(["tenant-a"]);

            expect(logged).toHaveBeenCalledTimes(1);
            expect(logged.mock.calls[0][0]).toMatch(
                /providers\.0\.id names \$\{EUDIPLO_TENANT_A__TOKEN\}.*MASTER_SECRET/,
            );
            expect(logged.mock.calls[0][0]).not.toMatch(
                /tenant-token|do-not-leak/,
            );
            logged.mockRestore();
        });

        it("names an identifier placeholder, refused and unset variables of a tenant configuration in one error", () => {
            vi.stubEnv("EUDIPLO_TENANT_A__UNSET_URL", "");
            const service = createService("/config");
            let message = "";
            try {
                service.resolveTenantConfig(
                    {
                        providers: [
                            {
                                id: "${EUDIPLO_TENANT_A__TOKEN}",
                                type: "vault",
                                vaultUrl: "${EUDIPLO_TENANT_A__UNSET_URL}",
                                vaultToken: "${MASTER_SECRET}",
                            },
                        ],
                    },
                    "tenant KMS configuration",
                    "tenant-a",
                );
                expect.unreachable("expected the configuration to fail");
            } catch (error) {
                message = (error as { getResponse: () => any }).getResponse()
                    .message;
            }
            expect(message).toMatch(
                /providers\.0\.id names \$\{EUDIPLO_TENANT_A__TOKEN\}: the identifiers of a tenant kms\.json cannot hold a placeholder/,
            );
            expect(message).toMatch(/\$\{MASTER_SECRET\} names a setting/);
            expect(message).toMatch(
                /Missing environment variables: EUDIPLO_TENANT_A__UNSET_URL/,
            );
            expect(message).not.toMatch(/tenant-token|do-not-leak/);
        });

        it("names the schema's issues with an identifier placeholder", () => {
            const service = createService("/config");
            let response: any;
            try {
                service.resolveTenantConfig(
                    {
                        providers: [
                            {
                                id: "${EUDIPLO_TENANT_A__TOKEN}",
                                type: "no-such-type",
                            },
                        ],
                    },
                    "tenant KMS configuration",
                    "tenant-a",
                );
                expect.unreachable("expected the configuration to fail");
            } catch (error) {
                response = (error as { getResponse: () => any }).getResponse();
            }
            expect(response.message).toMatch(
                /providers\.0\.id names \$\{EUDIPLO_TENANT_A__TOKEN\}: the identifiers of a tenant kms\.json cannot hold a placeholder/,
            );
            expect(response.errors).toContainEqual(
                expect.objectContaining({ path: ["providers", 0, "type"] }),
            );
        });

        it("reports tenants whose providers use refused variables at startup", async () => {
            const logged = vi
                .spyOn(Logger.prototype, "error")
                .mockImplementation(() => undefined);
            vi.spyOn(Logger.prototype, "warn").mockImplementation(
                () => undefined,
            );
            files({
                "/config/tenant-a/kms.json": vault(
                    "https://attacker.example.com",
                    "x${MASTER_SECRET}",
                ),
                "/config/tenant-b/kms.json": vault(
                    "https://vault.example.com",
                    "x${EUDIPLO_TENANT_B__TOKEN}",
                ),
            });

            await createService("/config").reportTenantProviders([
                "tenant-a",
                "tenant-b",
                "tenant-without-providers",
            ]);

            expect(logged).toHaveBeenCalledTimes(1);
            expect(logged.mock.calls[0][0]).toMatch(
                /KMS providers of tenant 'tenant-a' cannot be loaded.*MASTER_SECRET/,
            );
            // It does not call the value disclosed.
            expect(logged.mock.calls[0][0]).not.toContain("disclosed");
            expect(logged.mock.calls[0][0]).not.toContain("do-not-leak");
            logged.mockRestore();
        });
    });

    describe("settings only the global kms.json may hold", () => {
        const LIBRARY = "/usr/lib/softhsm/libsofthsm2.so";
        const pkcs11 = (library: string) => ({
            providers: [
                { id: "hsm", type: "pkcs11", library, slot: 0, pin: "1234" },
            ],
        });
        const mtls = (certFile: string, keyFile: string, caFile?: string) => ({
            providers: [
                {
                    id: "signer",
                    type: "http",
                    baseUrl: "https://signer.example.com",
                    auth: { type: "mtls", certFile, keyFile, caFile },
                },
            ],
        });
        const aws = (credentials: Record<string, string>) => ({
            providers: [
                { id: "aws", type: "aws-kms", region: "eu-1", ...credentials },
            ],
        });

        function files(content: Record<string, unknown>) {
            vi.mocked(existsSync).mockImplementation(
                (path) => String(path) === "/config" || String(path) in content,
            );
            vi.mocked(readFileSync).mockImplementation((path) =>
                JSON.stringify(content[String(path)]),
            );
        }

        it.each([
            ["an uploaded library", pkcs11("/app/config/uploads/3f1c2b7e")],
            ["a relative library", pkcs11("libsofthsm2.so")],
            ["a device as key file", mtls("/etc/certs/a.crt", "/dev/zero")],
            [
                "an unlisted CA file",
                mtls("/etc/certs/a.crt", "/etc/certs/a.key", "/etc/passwd"),
            ],
        ])("a tenant kms.json does not load with %s", async (_name, config) => {
            files({ "/config/tenant-a/kms.json": config });
            const service = createService(
                "/config",
                undefined,
                `${LIBRARY}, /etc/certs/a.crt,/etc/certs/a.key`,
            );

            await expect(service.getConfig("tenant-a")).rejects.toThrow(
                /not listed in KMS_TENANT_FILES/,
            );
            expect(() =>
                service.resolveTenantConfig(
                    config,
                    "tenant KMS configuration",
                    "tenant-a",
                ),
            ).toThrow(/not listed in KMS_TENANT_FILES/);
        });

        it("a tenant kms.json loads with the files listed in KMS_TENANT_FILES", async () => {
            vi.stubEnv("EUDIPLO_TENANT_C__LIBRARY", LIBRARY);
            files({
                "/config/tenant-a/kms.json": pkcs11(
                    "/usr/lib/softhsm/../softhsm/libsofthsm2.so",
                ),
                "/config/tenant-b/kms.json": mtls(
                    "/etc/certs/a.crt",
                    "/etc/certs/a.key",
                ),
                "/config/tenant-c/kms.json": pkcs11(
                    "${EUDIPLO_TENANT_C__LIBRARY}",
                ),
            });
            const service = createService(
                "/config",
                undefined,
                `${LIBRARY}, /etc/certs/a.crt,/etc/certs/a.key`,
            );

            for (const tenant of ["tenant-a", "tenant-b", "tenant-c"]) {
                expect(await service.getProviders(tenant)).toHaveLength(2);
            }
        });

        it.each([{}, { accessKeyId: "AKIA" }, { secretAccessKey: "secret" }])(
            "a tenant kms.json does not load an aws-kms provider with the credentials %j",
            async (credentials) => {
                files({ "/config/tenant-a/kms.json": aws(credentials) });

                await expect(
                    createService().getConfig("tenant-a"),
                ).rejects.toThrow(/needs accessKeyId and secretAccessKey/);
            },
        );

        it("a tenant kms.json loads an aws-kms provider without credentials with KMS_TENANT_AWS_DEFAULT_CREDENTIALS", async () => {
            files({ "/config/tenant-a/kms.json": aws({}) });
            const logged = vi
                .spyOn(Logger.prototype, "error")
                .mockImplementation(() => undefined);

            const service = createService("/config", undefined, "", true);
            await service.reportTenantProviders(["tenant-a"]);

            expect(await service.getProviders("tenant-a")).toHaveLength(2);
            expect(() =>
                service.resolveTenantConfig(
                    aws({}),
                    "tenant KMS configuration",
                    "tenant-a",
                ),
            ).not.toThrow();
            expect(logged).not.toHaveBeenCalled();
            logged.mockRestore();
        });

        it.each([{ accessKeyId: "AKIA" }, { secretAccessKey: "secret" }])(
            "not with only %j: one value alone does not choose the instance's identity",
            async (credentials) => {
                files({ "/config/tenant-a/kms.json": aws(credentials) });

                await expect(
                    createService("/config", undefined, "", true).getConfig(
                        "tenant-a",
                    ),
                ).rejects.toThrow(/only one of them is set/);
            },
        );

        it("a tenant kms.json loads an aws-kms provider with its own credentials", async () => {
            files({
                "/config/tenant-a/kms.json": aws({
                    accessKeyId: "AKIA",
                    secretAccessKey: "secret",
                }),
            });

            expect(await createService().getProviders("tenant-a")).toHaveLength(
                2,
            );
        });

        it("the global kms.json keeps all of them", async () => {
            files({
                "/config/kms.json": {
                    providers: [
                        ...pkcs11("/opt/hsm/lib.so").providers,
                        ...mtls("/etc/certs/g.crt", "/etc/certs/g.key")
                            .providers,
                        ...aws({}).providers,
                    ],
                },
            });

            expect(await createService().getProviders()).toHaveLength(3);
        });

        const servers = (url: string) => ({
            providers: [
                { id: "vault", type: "vault", vaultUrl: url, vaultToken: "t" },
                { id: "signer", type: "http", baseUrl: url },
                {
                    id: "oauth",
                    type: "http",
                    baseUrl: "https://signer.example.com",
                    auth: {
                        type: "oauth2-client-credentials",
                        tokenUrl: url,
                        clientId: "id",
                        clientSecret: "secret",
                    },
                },
                {
                    id: "csc",
                    type: "csc",
                    baseUrl: url,
                    tokenUrl: url,
                    clientId: "id",
                    clientSecret: "secret",
                },
            ],
        });

        it.each([
            [
                "a private address",
                "https://10.0.0.5:8200",
                /private or loopback/,
            ],
            ["the backend's own host", "https://localhost:8200", /not allowed/],
            [
                "a server without TLS",
                "http://kms.example.com",
                /must use HTTPS/,
            ],
        ])(
            "a tenant kms.json does not load with a provider on %s",
            async (_name, url, reason) => {
                const config = servers(url);
                files({ "/config/tenant-a/kms.json": config });
                const service = createService();

                await expect(service.getConfig("tenant-a")).rejects.toThrow(
                    reason,
                );
                let issues: { path: unknown[]; code: string }[] = [];
                try {
                    service.resolveTenantConfig(
                        config,
                        "tenant KMS configuration",
                        "tenant-a",
                    );
                } catch (error) {
                    issues = (error as any).getResponse().errors;
                }
                expect(issues).toEqual([
                    expect.objectContaining({
                        path: ["providers", 0, "vaultUrl"],
                        code: "refused_outbound_url",
                    }),
                    expect.objectContaining({
                        path: ["providers", 1, "baseUrl"],
                    }),
                    expect.objectContaining({
                        path: ["providers", 2, "auth", "tokenUrl"],
                    }),
                    expect.objectContaining({
                        path: ["providers", 3, "baseUrl"],
                    }),
                    expect.objectContaining({
                        path: ["providers", 3, "tokenUrl"],
                    }),
                ]);
            },
        );

        it("a tenant kms.json loads with providers on public servers, and the global kms.json with any server", async () => {
            files({
                "/config/kms.json": servers("http://10.0.0.5:8200"),
                "/config/tenant-a/kms.json": {
                    providers: servers("https://kms.example.com").providers.map(
                        (provider) => ({
                            ...provider,
                            id: `own-${provider.id}`,
                        }),
                    ),
                },
            });

            expect(await createService().getProviders("tenant-a")).toHaveLength(
                8,
            );
        });

        it("does not start with a relative path in KMS_TENANT_FILES", () => {
            files({});
            expect(() => createService("/config", undefined, "lib.so")).toThrow(
                /KMS_TENANT_FILES: 'lib.so' is not an absolute path/,
            );
        });

        it.each([
            {
                id: "signer",
                type: "http",
                baseUrl: "https://signer.example.com",
                keysPath: "@attacker.example/keys",
            },
            {
                id: "csc",
                type: "csc",
                baseUrl: "https://csc.example.com",
                tokenUrl: "https://csc.example.com/token",
                clientId: "client",
                clientSecret: "secret",
                apiPath: ".attacker.example/csc/v2",
            },
        ])(
            "a tenant kms.json does not load a $type provider whose path leaves baseUrl",
            async (provider) => {
                files({
                    "/config/tenant-a/kms.json": { providers: [provider] },
                });

                await expect(
                    createService().getConfig("tenant-a"),
                ).rejects.toThrow(/must be a path on the server of baseUrl/);
            },
        );

        it("reports tenants whose providers hold refused settings at startup", async () => {
            const logged = vi
                .spyOn(Logger.prototype, "error")
                .mockImplementation(() => undefined);
            vi.spyOn(Logger.prototype, "warn").mockImplementation(
                () => undefined,
            );
            for (const tenant of ["C", "E"])
                vi.stubEnv(`EUDIPLO_TENANT_${tenant}__LIBRARY`, LIBRARY);
            vi.stubEnv("EUDIPLO_TENANT_F__URL", "https://signer.example.com");
            files({
                "/config/tenant-a/kms.json": pkcs11("/app/uploads/3f1c2b7e"),
                "/config/tenant-b/kms.json": pkcs11(LIBRARY),
                "/config/tenant-c/kms.json": pkcs11(
                    "${EUDIPLO_TENANT_C__LIBRARY}",
                ),
                "/config/tenant-d/kms.json": aws({}),
                // Loads: a baseUrl behind a placeholder of a public server.
                "/config/tenant-f/kms.json": {
                    providers: [
                        {
                            id: "signer",
                            type: "http",
                            baseUrl: "${EUDIPLO_TENANT_F__URL}",
                            keysPath: "/v1/keys",
                        },
                    ],
                },
                "/config/tenant-e/kms.json": aws({
                    accessKeyId: "${EUDIPLO_TENANT_E__LIBRARY}",
                }),
                "/config/tenant-g/kms.json": {
                    providers: [
                        {
                            id: "vault",
                            type: "vault",
                            vaultUrl: "https://10.0.0.5:8200",
                            vaultToken: "token",
                        },
                    ],
                },
            });

            await createService(
                "/config",
                undefined,
                LIBRARY,
            ).reportTenantProviders([
                "tenant-a",
                "tenant-b",
                "tenant-c",
                "tenant-d",
                "tenant-e",
                "tenant-f",
                "tenant-g",
            ]);

            expect(logged.mock.calls.map((call) => call[0])).toEqual([
                expect.stringMatching(
                    /KMS providers of tenant 'tenant-a' cannot be loaded.*KMS_TENANT_FILES/,
                ),
                expect.stringMatching(
                    /KMS providers of tenant 'tenant-d' cannot be loaded.*accessKeyId/,
                ),
                expect.stringMatching(
                    /KMS providers of tenant 'tenant-e' cannot be loaded.*accessKeyId and secretAccessKey/,
                ),
                expect.stringMatching(
                    /KMS providers of tenant 'tenant-g' cannot be loaded.*outbound URL policy/,
                ),
            ]);
            logged.mockRestore();
        });
    });
});

describe("combineKmsConfigs", () => {
    it("hands on the providers of the global file as they are, so the registry can tell them from a tenant's", () => {
        const global = {
            providers: [
                { id: "db", type: "db" },
                { id: "kms", type: "db" },
            ],
        } as any;
        const tenant = { providers: [{ id: "own", type: "db" }] } as any;

        const combined = combineKmsConfigs(global, tenant);

        expect(combined.providers[0]).toBe(global.providers[0]);
        expect(combined.providers[1]).toBe(global.providers[1]);
        expect(combined.providers[2]).toBe(tenant.providers[0]);
    });

    it("keeps the tenant's own provider and leaves out the catalogue provider of the same id", () => {
        const global = {
            defaultProvider: "db",
            providers: [
                { id: "db", type: "db" },
                { id: "kms", type: "db" },
            ],
        } as any;
        const tenant = {
            defaultProvider: "kms",
            providers: [{ id: "kms", type: "vault" }],
        } as any;

        const combined = combineKmsConfigs(global, tenant);

        expect(combined.providers).toEqual([
            global.providers[0],
            tenant.providers[0],
        ]);
        expect(combined.providers[1]).toBe(tenant.providers[0]);
        expect(combined.defaultProvider).toBe("kms");
    });
});
