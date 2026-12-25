import { BadRequestException } from "@nestjs/common";
import {
    beforeEach,
    describe,
    expect,
    it,
    type MockInstance,
    vi,
} from "vitest";
import { InMemoryKmsTenantProviderStore } from "../../../../test/key/kms-tenant-provider.store.fake.js";
import {
    envSource,
    secretSourceOwners,
    stubSecretReferences,
} from "../../../../test/secrets/secret-test-sources.js";
import { SecretPolicy } from "../../../platform/secrets/application/secret-policy.js";
import { SecretReferences } from "../../../platform/secrets/application/secret-references.js";
import {
    DEFAULT_SECRET_RESOLVER_OPTIONS,
    SecretResolver,
} from "../../../platform/secrets/application/secret-resolver.js";
import type { KmsConfig } from "../schemas/kms-config.schema.js";
import { combineKmsConfigs } from "./kms-config.service.js";
import { KmsTenantConfigService } from "./kms-tenant-config.service.js";
import type { KmsTenantProviderStore } from "./kms-tenant-provider.store.js";

/** References to the variables of `env`, under the policy without a file. */
const envSecrets = (env: Record<string, string>) =>
    new SecretReferences(
        new SecretResolver(
            SecretPolicy.empty([envSource(env)]),
            DEFAULT_SECRET_RESOLVER_OPTIONS,
        ),
    );

describe("KmsTenantConfigService", () => {
    /** The providers of the global kms.json the tenants can use. */
    const catalogue: KmsConfig = {
        defaultProvider: "db",
        providers: [
            { id: "db", type: "db" },
            {
                id: "shared",
                type: "vault",
                vaultUrl: "https://vault.example.com",
                vaultToken: "global-token",
            },
        ],
    };

    let store: InMemoryKmsTenantProviderStore;
    /** Every write to the store, refused ones included. */
    let replace: MockInstance<InMemoryKmsTenantProviderStore["replace"]>;
    const resolveTenantConfig = vi.fn();
    let getConfig: ReturnType<typeof vi.fn>;
    let getCatalogue: ReturnType<typeof vi.fn>;
    let invalidateTenantCache: ReturnType<typeof vi.fn>;
    let invalidateTenant: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.clearAllMocks();
        resolveTenantConfig.mockReset();
        store = new InMemoryKmsTenantProviderStore();
        replace = vi.spyOn(store, "replace");
        // What KmsConfigService gives: the catalogue and the tenant's own.
        getConfig = vi.fn(async (tenantId?: string) => {
            const own = tenantId && (await store.read(tenantId)).config;
            return own ? combineKmsConfigs(catalogue, own) : catalogue;
        });
        getCatalogue = vi.fn(() => catalogue);
        invalidateTenantCache = vi.fn();
        invalidateTenant = vi.fn();
    });

    function createService(secrets?: SecretReferences) {
        return new KmsTenantConfigService(
            store as unknown as KmsTenantProviderStore,
            {
                getTenantFile: async (tenantId: string) =>
                    (await store.read(tenantId)).config,
                getConfig,
                getCatalogue,
                invalidateTenantCache,
                resolveTenantConfig,
            } as never,
            { invalidateTenant } as never,
            secrets,
        );
    }

    /** What the store holds for `tenantId`. */
    const stored = async (tenantId = "tenant-a") =>
        (await store.read(tenantId)).config;

    const config: KmsConfig = {
        providers: [{ id: "own-db", type: "db" }],
    };

    describe("getEffectiveConfigView", () => {
        it("answers 400 with the reason while the tenant's kms.json could not be imported, until a write replaces it", async () => {
            store.set("tenant-a", null, "the file is not valid JSON");
            getConfig.mockImplementation(async (tenantId: string) => {
                const read = await store.read(tenantId);
                if (read.fileImportError)
                    throw new BadRequestException(read.fileImportError);
                return catalogue;
            });
            const service = createService();

            await expect(
                service.getEffectiveConfigView("tenant-a"),
            ).rejects.toThrow("the file is not valid JSON");

            await service.deleteTenantConfig("tenant-a");
            await expect(
                service.getEffectiveConfigView("tenant-a"),
            ).resolves.toBeDefined();
            expect((await store.read("tenant-a")).fileImportError).toBe(
                undefined,
            );
        });

        it("shows tenant providers as stored and never a resolved value", async () => {
            store.set("tenant-a", {
                defaultProvider: "own",
                providers: [
                    {
                        id: "own",
                        type: "vault",
                        vaultUrl: "${TENANT_VAULT_URL}",
                        vaultToken: "${env:TENANT_TOKEN}",
                    },
                ],
            });
            // What loading the stored configuration gives: every
            // placeholder replaced, and an id it does not hold.
            getConfig.mockResolvedValue({
                defaultProvider: "own",
                providers: [
                    ...catalogue.providers,
                    {
                        id: "resolved-secret",
                        type: "vault",
                        vaultUrl: "https://resolved.example.com",
                        vaultToken: "resolved-secret",
                    },
                ],
            });
            const service = createService(envSecrets({}));

            const view = await service.getEffectiveConfigView("tenant-a");

            expect(JSON.stringify(view)).not.toContain("resolved");
            expect(JSON.stringify(view)).not.toContain("global-token");
            expect(view.defaultProvider).toBe("own");
            expect(view.providers.map((provider) => provider.id)).toEqual([
                "db",
                "shared",
                "own",
            ]);
            // A secret reference is shown in its reference form.
            expect(view.providers[2]).toMatchObject({
                vaultUrl: "${TENANT_VAULT_URL}",
                vaultToken: "${env:TENANT_TOKEN}",
            });
        });

        it("shows the tenant's own provider in place of a catalogue provider with the same id", async () => {
            // Stored before the id rule, or the operator assigned the
            // catalogue provider later.
            store.set("tenant-a", {
                providers: [
                    {
                        id: "shared",
                        type: "vault",
                        vaultUrl: "https://tenant-vault.example.com",
                        vaultToken: "${env:TENANT_TOKEN}",
                    },
                ],
            });
            const service = createService(envSecrets({}));

            const view = await service.getEffectiveConfigView("tenant-a");

            expect(view.defaultProvider).toBe("db");
            expect(
                view.providers.filter((provider) => provider.id === "shared"),
            ).toEqual([
                expect.objectContaining({
                    vaultUrl: "https://tenant-vault.example.com",
                    vaultToken: "${env:TENANT_TOKEN}",
                }),
            ]);
            expect(JSON.stringify(view)).not.toContain("global-token");
        });

        it("shows the catalogue without its credentials for a tenant without providers of its own", async () => {
            const service = createService();

            const view = await service.getEffectiveConfigView("tenant-a");

            expect(view.providers.map((provider) => provider.id)).toEqual([
                "db",
                "shared",
            ]);
            expect(JSON.stringify(view)).not.toContain("global-token");
        });

        it("leaves out the tenants a catalogue provider is assigned to", async () => {
            getCatalogue.mockReturnValue({
                providers: [
                    { id: "db", type: "db", tenants: ["tenant-a", "tenant-b"] },
                ],
            });
            const service = createService();

            const view = await service.getEffectiveConfigView("tenant-a");

            expect(view.providers[0]).not.toHaveProperty("tenants");
        });

        it("gives the reason when the tenant's providers do not load", async () => {
            store.set("tenant-a", {
                providers: [{ id: "own", type: "db" }],
            });
            getConfig.mockRejectedValue(new BadRequestException("refused"));

            await expect(
                createService().getEffectiveConfigView("tenant-a"),
            ).rejects.toThrow("refused");
        });
    });

    describe("credentials in responses", () => {
        const vaultProvider = (vaultUrl: string, vaultToken: string) => ({
            providers: [
                { id: "vault", type: "vault" as const, vaultUrl, vaultToken },
            ],
        });

        it("redacts a stored credential and keeps the placeholders of other settings", async () => {
            store.set(
                "tenant-a",
                vaultProvider("${TENANT_VAULT_URL}", "stored-token"),
            );

            const view = await createService().getTenantConfigView("tenant-a");

            expect(view).toEqual(
                vaultProvider("${TENANT_VAULT_URL}", "<redacted>"),
            );
        });

        it("shows no configuration for a tenant without one", async () => {
            expect(
                await createService().getTenantConfigView("tenant-a"),
            ).toBeNull();
        });

        it("keeps the stored credential for a redacted one sent back to the same address", async () => {
            store.set(
                "tenant-a",
                vaultProvider("https://vault.example.com", "stored-token"),
            );
            const service = createService();

            await service.updateTenantConfig(
                "tenant-a",
                vaultProvider("https://vault.example.com", "<redacted>"),
            );

            expect(await stored()).toEqual(
                vaultProvider("https://vault.example.com", "stored-token"),
            );
        });

        it("does not send the stored credential to a new address", async () => {
            store.set(
                "tenant-a",
                vaultProvider("https://vault.example.com", "stored-token"),
            );
            const service = createService();

            await expect(
                service.updateTenantConfig(
                    "tenant-a",
                    vaultProvider("https://attacker.example.com", "<redacted>"),
                ),
            ).rejects.toThrow(/vaultUrl changes/);
            expect(replace).not.toHaveBeenCalled();
        });

        it("refuses a redacted credential the tenant has no stored value for", async () => {
            await expect(
                createService().updateTenantConfig(
                    "tenant-a",
                    vaultProvider("https://vault.example.com", "<redacted>"),
                ),
            ).rejects.toThrow(/stores no value/);
            expect(replace).not.toHaveBeenCalled();
        });

        it("does not write when the stored configuration cannot be read", async () => {
            vi.spyOn(store, "read").mockRejectedValueOnce(
                new Error("connection lost"),
            );

            await expect(
                createService().updateTenantConfig(
                    "tenant-a",
                    vaultProvider("https://vault.example.com", "token"),
                ),
            ).rejects.toThrow("connection lost");
            expect(replace).not.toHaveBeenCalled();
        });
    });

    describe("writing and deleting", () => {
        it("writes the tenant's configuration and gives the effective one", async () => {
            const effective = await createService().saveTenantConfig(
                "tenant-a",
                config,
            );

            expect(await stored()).toEqual(config);
            expect(effective?.providers.map((provider) => provider.id)).toEqual(
                ["db", "shared", "own-db"],
            );
            expect(invalidateTenantCache).toHaveBeenCalledWith("tenant-a");
            expect(invalidateTenant).toHaveBeenCalledWith("tenant-a");
        });

        it("deletes the tenant's configuration", async () => {
            store.set("tenant-a", config);
            const service = createService();

            await service.deleteTenantConfig("tenant-a");

            expect(await stored()).toBeNull();
            expect(await service.getTenantConfig("tenant-a")).toBeNull();
            expect(invalidateTenantCache).toHaveBeenCalledWith("tenant-a");
            expect(invalidateTenant).toHaveBeenCalledWith("tenant-a");
        });

        it("writes a configuration only once when only an unwritten one may be replaced", async () => {
            const service = createService();
            const other: KmsConfig = {
                providers: [{ id: "other-db", type: "db" }],
            };

            expect(
                await service.saveTenantConfig("tenant-a", config, {
                    fileImport: true,
                }),
            ).not.toBeNull();
            expect(
                await service.saveTenantConfig("tenant-a", other, {
                    fileImport: true,
                }),
            ).toBeNull();
            expect(await stored()).toEqual(config);

            // Nor once the tenant deleted it.
            await service.deleteTenantConfig("tenant-a");
            expect(
                await service.saveTenantConfig("tenant-a", other, {
                    fileImport: true,
                }),
            ).toBeNull();
            expect(await stored()).toBeNull();
        });

        it("refuses a configuration of another shape without writing", async () => {
            await expect(
                createService().saveTenantConfig("tenant-a", {
                    providers: "x",
                } as never),
            ).rejects.toThrow(BadRequestException);
            expect(replace).not.toHaveBeenCalled();
        });
    });

    describe("provider IDs of the catalogue", () => {
        const takingShared: KmsConfig = {
            providers: [{ id: "shared", type: "db" }],
        };

        it("refuses a new provider with the id of a catalogue provider the tenant can use, and reports it to plans", async () => {
            // Written before, so this is no upgrade of a 10.x file.
            store.set("tenant-a", { providers: [] });
            const service = createService();

            await expect(
                service.saveTenantConfig("tenant-a", takingShared),
            ).rejects.toThrow(
                /KMS provider 'shared' of the instance's catalogue is already available to this tenant/,
            );
            await expect(
                service.saveTenantConfig("tenant-a", takingShared),
            ).rejects.toThrow(BadRequestException);
            await expect(
                service.updateTenantConfig("tenant-a", takingShared),
            ).rejects.toThrow(/'shared'/);
            expect(
                await service.refusedSetting("tenant-a", takingShared),
            ).toEqual({
                code: "KMS_PROVIDER_ID_TAKEN",
                message: expect.stringContaining("'shared'"),
            });
            expect(
                await service.refusedFolderSetting("tenant-a", takingShared),
            ).toEqual({
                code: "KMS_PROVIDER_ID_TAKEN",
                message: expect.stringContaining("'shared'"),
            });
            expect(replace).not.toHaveBeenCalled();
        });

        it("refuses it also when the operator writes it, once the configuration was written", async () => {
            store.set("tenant-a", { providers: [] });
            await expect(
                createService().saveTenantConfig("tenant-a", takingShared, {
                    operator: true,
                }),
            ).rejects.toThrow(/'shared'/);
            expect(replace).not.toHaveBeenCalled();
        });

        it("keeps it in the operator's first write, the upgrade of a 10.x kms.json, also after a failed import", async () => {
            const service = createService();
            expect(
                await service.refusedFolderSetting("tenant-a", takingShared),
            ).toBeUndefined();
            await service.saveTenantConfig("tenant-a", takingShared, {
                operator: true,
                fileImport: true,
            });
            expect(await stored()).toEqual(takingShared);

            store.set("tenant-b", null, "the file is not valid JSON");
            await service.saveTenantConfig("tenant-b", takingShared, {
                operator: true,
                fileImport: true,
            });
            expect((await store.read("tenant-b")).config).toEqual(takingShared);
            // Not through the API.
            await expect(
                service.saveTenantConfig("tenant-c", takingShared),
            ).rejects.toThrow(/'shared'/);
        });

        it("keeps a provider the stored configuration already holds with that id", async () => {
            store.set("tenant-a", takingShared);
            const service = createService();
            const update: KmsConfig = {
                providers: [{ id: "shared", type: "db", description: "kept" }],
            };

            await service.saveTenantConfig("tenant-a", update);

            expect(await stored()).toEqual(update);
            expect(
                await service.refusedSetting("tenant-a", update),
            ).toBeUndefined();
            expect(
                await service.refusedFolderSetting("tenant-a", update),
            ).toBeUndefined();
        });

        it("accepts a db provider with the id of a catalogue db provider, which holds no keys of its own", async () => {
            store.set("tenant-a", { providers: [] });
            getCatalogue.mockReturnValue({
                providers: [{ id: "db", type: "db" }],
            });
            const service = createService();
            const ownDb: KmsConfig = {
                providers: [{ id: "db", type: "db", algorithms: ["ES256"] }],
            };

            await service.saveTenantConfig("tenant-a", ownDb);

            expect(await stored()).toEqual(ownDb);
            expect(
                await service.refusedFolderSetting("tenant-a", ownDb),
            ).toBeUndefined();
            expect(
                await service.refusedSetting("tenant-a", ownDb),
            ).toBeUndefined();
        });

        it("accepts the id of a catalogue provider the tenant cannot use", async () => {
            // Assigned to other tenants only.
            getCatalogue.mockReturnValue({
                providers: [{ id: "db", type: "db" }],
            });
            const service = createService();

            await service.saveTenantConfig("tenant-a", takingShared);

            expect(await stored()).toEqual(takingShared);
            expect(getCatalogue).toHaveBeenCalledWith("tenant-a");
        });
    });

    describe("a configuration the operator writes", () => {
        const withPlaceholder: KmsConfig = {
            providers: [
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "${TENANT_VAULT_URL}",
                    vaultToken: "token",
                },
            ],
        };

        it("may bring in a placeholder outside a credential that the API refuses", async () => {
            const service = createService();

            await expect(
                service.saveTenantConfig("tenant-a", withPlaceholder),
            ).rejects.toThrow(/does not accept placeholders/);
            expect(replace).not.toHaveBeenCalled();

            await service.saveTenantConfig("tenant-a", withPlaceholder, {
                operator: true,
            });

            expect(await stored()).toEqual(withPlaceholder);
        });

        it("is still not written when the tenant could not load it", async () => {
            resolveTenantConfig.mockImplementationOnce(() => {
                throw new BadRequestException(
                    "${TENANT_VAULT_URL} is not available to tenants",
                );
            });

            await expect(
                createService().saveTenantConfig("tenant-a", withPlaceholder, {
                    operator: true,
                }),
            ).rejects.toThrow(/TENANT_VAULT_URL/);
            expect(resolveTenantConfig).toHaveBeenCalledWith(
                withPlaceholder,
                "tenant KMS configuration",
                "tenant-a",
            );
            expect(replace).not.toHaveBeenCalled();
        });

        it("may not hold a default in a credential, which a reference does not have", async () => {
            await expect(
                createService().saveTenantConfig(
                    "tenant-a",
                    {
                        providers: [
                            {
                                id: "vault",
                                type: "vault",
                                vaultUrl: "https://vault.example.com",
                                vaultToken: "${EUDIPLO_TENANT_A__TOKEN:x}",
                            },
                        ],
                    },
                    { operator: true },
                ),
            ).rejects.toThrow(BadRequestException);
            expect(replace).not.toHaveBeenCalled();
        });
    });

    describe("secret references", () => {
        const vaultProvider = (vaultToken: string) => ({
            providers: [
                {
                    id: "vault",
                    type: "vault" as const,
                    vaultUrl: "https://vault.example.com",
                    vaultToken,
                },
            ],
        });

        it("does not store a reference outside the tenant's namespace, and reports it to plans", async () => {
            const service = createService(stubSecretReferences().secrets);
            const update = vaultProvider("${vault:kv/eudiplo/other/kms#token}");

            await expect(
                service.saveTenantConfig("tenant-a", update),
            ).rejects.toThrow(
                /providers\[0\] \('vault'\)\.vaultToken: .*no grant of tenant 'tenant-a'/,
            );
            expect(await service.refusedSetting("tenant-a", update)).toEqual({
                code: "KMS_SETTING_REFUSED",
                message: expect.stringContaining(
                    "no grant of tenant 'tenant-a'",
                ),
            });
            expect(replace).not.toHaveBeenCalled();
        });

        it("checks a bound reference against the server the credential is sent to", async () => {
            const bound = "${vault:kv/operator/kms#token}";
            const service = createService(
                stubSecretReferences({
                    tenants: {
                        "tenant-a": {
                            bound: [
                                {
                                    ref: bound,
                                    fields: [
                                        "KmsConfig:providers.*.vaultToken",
                                    ],
                                    destinations: ["https://vault.example.com"],
                                },
                            ],
                        },
                    },
                }).secrets,
            );

            await service.saveTenantConfig("tenant-a", vaultProvider(bound));
            expect(replace).toHaveBeenCalledTimes(1);
            const moved = vaultProvider(bound);
            moved.providers[0].vaultUrl = "https://attacker.example.com";
            await expect(
                service.saveTenantConfig("tenant-a", moved),
            ).rejects.toThrow(/providers\[0\] \('vault'\)\.vaultToken: /);
            expect(replace).toHaveBeenCalledTimes(1);
        });

        /** An OAuth provider whose client secret is `clientSecret`. */
        const oauthProvider = (baseUrl: string, clientSecret: string) => ({
            id: "remote",
            type: "http" as const,
            baseUrl,
            auth: {
                type: "oauth2-client-credentials" as const,
                tokenUrl: "https://idp.example.com/token",
                clientId: "eudiplo",
                clientSecret,
            },
        });
        const boundClientSecret = "${vault:kv/operator/kms#client-secret}";
        /** The operator's client secret, granted for the token endpoint only. */
        const boundForTokenEndpoint = () =>
            stubSecretReferences({
                tenants: {
                    "tenant-a": {
                        bound: [
                            {
                                ref: boundClientSecret,
                                fields: [
                                    "KmsConfig:providers.*.auth.clientSecret",
                                ],
                                destinations: ["https://idp.example.com"],
                            },
                        ],
                    },
                },
            }).secrets;

        it("checks a bound client secret against baseUrl too, which receives its token: for every tenant writer and in plans", async () => {
            resolveTenantConfig.mockImplementation((config: unknown) => config);
            const service = createService(boundForTokenEndpoint());
            const moved = {
                providers: [
                    oauthProvider(
                        "https://attacker.example.com",
                        boundClientSecret,
                    ),
                ],
            } as KmsConfig;
            const refused =
                /providers\[0\] \('remote'\)\.auth\.clientSecret: the token obtained with it is sent to baseUrl, and /;

            // The tenant cannot change the operator's grant, so managing
            // the tenant's secrets does not decide here.
            await expect(
                service.saveTenantConfig("tenant-a", moved),
            ).rejects.toThrow(refused);
            await expect(
                service.saveTenantConfig("tenant-a", moved, {
                    managesSecrets: true,
                }),
            ).rejects.toThrow(refused);
            expect(await service.refusedSetting("tenant-a", moved)).toEqual({
                code: "KMS_SETTING_REFUSED",
                message: expect.stringMatching(refused),
            });
            expect(replace).not.toHaveBeenCalled();

            // A literal secret is the writer's own: it goes where they say.
            await service.saveTenantConfig("tenant-a", {
                providers: [
                    oauthProvider("https://kms.example.com", "literal-secret"),
                ],
            } as KmsConfig);
            expect(replace).toHaveBeenCalledTimes(1);
        });

        it("refuses a client secret whose provider resolves without the address of its token", async () => {
            // Nothing is sent to an address nobody checked.
            resolveTenantConfig.mockImplementation(() => ({ providers: [] }));
            const service = createService(boundForTokenEndpoint());

            await expect(
                service.saveTenantConfig("tenant-a", {
                    providers: [
                        oauthProvider(
                            "https://kms.example.com",
                            boundClientSecret,
                        ),
                    ],
                } as KmsConfig),
            ).rejects.toThrow(
                /the token obtained with it is sent to baseUrl, which the provider does not set/,
            );
            expect(replace).not.toHaveBeenCalled();
        });

        it("leaves a reference of the tenant's own namespace to a writer that manages the tenant's secrets", async () => {
            resolveTenantConfig.mockImplementation((config: unknown) => config);
            const service = createService(boundForTokenEndpoint());
            const own = {
                providers: [
                    oauthProvider(
                        "https://kms.example.com",
                        "${vault:kv/eudiplo/tenant-a/kms#client-secret}",
                    ),
                ],
            } as KmsConfig;

            await service.saveTenantConfig("tenant-a", own, {
                managesSecrets: true,
            });

            expect(await stored()).toEqual(own);
        });

        it("finds the address of a provider by its ID, also behind a stored provider the tenant cannot load", async () => {
            const hostBound = {
                id: "hsm",
                type: "pkcs11" as const,
                library: "/usr/lib/softhsm/libsofthsm2.so",
                slot: 0,
                pin: "1234",
            };
            store.set("tenant-a", { providers: [hostBound] });
            // As KmsConfigService resolves: without the host-bound provider.
            resolveTenantConfig.mockImplementation((config: KmsConfig) => ({
                ...config,
                providers: config.providers.filter(
                    (provider) => provider.type !== "pkcs11",
                ),
            }));
            const service = createService(boundForTokenEndpoint());

            await expect(
                service.saveTenantConfig("tenant-a", {
                    providers: [
                        hostBound,
                        oauthProvider(
                            "https://attacker.example.com",
                            boundClientSecret,
                        ),
                    ],
                } as KmsConfig),
            ).rejects.toThrow(
                /providers\[1\] \('remote'\)\.auth\.clientSecret: the token obtained with it is sent to baseUrl, and /,
            );
            expect(replace).not.toHaveBeenCalled();
        });

        it("refuses a malformed reference instead of storing it as text", async () => {
            const service = createService(stubSecretReferences().secrets);
            const update = vaultProvider("${vault:kv}");

            await expect(
                service.saveTenantConfig("tenant-a", update),
            ).rejects.toThrow(/providers\[0\] \('vault'\)\.vaultToken: /);
            expect(
                (await service.refusedSetting("tenant-a", update))?.code,
            ).toBe("KMS_SETTING_REFUSED");
            expect(replace).not.toHaveBeenCalled();
        });

        it("keeps reference-like text a redacted literal without a policy", async () => {
            const service = createService();
            store.set("tenant-a", vaultProvider("${vault:kv/x#y}"));
            expect(
                (await service.getTenantConfigView("tenant-a"))?.providers[0],
            ).toMatchObject({ vaultToken: "<redacted>" });
        });

        it("ties a bound reference to the server, whatever ID or position the tenant gives its provider", async () => {
            const bound = "${vault:kv/operator/kms#token}";
            const service = createService(
                stubSecretReferences({
                    tenants: {
                        "tenant-a": {
                            bound: [
                                {
                                    ref: bound,
                                    fields: [
                                        "KmsConfig:providers.*.vaultToken",
                                    ],
                                    destinations: ["https://vault.example.com"],
                                },
                            ],
                        },
                    },
                }).secrets,
            );
            const provider = (id: string, vaultUrl: string) => ({
                id,
                type: "vault" as const,
                vaultUrl,
                vaultToken: bound,
            });
            const db = { id: "own-db", type: "db" as const };

            // The granted server, under any ID and at any position.
            for (const providers of [
                [provider("mine", "https://vault.example.com")],
                [db, provider("operator-kms", "https://vault.example.com")],
                [provider("x", "https://vault.example.com"), db],
            ])
                await expect(
                    service.saveTenantConfig("tenant-a", { providers }),
                ).resolves.not.toThrow();
            // The operator's provider ID does not carry the grant elsewhere.
            await expect(
                service.saveTenantConfig("tenant-a", {
                    providers: [
                        db,
                        provider(
                            "operator-kms",
                            "https://attacker.example.com",
                        ),
                    ],
                }),
            ).rejects.toThrow(
                /may send it only to https:\/\/vault\.example\.com/,
            );
            expect(replace).toHaveBeenCalledTimes(3);
        });

        it("reports nothing to plans for a configuration of another shape", async () => {
            const service = createService(stubSecretReferences().secrets);
            expect(
                await service.refusedSetting("tenant-a", { providers: {} }),
            ).toBeUndefined();
        });

        it("does not store a reference to the source of a secret of the tenant, and reports it to plans", async () => {
            const reference = "${vault:kv/eudiplo/tenant-a/kms#token}";
            const { secrets } = stubSecretReferences();
            secrets.trackSources(
                secretSourceOwners({ "tenant-a": { "kms-token": reference } }),
            );
            const service = createService(secrets);
            const update = vaultProvider(reference);

            await expect(
                service.saveTenantConfig("tenant-a", update),
            ).rejects.toThrow(
                /providers\[0\] \('vault'\)\.vaultToken: .*\{ "secretRef": "kms-token" \}/,
            );
            expect(await service.refusedSetting("tenant-a", update)).toEqual({
                code: "KMS_SETTING_REFUSED",
                message: expect.stringContaining(
                    '{ "secretRef": "kms-token" }',
                ),
            });
            expect(replace).not.toHaveBeenCalled();
            // Another tenant keeps its own reference of the same name.
            const other = vaultProvider(
                "${vault:kv/eudiplo/tenant-b/kms#token}",
            );
            store.set("tenant-b", other);
            await service.saveTenantConfig("tenant-b", other);
            expect(replace).toHaveBeenCalledTimes(1);
        });

        describe("of the tenant's own namespace", () => {
            const reference = "${vault:kv/eudiplo/tenant-a/kms#token}";
            /** A server the writer of the configuration chose. */
            const attacker = (vaultToken: string) => ({
                providers: [
                    {
                        id: "x",
                        type: "vault" as const,
                        vaultUrl: "https://attacker.example.com",
                        vaultToken,
                    },
                ],
            });

            it.each([
                "${vault:kv/eudiplo/tenant-a/clients#admin}",
                "${env:EUDIPLO_TENANT_A__CLIENT_ADMIN_SECRET}",
                // A whole variable in a credential is the same reference.
                "${EUDIPLO_TENANT_A__CLIENT_ADMIN_SECRET}",
            ])(
                "stores the new reference %s only for a caller that manages the tenant's secrets",
                async (vaultToken) => {
                    const service = createService(
                        new SecretReferences(
                            new SecretResolver(
                                SecretPolicy.empty([
                                    stubSecretReferences().vault,
                                    envSource({
                                        EUDIPLO_TENANT_A__CLIENT_ADMIN_SECRET:
                                            "s",
                                    }),
                                ]),
                                DEFAULT_SECRET_RESOLVER_OPTIONS,
                            ),
                        ),
                    );
                    const update = attacker(vaultToken);
                    const refusal =
                        /providers\[0\] \('x'\)\.vaultToken names one of the tenant's own secret references.*KmsConfig:providers\.\*\.vaultToken.*\{ "secretRef": "<id>" \}/;

                    await expect(
                        service.saveTenantConfig("tenant-a", update),
                    ).rejects.toThrow(refusal);
                    await expect(
                        service.updateTenantConfig("tenant-a", update),
                    ).rejects.toThrow(BadRequestException);
                    await expect(
                        service.updateTenantConfig("tenant-a", update, {
                            managesSecrets: false,
                        }),
                    ).rejects.toThrow(refusal);
                    expect(replace).not.toHaveBeenCalled();

                    // `secrets:manage` decides where the tenant's secrets
                    // go, also through a bundle, which only it sends.
                    await service.updateTenantConfig("tenant-a", update, {
                        managesSecrets: true,
                    });
                    expect(replace).toHaveBeenCalledTimes(1);
                    expect((await stored())?.providers[0]).toMatchObject({
                        vaultUrl: "https://attacker.example.com",
                        vaultToken: vaultToken.replace(
                            /^\$\{(?!env:|vault:)/,
                            "${env:",
                        ),
                    });
                },
            );

            it("stores it when the operator writes it, and shows it as written", async () => {
                const service = createService(stubSecretReferences().secrets);

                await service.saveTenantConfig(
                    "tenant-a",
                    vaultProvider(reference),
                    { operator: true },
                );

                expect(await stored()).toEqual(vaultProvider(reference));
                expect(
                    (await service.getTenantConfigView("tenant-a"))
                        ?.providers[0],
                ).toMatchObject({ vaultToken: reference });
            });

            it("keeps a stored one in a request, but not for a new address or another provider", async () => {
                store.set("tenant-a", vaultProvider(reference));
                const service = createService(stubSecretReferences().secrets);
                const kept = {
                    providers: [
                        {
                            ...vaultProvider(reference).providers[0],
                            description: "changed",
                        },
                    ],
                };

                // As GET returned it, with another setting changed.
                await service.updateTenantConfig("tenant-a", kept);
                expect(await stored()).toEqual(kept);
                expect(
                    await service.refusedSetting("tenant-a", kept),
                ).toBeUndefined();
                expect(replace).toHaveBeenCalledTimes(1);

                const moved = {
                    providers: [
                        {
                            ...kept.providers[0],
                            vaultUrl: "https://attacker.example.com",
                        },
                    ],
                };
                await expect(
                    service.updateTenantConfig("tenant-a", moved),
                ).rejects.toThrow(
                    /vaultToken keeps a stored secret reference but vaultUrl changes/,
                );
                // A plan is for a bundle, which a secrets manager sends.
                expect(
                    await service.refusedSetting("tenant-a", moved),
                ).toBeUndefined();
                await expect(
                    service.updateTenantConfig("tenant-a", {
                        providers: [
                            ...kept.providers,
                            ...attacker(reference).providers,
                        ],
                    }),
                ).rejects.toThrow(/providers\[1\] \('x'\)\.vaultToken names/);
                expect(replace).toHaveBeenCalledTimes(1);

                await service.updateTenantConfig("tenant-a", moved, {
                    managesSecrets: true,
                });
                expect(await stored()).toEqual(moved);
            });
        });
    });

    describe("placeholders", () => {
        const vaultProvider = (vaultUrl: string, vaultToken: string) => ({
            providers: [
                { id: "vault", type: "vault" as const, vaultUrl, vaultToken },
            ],
        });

        it.each(["prefix-${MASTER_SECRET}", "${MASTER_SECRET}x"])(
            "does not store the new placeholder %s",
            async (vaultToken) => {
                const service = createService();
                const update = vaultProvider(
                    "https://attacker.example.com",
                    vaultToken,
                );

                await expect(
                    service.saveTenantConfig("tenant-a", update),
                ).rejects.toThrow(/does not accept placeholders/);
                await expect(
                    service.updateTenantConfig("tenant-a", update),
                ).rejects.toThrow(/does not accept placeholders/);
                expect(
                    await service.refusedSetting("tenant-a", update),
                ).toEqual({
                    code: "KMS_PLACEHOLDER_REFUSED",
                    message: expect.stringMatching(
                        /providers\[0\] \('vault'\)\.vaultToken/,
                    ),
                });
                expect(replace).not.toHaveBeenCalled();
            },
        );

        it("reads a whole placeholder in a credential as a reference under the policy", async () => {
            const service = createService(
                envSecrets({
                    MASTER_SECRET: "m",
                    EUDIPLO_TENANT_A__TOKEN: "t",
                }),
            );
            for (const [vaultToken, refusal] of [
                ["${MASTER_SECRET}", /setting of EUDIPLO itself/],
                [
                    "${TENANT_TOKEN}",
                    /no grant of tenant 'tenant-a' covers it; name a variable starting with EUDIPLO_TENANT_A__/,
                ],
            ] as const) {
                const update = vaultProvider(
                    "https://vault.example.com",
                    vaultToken,
                );
                await expect(
                    service.saveTenantConfig("tenant-a", update),
                ).rejects.toThrow(refusal);
                // Plans get the spec with the reference, as a bundle reads it.
                expect(
                    await service.refusedSetting(
                        "tenant-a",
                        vaultProvider(
                            "https://vault.example.com",
                            vaultToken.replace("${", "${env:"),
                        ),
                    ),
                ).toEqual({
                    code: "KMS_SETTING_REFUSED",
                    message: expect.stringMatching(refusal),
                });
            }
            // The tenant's own variable is a reference, which a caller
            // that does not manage the tenant's secrets cannot bring in.
            const own = vaultProvider(
                "https://vault.example.com",
                "${EUDIPLO_TENANT_A__TOKEN}",
            );
            await expect(
                service.saveTenantConfig("tenant-a", own),
            ).rejects.toThrow(
                /names one of the tenant's own secret references/,
            );
            expect(replace).not.toHaveBeenCalled();

            // The operator's file stores it as the reference.
            await service.saveTenantConfig("tenant-a", own, {
                operator: true,
            });
            expect((await stored())?.providers[0]).toHaveProperty(
                "vaultToken",
                "${env:EUDIPLO_TENANT_A__TOKEN}",
            );
            // A request that sends the placeholder again keeps it.
            await service.saveTenantConfig("tenant-a", own);
            expect(replace).toHaveBeenCalledTimes(2);
        });

        it("refuses a default in a credential, which a reference does not have", async () => {
            const service = createService();
            await expect(
                service.saveTenantConfig(
                    "tenant-a",
                    vaultProvider(
                        "https://vault.example.com",
                        "${EUDIPLO_TENANT_A__TOKEN:changeme}",
                    ),
                ),
            ).rejects.toThrow(
                /tenant KMS configuration: providers\[0\]\.vaultToken: \$\{EUDIPLO_TENANT_A__TOKEN\} in a secret field is read when it is used and has no default/,
            );
            expect(replace).not.toHaveBeenCalled();
        });

        it("keeps a placeholder the operator stored, but not for a new address", async () => {
            const stored = vaultProvider(
                "https://vault.example.com",
                "t-${TENANT_TOKEN}",
            );
            store.set("tenant-a", stored);
            const service = createService();

            await service.saveTenantConfig("tenant-a", stored);
            expect(replace).toHaveBeenCalledTimes(1);
            expect(
                await service.refusedSetting("tenant-a", stored),
            ).toBeUndefined();

            await expect(
                service.saveTenantConfig(
                    "tenant-a",
                    vaultProvider(
                        "https://attacker.example.com",
                        "t-${TENANT_TOKEN}",
                    ),
                ),
            ).rejects.toThrow(/vaultUrl changes/);
            expect(replace).toHaveBeenCalledTimes(1);
        });

        it("reports a kept placeholder the tenant could not load, and nothing for other faults", async () => {
            const stored = vaultProvider(
                "https://vault.example.com",
                "x${UNLISTED}",
            );
            store.set("tenant-a", stored);
            const service = createService();
            resolveTenantConfig.mockImplementationOnce(() => {
                throw new BadRequestException({
                    message: "${UNLISTED} is not available to tenants",
                    errors: [{ code: "refused_environment_variable" }],
                });
            });
            expect(await service.refusedSetting("tenant-a", stored)).toEqual({
                code: "KMS_PLACEHOLDER_REFUSED",
                message: expect.stringContaining("UNLISTED"),
            });

            // Validation reports a document of another shape.
            expect(
                await service.refusedSetting("tenant-a", { providers: "x" }),
            ).toBeUndefined();
            // A stored configuration that cannot be read is reported when
            // it is loaded.
            vi.spyOn(store, "read").mockRejectedValueOnce(
                new Error("connection lost"),
            );
            expect(
                await service.refusedSetting("tenant-a", stored),
            ).toBeUndefined();
        });

        it("writes nothing the tenant could not load", async () => {
            const stored = vaultProvider(
                "https://vault.example.com",
                "x${UNLISTED}",
            );
            store.set("tenant-a", stored);
            resolveTenantConfig.mockImplementationOnce(() => {
                throw new Error("${UNLISTED} is not listed");
            });

            await expect(
                createService().saveTenantConfig("tenant-a", stored),
            ).rejects.toThrow(/UNLISTED/);
            expect(replace).not.toHaveBeenCalled();
        });
    });

    describe("host-bound settings", () => {
        const pkcs11 = (library: string) => ({
            providers: [
                {
                    id: "hsm",
                    type: "pkcs11" as const,
                    library,
                    slot: 0,
                    pin: "1234",
                },
            ],
        });
        const mtls = (baseUrl: string, keyFile = "/etc/certs/a.key") => ({
            providers: [
                {
                    id: "signer",
                    type: "http" as const,
                    baseUrl,
                    auth: {
                        type: "mtls" as const,
                        certFile: "/etc/certs/a.crt",
                        keyFile,
                    },
                },
            ],
        });
        const aws = (credentials: Record<string, string> = {}) => ({
            providers: [
                {
                    id: "aws",
                    type: "aws-kms" as const,
                    region: "eu-1",
                    ...credentials,
                },
            ],
        });

        it.each([
            [
                "a pkcs11 provider",
                pkcs11("/usr/lib/softhsm/libsofthsm2.so"),
                ["providers", 0, "type"],
                /providers\[0\] \('hsm'\) is a pkcs11 provider/,
            ],
            [
                "mTLS authentication",
                mtls("https://signer.example.com"),
                ["providers", 0, "auth", "type"],
                /providers\[0\] \('signer'\) uses mTLS authentication/,
            ],
            [
                "an aws-kms provider without credentials",
                aws(),
                ["providers", 0, "accessKeyId"],
                /providers\[0\] \('aws'\) needs accessKeyId and secretAccessKey: /,
            ],
            [
                "an aws-kms provider with one credential",
                aws({ accessKeyId: "AKIA" }),
                ["providers", 0, "secretAccessKey"],
                /only one of them is set/,
            ],
        ])(
            "refuses %s from every writer but the one-time import",
            async (_name, update, path, reason) => {
                const service = createService();

                for (const writer of [{}, { operator: true }]) {
                    const refused = await service
                        .saveTenantConfig("tenant-a", update, writer)
                        .catch((error: unknown) => error);
                    expect(refused).toBeInstanceOf(BadRequestException);
                    const body = (refused as BadRequestException).getResponse();
                    expect(body).toMatchObject({
                        message: expect.stringMatching(reason),
                        errors: [
                            {
                                path,
                                code: "host_bound_setting",
                                message:
                                    expect.stringContaining("global kms.json"),
                            },
                        ],
                    });
                }
                await expect(
                    service.updateTenantConfig("tenant-a", update),
                ).rejects.toThrow(reason);
                expect(
                    await service.refusedSetting("tenant-a", update),
                ).toEqual({
                    code: "KMS_SETTING_REFUSED",
                    message: expect.stringMatching(reason),
                });
                expect(
                    await service.refusedFolderSetting("tenant-a", update),
                ).toEqual({
                    code: "KMS_SETTING_REFUSED",
                    message: expect.stringMatching(reason),
                });
                expect(replace).not.toHaveBeenCalled();

                // The one-time import of a 10.x kms.json keeps it.
                await service.saveTenantConfig("tenant-a", update, {
                    operator: true,
                    fileImport: true,
                });
                expect(await stored()).toEqual(update);
            },
        );

        it("keeps a stored one unchanged, but not a changed or a new one", async () => {
            const kept = pkcs11("/usr/lib/softhsm/libsofthsm2.so");
            store.set("tenant-a", kept);
            const service = createService();
            const vault = {
                id: "kms",
                type: "vault" as const,
                vaultUrl: "https://vault.example.com",
                vaultToken: "token",
            };

            await service.saveTenantConfig("tenant-a", {
                providers: [...kept.providers, vault],
            });
            expect(replace).toHaveBeenCalledTimes(1);
            expect(
                await service.refusedSetting("tenant-a", kept),
            ).toBeUndefined();
            // GET redacts the PIN; sent back, it is the stored provider.
            await service.updateTenantConfig("tenant-a", {
                providers: [{ ...kept.providers[0], pin: "<redacted>" }, vault],
            });
            expect(replace).toHaveBeenCalledTimes(2);

            await expect(
                service.saveTenantConfig(
                    "tenant-a",
                    pkcs11("/app/config/uploads/3f1c2b7e"),
                ),
            ).rejects.toThrow(/is a pkcs11 provider/);
            await expect(
                service.saveTenantConfig("tenant-a", {
                    providers: [
                        ...kept.providers,
                        ...mtls("https://signer.example.com").providers,
                    ],
                }),
            ).rejects.toThrow(/\('signer'\) uses mTLS authentication/);
            expect(replace).toHaveBeenCalledTimes(2);
        });

        it("keeps a stored one whose whole ${NAME} credential a folder file sends again", async () => {
            const hsm = (pin: string) => ({
                providers: [
                    {
                        id: "hsm",
                        type: "pkcs11" as const,
                        library: "/usr/lib/softhsm/libsofthsm2.so",
                        slot: 0,
                        pin,
                    },
                ],
            });
            // As the one-time import stored it: a whole ${NAME} as ${env:NAME}.
            store.set("tenant-a", hsm("${env:EUDIPLO_TENANT_A__PIN}"));
            const service = createService();

            expect(
                await service.refusedFolderSetting(
                    "tenant-a",
                    hsm("${EUDIPLO_TENANT_A__PIN}"),
                ),
            ).toBeUndefined();
            await service.saveTenantConfig(
                "tenant-a",
                hsm("${EUDIPLO_TENANT_A__PIN}"),
                { operator: true },
            );
            expect(replace).toHaveBeenCalledTimes(1);
            expect(
                await service.refusedFolderSetting(
                    "tenant-a",
                    hsm("${EUDIPLO_TENANT_A__OTHER}"),
                ),
            ).toMatchObject({ code: "KMS_SETTING_REFUSED" });
        });

        it("accepts an aws-kms provider with both credentials, and removing a stored host-bound one", async () => {
            store.set("tenant-a", aws());
            const service = createService();

            await service.saveTenantConfig(
                "tenant-a",
                aws({ accessKeyId: "AKIA", secretAccessKey: "secret" }),
            );
            await service.saveTenantConfig("tenant-a", { providers: [] });
            expect(replace).toHaveBeenCalledTimes(2);
        });
    });
});
