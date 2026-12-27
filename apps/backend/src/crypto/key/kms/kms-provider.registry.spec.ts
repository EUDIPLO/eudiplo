import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NAMESPACES_BY_TENANT_ID } from "@eudiplo/config-format/secret-policy.js";
import { HttpService } from "@nestjs/axios";
import { Logger } from "@nestjs/common";
import { firstValueFrom, throwError } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryKmsTenantProviderStore } from "../../../../test/key/kms-tenant-provider.store.fake.js";
import { stubSecretReferences } from "../../../../test/secrets/secret-test-sources.js";
import type { SecretUse } from "../../../platform/secrets/domain/secret-use.js";
import { SecretValue } from "../../../platform/secrets/domain/secret-value.js";
import { OutboundUrlPolicyService } from "../../../webhook/outbound-url-policy.service.js";
import type { KmsConfig } from "../schemas/kms-config.schema.js";
import { AwsKmsAdapter } from "./adapters/aws-kms.adapter.js";
import { KmsConfigService } from "./kms-config.service.js";
import {
    KmsProviderRegistry,
    RETIRED_ADAPTER_GRACE_MS,
} from "./kms-provider.registry.js";
import type { KmsTenantProviderStore } from "./kms-tenant-provider.store.js";

describe("KmsProviderRegistry", () => {
    const vaultProvider = (id: string, vaultToken = "token") =>
        ({
            id,
            type: "vault",
            vaultUrl: "https://vault.example",
            vaultToken,
        }) as KmsConfig["providers"][number];
    const globalConfig: KmsConfig = {
        providers: [{ id: "db", type: "db" }, vaultProvider("global-vault")],
    };
    const globalHttp = {};
    const safeLookup = () => undefined;
    function setup() {
        let tenantConfig: KmsConfig = {
            providers: [{ id: "db", type: "db" }],
        };
        const tenantFile: KmsConfig = { providers: [] };
        const registry = new KmsProviderRegistry(
            {
                getGlobalConfig: () => globalConfig,
                getConfig: async (tenantId?: string) =>
                    tenantId ? tenantConfig : globalConfig,
                getTenantSnapshot: async () => ({
                    config: tenantConfig,
                    file: tenantFile,
                    blocked: new Map(),
                }),
            } as never,
            globalHttp as never,
            { safeLookup } as never,
        );
        return {
            registry,
            /** As the configuration service does when the file changed. */
            replaceConfig: (config: KmsConfig) => {
                tenantConfig = config;
            },
        };
    }

    it("answers a blocked tenant provider with its reason, also as the default", async () => {
        const reason = "KMS provider 'hsm' of tenant 't' is a pkcs11 provider";
        const config = {
            defaultProvider: "hsm",
            providers: [{ id: "db", type: "db" }],
        } as KmsConfig;
        const registry = new KmsProviderRegistry(
            {
                getGlobalConfig: () => globalConfig,
                getTenantSnapshot: async () => ({
                    config,
                    file: config,
                    blocked: new Map([["hsm", reason]]),
                }),
            } as never,
            globalHttp as never,
            { safeLookup } as never,
        );

        await expect(registry.resolve("hsm", "t")).rejects.toThrow(reason);
        await expect(registry.getDefault("t")).rejects.toThrow(reason);
        await expect(registry.resolve("other", "t")).rejects.toThrow(
            "Unknown KMS provider 'other'",
        );
        expect((await registry.resolve("db", "t")).providerId).toBe("db");
    });

    it("binds the requests of a tenant file's providers to the outbound URL policy, not those of global providers", async () => {
        const { registry, replaceConfig } = setup();
        const own = [
            vaultProvider("own-vault"),
            { id: "own-http", type: "http", baseUrl: "https://kms.example" },
            {
                id: "own-csc",
                type: "csc",
                baseUrl: "https://csc.example",
                tokenUrl: "https://csc.example/token",
                clientId: "id",
                clientSecret: "secret",
            },
        ] as KmsConfig["providers"];
        // As combineKmsConfigs builds it: global providers as they are.
        replaceConfig({ providers: [...globalConfig.providers, ...own] });
        const httpOf = async (id: string) =>
            ((await registry.resolve(id, "tenant")) as any).http;

        expect(await httpOf("global-vault")).toBe(globalHttp);
        for (const { id } of own) {
            const http = await httpOf(id);
            expect(http).not.toBe(globalHttp);
            expect(http.axiosRef.defaults).toMatchObject({
                lookup: safeLookup,
                httpAgent: false,
                httpsAgent: false,
                maxRedirects: 0,
                proxy: false,
                timeout: 30_000,
                maxContentLength: 1024 * 1024,
                maxBodyLength: 1024 * 1024,
            });
        }
    });

    describe("requests", () => {
        const servers: Server[] = [];
        /** A local server that counts its requests and answers with `reply`. */
        const listen = async (
            reply: (res: ServerResponse) => void = (res) => res.end("{}"),
        ) => {
            const started = { hits: 0, url: "" };
            const server = createServer((_req, res) => {
                started.hits++;
                reply(res);
            });
            servers.push(server);
            await new Promise<void>((resolve) =>
                server.listen(0, "127.0.0.1", resolve),
            );
            started.url = `http://localhost:${(server.address() as AddressInfo).port}`;
            return started;
        };
        /** A registry with one `http` provider in the global and one in the tenant file. */
        const registryFor = (
            baseUrl: string,
            settings: Record<string, string> = {},
        ) => {
            const shared = { id: "global", type: "http", baseUrl };
            const global = { providers: [shared] } as KmsConfig;
            const tenant = {
                providers: [shared, { id: "own", type: "http", baseUrl }],
            } as KmsConfig;
            return new KmsProviderRegistry(
                {
                    getGlobalConfig: () => global,
                    getConfig: async (tenantId?: string) =>
                        tenantId ? tenant : global,
                    getTenantSnapshot: async () => ({
                        config: tenant,
                        file: tenant,
                        blocked: new Map(),
                    }),
                } as never,
                new HttpService(),
                new OutboundUrlPolicyService({
                    get: (key: string, fallback?: unknown) =>
                        settings[key] ?? fallback,
                } as never),
            );
        };
        afterEach(() => {
            for (const server of servers.splice(0)) server.close();
        });

        it("do not reach a private address from a tenant file's provider, but from a global one", async () => {
            const kms = await listen();
            const registry = registryFor(kms.url);

            const health = await registry.health("tenant");

            expect(health).toContainEqual(
                expect.objectContaining({
                    providerId: "own",
                    ok: false,
                    error: expect.stringContaining("private or loopback"),
                }),
            );
            expect(health).toContainEqual(
                expect.objectContaining({ providerId: "global", ok: true }),
            );
            // Only the global provider's request arrived.
            expect(kms.hits).toBe(1);
        });

        it("name the reason of a failed health check for a tenant file's provider, but only log it for a global one", async () => {
            const kms = await listen();
            // Nothing listens on the port any more.
            await new Promise((resolve) => servers.pop()?.close(resolve));
            const address = `ECONNREFUSED 127.0.0.1:${new URL(kms.url).port}`;
            const registry = registryFor(kms.url, {
                OUTBOUND_URL_ALLOW_PRIVATE_NETWORK: "true",
            });
            const warn = vi
                .spyOn(Logger.prototype, "warn")
                .mockImplementation(() => undefined);

            try {
                const health = await registry.health("tenant");

                expect(health).toContainEqual({
                    providerId: "global",
                    type: "http",
                    ok: false,
                    latencyMs: expect.any(Number),
                    error: "the health check of this provider failed; the operator's log names the reason",
                });
                expect(health).toContainEqual(
                    expect.objectContaining({
                        providerId: "own",
                        ok: false,
                        error: expect.stringContaining(address),
                    }),
                );
                expect(warn).toHaveBeenCalledExactlyOnceWith(
                    expect.stringMatching(
                        new RegExp(`KMS provider 'global' .*${address}`),
                    ),
                );
            } finally {
                warn.mockRestore();
            }
        });

        it("end after the deadline when a tenant file's provider trickles its answer", async () => {
            const kms = await listen((res) => {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.write(" ");
                const drip = setInterval(() => res.write(" "), 20);
                res.on("close", () => clearInterval(drip));
            });
            const deadline = AbortSignal.timeout.bind(AbortSignal);
            const timeout = vi
                .spyOn(AbortSignal, "timeout")
                .mockImplementation(() => deadline(100));
            const registry = registryFor(kms.url, {
                OUTBOUND_URL_ALLOW_PRIVATE_NETWORK: "true",
            });
            const own = ((await registry.resolve("own", "tenant")) as any).http;

            await expect(
                firstValueFrom(own.get(`${kms.url}/health`)),
            ).rejects.toMatchObject({ code: "ERR_CANCELED" });
            expect(timeout).toHaveBeenCalledWith(30_000);
            timeout.mockRestore();
        });

        it("do not follow a redirect from a tenant file's provider", async () => {
            const target = await listen();
            const kms = await listen((res) => {
                res.writeHead(302, { Location: `${target.url}/health` });
                res.end();
            });
            const registry = registryFor(kms.url, {
                OUTBOUND_URL_ALLOW_PRIVATE_NETWORK: "true",
            });

            const health = await registry.health("tenant");

            expect(health).toContainEqual(
                expect.objectContaining({ providerId: "own", ok: false }),
            );
            expect(health).toContainEqual(
                expect.objectContaining({ providerId: "global", ok: true }),
            );
            // Both asked the server; only the global provider went on.
            expect(kms.hits).toBe(2);
            expect(target.hits).toBe(1);
        });
    });

    it("keeps a tenant's adapters while its configuration is the same", async () => {
        const { registry } = setup();

        expect(await registry.resolve("db", "tenant")).toBe(
            await registry.resolve("db", "tenant"),
        );
    });

    it("builds the adapters again from a configuration that changed", async () => {
        const { registry, replaceConfig } = setup();
        const before = await registry.resolve("db", "tenant");

        replaceConfig({
            defaultProvider: "second",
            providers: [
                { id: "db", type: "db" },
                { id: "second", type: "db" },
            ],
        });

        expect(await registry.resolve("db", "tenant")).not.toBe(before);
        expect((await registry.getDefault("tenant")).providerId).toBe("second");
        expect(
            (await registry.list("tenant")).providers.map((p) => p.name),
        ).toEqual(["db", "second"]);
    });

    it("resolves an adapter with the tenant file of the same configuration", async () => {
        const { registry } = setup();

        const { adapter, tenantFile } = await registry.resolveWithTenantFile(
            "db",
            "tenant",
        );

        expect(adapter).toBe(await registry.resolve("db", "tenant"));
        expect(tenantFile).toEqual({ providers: [] });
    });

    it("builds them again after the tenant was invalidated", async () => {
        const { registry } = setup();
        const before = await registry.resolve("db", "tenant");

        registry.invalidateTenant("tenant");

        expect(await registry.resolve("db", "tenant")).not.toBe(before);
    });

    describe("with the tenant's providers in the store", () => {
        let folder: string;
        beforeEach(() => {
            folder = mkdtempSync(join(tmpdir(), "kms-registry-"));
            writeFileSync(
                join(folder, "kms.json"),
                JSON.stringify({
                    providers: [
                        { id: "db", type: "db" },
                        vaultProvider("shared"),
                    ],
                }),
            );
        });
        afterEach(() => {
            rmSync(folder, { recursive: true, force: true });
        });

        /** A registry on the real configuration service over `store`. */
        const registryOn = (store: InMemoryKmsTenantProviderStore) => {
            const settings = {
                get: (key: string) =>
                    key === "CONFIG_FOLDER" ? folder : undefined,
            };
            const registry = new KmsProviderRegistry(
                new KmsConfigService(
                    settings as never,
                    new OutboundUrlPolicyService(settings as never),
                    NAMESPACES_BY_TENANT_ID,
                    store as unknown as KmsTenantProviderStore,
                ),
                globalHttp as never,
                { safeLookup } as never,
            );
            registry.onModuleInit();
            return registry;
        };
        const ownVault = (id: string, vaultUrl: string) =>
            ({
                id,
                type: "vault",
                vaultUrl,
                vaultToken: "tenant-token",
            }) as KmsConfig["providers"][number];

        it("fails every key chain of a tenant whose kms.json could not be imported, with the reason", async () => {
            const store = new InMemoryKmsTenantProviderStore();
            store.set("tenant-a", null, "the file is not valid JSON");
            const registry = registryOn(store);

            await expect(
                registry.resolveForKeyChain({
                    kmsProvider: "own",
                    tenantId: "tenant-a",
                }),
            ).rejects.toThrow(/could not be imported.*not valid JSON/);
            // Also on a catalogue provider, whose id the file may have
            // taken for a provider of its own.
            await expect(
                registry.resolveForKeyChain({
                    kmsProvider: "shared",
                    tenantId: "tenant-a",
                }),
            ).rejects.toThrow(/could not be imported/);
        });

        it("uses the providers another process stored, without being told", async () => {
            const store = new InMemoryKmsTenantProviderStore();
            store.set("tenant", {
                providers: [ownVault("first", "https://first.example")],
            });
            const registry = registryOn(store);
            const first = await registry.resolve("first", "tenant");
            expect(first.providerId).toBe("first");

            // Another process replaces the providers; this one is not told.
            store.set("tenant", {
                providers: [ownVault("second", "https://second.example")],
            });

            await expect(registry.resolve("first", "tenant")).rejects.toThrow(
                /Unknown KMS provider 'first'/,
            );
            expect(
                (await registry.resolve("second", "tenant")).providerId,
            ).toBe("second");
        });

        it("keeps the adapters while the stored revision is the same", async () => {
            const store = new InMemoryKmsTenantProviderStore();
            store.set("tenant", {
                providers: [ownVault("own", "https://own.example")],
            });
            const registry = registryOn(store);

            expect(await registry.resolve("own", "tenant")).toBe(
                await registry.resolve("own", "tenant"),
            );
        });

        it("resolves an ID the tenant shares with the catalogue to the tenant's own provider", async () => {
            const store = new InMemoryKmsTenantProviderStore();
            store.set("tenant", {
                providers: [ownVault("shared", "https://tenant-vault.example")],
            });
            const registry = registryOn(store);

            const adapter = (await registry.resolve("shared", "tenant")) as any;

            expect(adapter.vaultUrl).toBe("https://tenant-vault.example");
            expect(adapter.vaultToken).toBe("tenant-token");
            // Sent as the tenant's, under the outbound URL policy.
            expect(adapter.http).not.toBe(globalHttp);
            expect(
                (await registry.list("tenant")).providers.filter(
                    (provider) => provider.name === "shared",
                ),
            ).toHaveLength(1);
            // Another tenant still gets the catalogue's provider.
            const other = (await registry.resolve("shared", "other")) as any;
            expect(other.vaultUrl).toBe("https://vault.example");
            expect(other.http).toBe(globalHttp);
        });
    });

    describe("credentials that are secret references", () => {
        it("say in the health of a global provider that its credentials cannot be read", async () => {
            const { secrets } = stubSecretReferences();
            vi.spyOn(secrets, "valueOf").mockRejectedValue(
                new Error("kv/operator/kms is sealed"),
            );
            const warn = vi
                .spyOn(Logger.prototype, "warn")
                .mockImplementation(() => undefined);
            const global = {
                providers: [vaultProvider("shared", "${env:KMS_TOKEN}")],
            };
            const registry = new KmsProviderRegistry(
                {
                    getGlobalConfig: () => global,
                    getTenantSnapshot: async () => ({
                        config: global,
                        file: null,
                        blocked: new Map(),
                    }),
                } as never,
                globalHttp as never,
                { safeLookup } as never,
                secrets,
            );

            try {
                expect(await registry.health("acme")).toContainEqual({
                    providerId: "shared",
                    type: "vault",
                    ok: false,
                    error: "the credentials of this provider cannot be read",
                });
                // Logged once, by the adapter.
                expect(warn).toHaveBeenCalledExactlyOnceWith(
                    expect.stringContaining("kv/operator/kms is sealed"),
                );
            } finally {
                warn.mockRestore();
            }
        });

        it("only log why the health check of a global provider with readable credentials failed", async () => {
            const { secrets } = stubSecretReferences();
            vi.spyOn(secrets, "valueOf").mockResolvedValue(
                new SecretValue("token"),
            );
            const warn = vi
                .spyOn(Logger.prototype, "warn")
                .mockImplementation(() => undefined);
            const get = vi.fn(() =>
                throwError(
                    () => new Error("connect ECONNREFUSED 10.0.0.5:8200"),
                ),
            );
            const global = {
                providers: [vaultProvider("shared", "${env:KMS_TOKEN}")],
            };
            const registry = new KmsProviderRegistry(
                {
                    getGlobalConfig: () => global,
                    getTenantSnapshot: async () => ({
                        config: global,
                        file: null,
                        blocked: new Map(),
                    }),
                } as never,
                { get } as never,
                { safeLookup } as never,
                secrets,
            );

            try {
                expect(await registry.health("acme")).toContainEqual({
                    providerId: "shared",
                    type: "vault",
                    ok: false,
                    latencyMs: expect.any(Number),
                    error: "the health check of this provider failed; the operator's log names the reason",
                });
                expect(get).toHaveBeenCalledOnce();
                expect(warn).toHaveBeenCalledExactlyOnceWith(
                    expect.stringMatching(
                        /KMS provider 'shared' failed: .*10\.0\.0\.5:8200/,
                    ),
                );
            } finally {
                warn.mockRestore();
            }
        });

        /** The uses the registry asks the policy about, per provider. */
        async function usesOf(
            global: KmsConfig,
            tenantConfig: KmsConfig,
            ids: string[],
        ): Promise<SecretUse[]> {
            const { secrets } = stubSecretReferences();
            const uses: SecretUse[] = [];
            vi.spyOn(secrets, "valueOf").mockImplementation(async (_, use) => {
                uses.push(use);
                throw new Error("stop before any request");
            });
            const registry = new KmsProviderRegistry(
                {
                    getGlobalConfig: () => global,
                    getConfig: async (tenantId?: string) =>
                        tenantId ? tenantConfig : global,
                    getTenantSnapshot: async () => ({
                        config: tenantConfig,
                        file: tenantConfig,
                        blocked: new Map(),
                    }),
                } as never,
                globalHttp as never,
                { safeLookup } as never,
                secrets,
            );
            for (const id of ids)
                await (await registry.resolve(id, "acme")).health();
            return uses;
        }

        const own = vaultProvider(
            "own-vault",
            "${vault:kv/eudiplo/acme/kms#token}",
        );
        const globalWithReference = vaultProvider(
            "global-ref",
            "${vault:kv/instance/kms#token}",
        );

        it("names the scope of the file and the credential, no position or ID", async () => {
            const global: KmsConfig = {
                providers: [{ id: "db", type: "db" }, globalWithReference],
            };
            const uses = await usesOf(
                global,
                {
                    providers: [
                        { id: "db", type: "db" },
                        globalWithReference,
                        own,
                    ],
                },
                ["own-vault", "global-ref"],
            );

            expect(uses).toEqual([
                {
                    scope: { type: "tenant", tenantId: "acme" },
                    field: "KmsConfig:providers.*.vaultToken",
                    destination: "https://vault.example",
                },
                {
                    scope: { type: "instance" },
                    field: "KmsConfig:providers.*.vaultToken",
                    destination: "https://vault.example",
                },
            ]);
        });

        it("asks the same when providers are reordered or one is inserted", async () => {
            const global: KmsConfig = { providers: [{ id: "db", type: "db" }] };
            const before = await usesOf(
                global,
                { providers: [{ id: "db", type: "db" }, own] },
                ["own-vault"],
            );
            const reordered = await usesOf(
                global,
                {
                    providers: [
                        own,
                        vaultProvider("inserted"),
                        { id: "db", type: "db" },
                    ],
                },
                ["own-vault"],
            );
            expect(reordered).toEqual(before);
        });
    });

    describe("adapters that are no longer handed out", () => {
        const withDispose = async (
            registry: KmsProviderRegistry,
            tenantId?: string,
        ) => {
            const adapter = await registry.resolve("db", tenantId);
            const dispose = vi.fn();
            (adapter as { dispose?: () => void }).dispose = dispose;
            return dispose;
        };

        beforeEach(() => {
            vi.useFakeTimers();
        });
        afterEach(() => {
            vi.useRealTimers();
        });

        it("are disposed after the grace period when the configuration changed", async () => {
            const { registry, replaceConfig } = setup();
            const dispose = await withDispose(registry, "tenant");

            replaceConfig({ providers: [{ id: "db", type: "db" }] });
            await registry.resolve("db", "tenant");

            // An operation that resolved the adapter earlier still finishes.
            vi.advanceTimersByTime(RETIRED_ADAPTER_GRACE_MS - 1);
            expect(dispose).not.toHaveBeenCalled();
            vi.advanceTimersByTime(1);
            expect(dispose).toHaveBeenCalledTimes(1);
        });

        it("are disposed after the grace period when the tenant was invalidated", async () => {
            const { registry } = setup();
            const dispose = await withDispose(registry, "tenant");

            registry.invalidateTenant("tenant");
            registry.invalidateTenant("tenant");

            vi.advanceTimersByTime(RETIRED_ADAPTER_GRACE_MS);
            expect(dispose).toHaveBeenCalledTimes(1);
        });

        it("stay while the configuration is the same", async () => {
            const { registry } = setup();
            const dispose = await withDispose(registry, "tenant");

            await registry.resolve("db", "tenant");

            vi.advanceTimersByTime(RETIRED_ADAPTER_GRACE_MS * 2);
            expect(dispose).not.toHaveBeenCalled();
        });

        const twoProviders: KmsConfig = {
            providers: [
                { id: "db", type: "db" },
                { id: "second", type: "db" },
            ],
        };
        /** Give both providers of the tenant a dispose; the first one fails. */
        const failingThenFine = async (registry: KmsProviderRegistry) => {
            const failing = vi.fn().mockRejectedValue(new Error("token gone"));
            const fine = vi.fn();
            Object.assign(await registry.resolve("db", "tenant"), {
                dispose: failing,
            });
            Object.assign(await registry.resolve("second", "tenant"), {
                dispose: fine,
            });
            return { failing, fine };
        };

        it("are each disposed although one of the same configuration fails, which is logged", async () => {
            const warn = vi
                .spyOn(Logger.prototype, "warn")
                .mockImplementation(() => undefined);
            const { registry, replaceConfig } = setup();
            replaceConfig(twoProviders);
            const { failing, fine } = await failingThenFine(registry);

            registry.invalidateTenant("tenant");
            await vi.advanceTimersByTimeAsync(RETIRED_ADAPTER_GRACE_MS);

            expect(failing).toHaveBeenCalledTimes(1);
            expect(fine).toHaveBeenCalledTimes(1);
            expect(warn).toHaveBeenCalledWith(
                "Failed to dispose KMS provider 'db': token gone",
            );
            warn.mockRestore();
        });

        it("do not keep shutdown from disposing the rest when one fails", async () => {
            const warn = vi
                .spyOn(Logger.prototype, "warn")
                .mockImplementation(() => undefined);
            const { registry, replaceConfig } = setup();
            registry.onModuleInit();
            const global = await withDispose(registry);
            replaceConfig(twoProviders);
            const { failing, fine } = await failingThenFine(registry);

            await registry.onApplicationShutdown();

            for (const dispose of [failing, fine, global]) {
                expect(dispose).toHaveBeenCalledTimes(1);
            }
            warn.mockRestore();
        });

        it("are disposed by their own dispose, as an aws-kms adapter has one", async () => {
            const dispose = vi
                .spyOn(AwsKmsAdapter.prototype, "dispose")
                .mockResolvedValue(undefined);
            const { registry, replaceConfig } = setup();
            replaceConfig({
                providers: [
                    { id: "aws", type: "aws-kms", region: "eu-central-1" },
                ],
            });
            const retired = await registry.resolve("aws", "tenant");

            registry.invalidateTenant("tenant");
            await vi.advanceTimersByTimeAsync(RETIRED_ADAPTER_GRACE_MS);

            expect(dispose).toHaveBeenCalledTimes(1);
            expect(dispose.mock.contexts[0]).toBe(retired);
            dispose.mockRestore();
        });

        it("need no timer when they hold nothing open", async () => {
            const { registry } = setup();
            await registry.resolve("db", "tenant");

            registry.invalidateTenant("tenant");

            expect(vi.getTimerCount()).toBe(0);
        });

        it("are all disposed at shutdown, retired ones without waiting", async () => {
            const { registry, replaceConfig } = setup();
            registry.onModuleInit();
            const global = await withDispose(registry);
            const retired = await withDispose(registry, "tenant");
            replaceConfig({ providers: [{ id: "db", type: "db" }] });
            const current = await withDispose(registry, "tenant");

            await registry.onApplicationShutdown();

            for (const dispose of [global, retired, current]) {
                expect(dispose).toHaveBeenCalledTimes(1);
            }
            vi.advanceTimersByTime(RETIRED_ADAPTER_GRACE_MS);
            expect(retired).toHaveBeenCalledTimes(1);
        });
    });
});
