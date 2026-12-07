import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", () => ({
    existsSync: vi.fn(),
    mkdirSync: vi.fn(),
    readdirSync: vi.fn(() => []),
    readFileSync: vi.fn(),
    rmSync: vi.fn(),
}));

vi.mock("@eudiplo/config-format/config-io.js", () => ({
    atomicWriteFileSync: vi.fn(),
}));

import { existsSync, readFileSync } from "node:fs";
import { NAMESPACES_BY_TENANT_ID } from "@eudiplo/config-format/secret-policy.js";
import { BadRequestException, Logger } from "@nestjs/common";
import { FileKmsTenantProviderStore } from "../../../../test/key/kms-tenant-provider.store.fake.js";
import { OutboundUrlPolicyService } from "../../../webhook/outbound-url-policy.service.js";
import { KmsConfigService } from "./kms-config.service.js";
import { KmsKeyOwnershipService } from "./kms-key-ownership.service.js";
import { KmsProviderRegistry } from "./kms-provider.registry.js";
import { KmsTenantConfigService } from "./kms-tenant-config.service.js";
import type { KmsTenantProviderStore } from "./kms-tenant-provider.store.js";

/**
 * The global kms.json as the operator's catalogue: `tenants` of a provider
 * decide which tenants see it, in every lookup.
 */
describe("KMS catalogue tenants", () => {
    const vault = (id: string, extra: Record<string, unknown> = {}) => ({
        id,
        type: "vault",
        vaultUrl: "https://vault.example",
        vaultToken: "global-token",
        ...extra,
    });
    const catalogue = {
        providers: [
            { id: "db", type: "db" },
            vault("shared"),
            vault("hsm", { tenants: ["tenant-a", "tenant-c"] }),
        ],
    };
    let files: Record<string, unknown>;

    beforeEach(() => {
        vi.clearAllMocks();
        files = { "/config/kms.json": catalogue };
        vi.mocked(existsSync).mockImplementation(
            (path) => String(path) === "/config" || String(path) in files,
        );
        vi.mocked(readFileSync).mockImplementation((path) => {
            const content = files[String(path)];
            if (content === undefined) {
                throw Object.assign(new Error("missing"), { code: "ENOENT" });
            }
            return typeof content === "string"
                ? content
                : JSON.stringify(content);
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function setup(keyChains: Array<Record<string, unknown>> = []) {
        const configService = {
            get: vi.fn((key: string) =>
                key === "CONFIG_FOLDER" ? "/config" : undefined,
            ),
        };
        // The tenants' stored configurations: the files the test sets.
        const store = new FileKmsTenantProviderStore(
            "/config",
        ) as unknown as KmsTenantProviderStore;
        const kmsConfig = new KmsConfigService(
            configService as never,
            new OutboundUrlPolicyService(configService as never),
            NAMESPACES_BY_TENANT_ID,
            store,
        );
        const registry = new KmsProviderRegistry(
            kmsConfig,
            {} as never,
            { safeLookup: () => undefined } as never,
        );
        registry.onModuleInit();
        const find = vi.fn(async ({ where }: { where: any }) =>
            keyChains.filter(
                (keyChain) =>
                    (where.tenantId === undefined ||
                        keyChain.tenantId === where.tenantId) &&
                    (typeof where.kmsProvider === "string"
                        ? keyChain.kmsProvider === where.kmsProvider
                        : where.kmsProvider._value.includes(
                              keyChain.kmsProvider,
                          )),
            ),
        );
        const ownership = new KmsKeyOwnershipService(
            { find } as never,
            kmsConfig,
        );
        const tenantConfig = new KmsTenantConfigService(
            store,
            kmsConfig,
            registry,
        );
        return { kmsConfig, registry, ownership, tenantConfig, find };
    }

    const ids = (providers: { id?: string; name?: string }[]) =>
        providers.map((provider) => provider.id ?? provider.name);

    describe("visibility", () => {
        it("gives a provider with tenants only to those tenants", async () => {
            const { kmsConfig } = setup();

            expect(ids(await kmsConfig.getProviders("tenant-a"))).toEqual([
                "db",
                "shared",
                "hsm",
            ]);
            expect(ids(await kmsConfig.getProviders("tenant-b"))).toEqual([
                "db",
                "shared",
            ]);
            expect(ids(kmsConfig.getCatalogue("tenant-b").providers)).toEqual([
                "db",
                "shared",
            ]);
        });

        it("gives every provider to calls without a tenant", async () => {
            const { kmsConfig, registry } = setup();

            expect(ids(await kmsConfig.getProviders())).toEqual([
                "db",
                "shared",
                "hsm",
            ]);
            expect((await registry.resolve("hsm")).providerId).toBe("hsm");
        });

        it("lists and checks only the providers of the tenant", async () => {
            const { registry } = setup();
            vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});

            expect(ids((await registry.list("tenant-a")).providers)).toEqual([
                "db",
                "shared",
                "hsm",
            ]);
            expect(ids((await registry.list("tenant-b")).providers)).toEqual([
                "db",
                "shared",
            ]);
            const health = registry.health("tenant-b");
            await expect(health).resolves.toHaveLength(2);
            expect(
                (await health).map((entry) => entry.providerId),
            ).not.toContain("hsm");
        });

        it("answers for a provider of another tenant as for an unknown one", async () => {
            const { registry } = setup();
            const message = async (id: string) => {
                try {
                    await registry.resolve(id, "tenant-b");
                } catch (error) {
                    expect(error).toBeInstanceOf(BadRequestException);
                    return (error as Error).message;
                }
                return expect.unreachable();
            };

            expect(await message("hsm")).toBe(
                "Unknown KMS provider 'hsm'. Configured providers: db, shared",
            );
            expect((await message("hsm")).replace("'hsm'", "'x'")).toBe(
                await message("x"),
            );
            await expect(
                registry.resolveWithTenantFile("hsm", "tenant-b"),
            ).rejects.toThrow("Unknown KMS provider 'hsm'");
        });

        it("shows the tenant's providers of the catalogue without their tenants", async () => {
            const { tenantConfig } = setup();

            const forA = await tenantConfig.getEffectiveConfigView("tenant-a");
            const forB = await tenantConfig.getEffectiveConfigView("tenant-b");

            expect(ids(forA.providers)).toEqual(["db", "shared", "hsm"]);
            expect(ids(forB.providers)).toEqual(["db", "shared"]);
            expect(JSON.stringify([forA, forB])).not.toMatch(
                /tenants|tenant-c|global-token/,
            );
        });

        it("keeps an assigned catalogue provider the operator's, not the tenant's own", async () => {
            const { kmsConfig, registry } = setup();

            // The global file's object, which the registry tells from a
            // tenant's provider: instance scope and the unbound HTTP client.
            const global = (await kmsConfig.getProviders()).find(
                (provider) => provider.id === "hsm",
            );
            expect(
                (await kmsConfig.getProviders("tenant-a")).find(
                    (provider) => provider.id === "hsm",
                ),
            ).toBe(global);
            expect(
                ((await registry.resolve("hsm", "tenant-a")) as any).http,
            ).toBe(((await registry.resolve("hsm")) as any).http);
        });

        it("keeps a provider of the tenant's own with the ID of an assigned catalogue provider, which it hides", async () => {
            files["/config/tenant-a/kms.json"] = {
                providers: [
                    vault("hsm", {
                        vaultUrl: "https://tenant-a.example",
                        vaultToken: "own-token",
                    }),
                ],
            };
            const { kmsConfig, registry, tenantConfig } = setup();

            const providers = await kmsConfig.getProviders("tenant-a");
            expect(providers.filter((p) => p.id === "hsm")).toEqual([
                expect.objectContaining({
                    vaultUrl: "https://tenant-a.example",
                }),
            ]);
            expect(
                await kmsConfig.hiddenCatalogueProviders("tenant-a"),
            ).toEqual(["hsm"]);
            // The tenant's HTTP client, not the operator's.
            expect(
                ((await registry.resolve("hsm", "tenant-a")) as any).http,
            ).not.toBe(((await registry.resolve("hsm")) as any).http);
            expect(
                (
                    await tenantConfig.getEffectiveConfigView("tenant-a")
                ).providers.filter((p) => p.id === "hsm"),
            ).toEqual([
                expect.objectContaining({
                    vaultUrl: "https://tenant-a.example",
                }),
            ]);
        });

        it("keeps a provider of the tenant's file with the ID of a catalogue provider it is not assigned", async () => {
            files["/config/tenant-b/kms.json"] = {
                providers: [
                    vault("hsm", {
                        vaultUrl: "https://tenant-b.example",
                        vaultToken: "own-token",
                    }),
                ],
            };
            const { kmsConfig, registry, tenantConfig } = setup();

            const provider = (await kmsConfig.getProviders("tenant-b")).find(
                (candidate) => candidate.id === "hsm",
            );
            expect(provider).toMatchObject({
                vaultUrl: "https://tenant-b.example",
            });
            expect(provider).not.toHaveProperty("tenants");
            expect((await registry.resolve("hsm", "tenant-b")).providerId).toBe(
                "hsm",
            );
            expect(
                await kmsConfig.isUnassignedCatalogueProvider(
                    "hsm",
                    "tenant-b",
                ),
            ).toBe(false);
            // It hides nothing: the catalogue gives tenant-b no 'hsm'.
            expect(
                await kmsConfig.hiddenCatalogueProviders("tenant-b"),
            ).toEqual([]);
            expect(
                (
                    await tenantConfig.getEffectiveConfigView("tenant-b")
                ).providers.find((candidate) => candidate.id === "hsm"),
            ).toMatchObject({ vaultUrl: "https://tenant-b.example" });
        });
    });

    describe("a tenant kms.json with tenants", () => {
        it("is refused with the reason", async () => {
            files["/config/tenant-b/kms.json"] = {
                providers: [vault("own", { tenants: ["tenant-b"] })],
            };
            vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
            const { kmsConfig } = setup();

            await expect(kmsConfig.getProviders("tenant-b")).rejects.toThrow(
                "tenants is a setting of the global kms.json",
            );
        });

        it("is refused for a write through the API and in a plan", async () => {
            const { tenantConfig } = setup();
            const config = {
                providers: [vault("own", { tenants: ["tenant-b"] })],
            } as never;

            await expect(
                tenantConfig.saveTenantConfig("tenant-b", config),
            ).rejects.toThrow("tenants is a setting of the global kms.json");
            await expect(
                tenantConfig.refusedSetting("tenant-b", config),
            ).resolves.toEqual({
                code: "KMS_SETTING_REFUSED",
                message: expect.stringContaining(
                    "tenants is a setting of the global kms.json",
                ),
            });
        });

        it("is reported at startup", async () => {
            files["/config/tenant-b/kms.json"] = {
                providers: [vault("own", { tenants: ["tenant-b"] })],
            };
            vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
            const logged = vi
                .spyOn(Logger.prototype, "error")
                .mockImplementation(() => {});

            await setup().kmsConfig.reportTenantProviders([
                "tenant-a",
                "tenant-b",
            ]);

            expect(logged).toHaveBeenCalledTimes(1);
            expect(logged).toHaveBeenCalledWith(
                expect.stringMatching(
                    /KMS providers of tenant 'tenant-b' cannot be loaded.*tenants is a setting of the global kms\.json/,
                ),
            );
        });
    });

    describe("the default provider", () => {
        it("refuses a global file whose default provider lists tenants, naming it", () => {
            files["/config/kms.json"] = {
                defaultProvider: "hsm",
                providers: [vault("hsm", { tenants: ["tenant-a"] })],
            };
            vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});

            expect(() => setup()).toThrow(
                "('hsm') is the default provider and must be usable by every tenant",
            );
        });

        it("gives every tenant the global default", async () => {
            files["/config/kms.json"] = {
                defaultProvider: "shared",
                providers: [vault("shared"), vault("hsm", { tenants: ["a"] })],
            };
            const { kmsConfig } = setup();

            expect(await kmsConfig.getDefaultProviderId("tenant-b")).toBe(
                "shared",
            );
            expect(await kmsConfig.getDefaultProviderId("a")).toBe("shared");
        });
    });

    describe("key chains of a tenant no longer assigned", () => {
        const keyChains = [
            { id: "signer", tenantId: "tenant-b", kmsProvider: "hsm" },
            { id: "ok", tenantId: "tenant-a", kmsProvider: "hsm" },
            { id: "rows", tenantId: "tenant-b", kmsProvider: "db" },
        ];

        it("fail their key operations naming the provider", async () => {
            const { registry } = setup();

            await expect(
                registry.resolveForKeyChain({
                    kmsProvider: "hsm",
                    tenantId: "tenant-b",
                }),
            ).rejects.toThrow(
                "KMS provider 'hsm' of the global kms.json is not assigned to tenant 'tenant-b'",
            );
            expect(
                (
                    await registry.resolveForKeyChain({
                        kmsProvider: "hsm",
                        tenantId: "tenant-a",
                    })
                ).providerId,
            ).toBe("hsm");
            await expect(
                registry.resolveForKeyChain({
                    kmsProvider: "gone",
                    tenantId: "tenant-b",
                }),
            ).rejects.toThrow("Unknown KMS provider 'gone'");
        });

        it("are logged once at startup", async () => {
            const { ownership } = setup(keyChains);
            const warned = vi
                .spyOn(Logger.prototype, "warn")
                .mockImplementation(() => {});

            await ownership.onApplicationBootstrap();

            expect(warned).toHaveBeenCalledTimes(1);
            expect(warned).toHaveBeenCalledWith(
                expect.stringMatching(
                    /^Key chain 'signer': KMS provider 'hsm' .* not assigned to tenant 'tenant-b'/,
                ),
            );
        });

        it("give the reason of the tenant's own providers when they do not load", async () => {
            files["/config/tenant-b/kms.json"] = {
                providers: [vault("own", { vaultToken: "x${MASTER_SECRET}" })],
            };
            const { registry } = setup();
            vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});

            let message = "";
            try {
                await registry.resolveForKeyChain({
                    kmsProvider: "hsm",
                    tenantId: "tenant-b",
                });
            } catch (error) {
                message = (error as Error).message;
            }
            expect(message).toContain(
                "KMS configuration of tenant 'tenant-b': ${MASTER_SECRET}",
            );
            expect(message).not.toContain("is not assigned");
        });

        it("query nothing at startup when no provider lists tenants", async () => {
            files["/config/kms.json"] = {
                providers: [{ id: "db", type: "db" }, vault("shared")],
            };
            const { ownership, find } = setup(keyChains);

            await ownership.onApplicationBootstrap();

            expect(find).not.toHaveBeenCalled();
        });

        it("refuse no key by ownership: the unknown provider is reported instead", async () => {
            const { ownership } = setup(keyChains);

            await expect(
                ownership.refusedExternalKeys("tenant-b", "hsm", ["other"]),
            ).resolves.toBeUndefined();
            await expect(
                ownership.refusedExternalKeys("tenant-a", "hsm", ["other"]),
            ).resolves.toContain("is not a key of this tenant");
        });
    });

    describe("a tenant's own provider with a host-bound setting, stored before 11.0", () => {
        const hsm = {
            id: "hsm",
            type: "pkcs11",
            library: "/usr/lib/softhsm/libsofthsm2.so",
            slot: 0,
            pin: "1234",
        };

        it("fails the key operations on it with the reason; the tenant's other providers keep working", async () => {
            files["/config/tenant-b/kms.json"] = {
                providers: [hsm, vault("own")],
            };
            const { registry } = setup();

            for (const resolve of [
                () => registry.resolve("hsm", "tenant-b"),
                () =>
                    registry.resolveForKeyChain({
                        kmsProvider: "hsm",
                        tenantId: "tenant-b",
                    }),
            ]) {
                const refused = await resolve().catch((error) => error);
                expect(refused).toBeInstanceOf(BadRequestException);
                expect(refused.message).toMatch(
                    /^KMS provider 'hsm' of tenant 'tenant-b' is a pkcs11 provider: .*adds a provider with the same id 'hsm' to the global kms\.json, lists only 'tenant-b' in its tenants, and then removes the provider from the tenant's KMS configuration/,
                );
                // Not the message for a catalogue provider of another tenant.
                expect(refused.message).not.toContain("is not assigned");
            }
            expect((await registry.resolve("own", "tenant-b")).providerId).toBe(
                "own",
            );
            expect((await registry.resolve("db", "tenant-b")).providerId).toBe(
                "db",
            );
            expect(
                (await registry.list("tenant-b")).providers.map((p) => p.name),
            ).toEqual(["db", "shared", "own"]);
        });

        it("hides the catalogue provider the operator assigns with its id until the tenant's entry is removed", async () => {
            files["/config/tenant-a/kms.json"] = { providers: [hsm] };
            const { registry, kmsConfig } = setup();
            const logged = vi
                .spyOn(Logger.prototype, "error")
                .mockImplementation(() => {});

            await expect(registry.resolve("hsm", "tenant-a")).rejects.toThrow(
                /^KMS provider 'hsm' of tenant 'tenant-a' is a pkcs11 provider/,
            );
            await kmsConfig.reportTenantProviders(["tenant-a"]);
            expect(logged.mock.calls.map((call) => call[0])).toEqual([
                expect.stringMatching(
                    /^Tenant 'tenant-a' still has its own KMS provider 'hsm', which cannot be used since 11\.0, and the global kms\.json now assigns it a provider with the same id\. Remove the tenant's own provider/,
                ),
            ]);

            // The tenant's entry goes: its key chains on 'hsm' use the
            // catalogue's provider.
            files["/config/tenant-a/kms.json"] = { providers: [] };
            expect(
                (
                    await registry.resolveForKeyChain({
                        kmsProvider: "hsm",
                        tenantId: "tenant-a",
                    })
                ).type,
            ).toBe("vault");
        });
    });
});
