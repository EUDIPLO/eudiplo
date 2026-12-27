import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ConfigMigrationService } from "../../platform/config-portability/config-migration.service.js";
import { ConfigResourceRegistry } from "../../platform/config-portability/config-resource.registry.js";
import { TenantVariableNamespaceRegistry } from "../../platform/secrets/application/tenant-variable-namespaces.js";
import {
    DELETE_CLAIM_MS,
    deleteClaim,
    TenantDeleteRunning,
    TenantDeleteSuperseded,
    TenantIdentitiesRemain,
    TenantVariablePrefixTaken,
} from "./domain/tenant-data.js";
import { TenantEntity } from "./entities/tenant.entity.js";
import { TenantService } from "./tenant.service.js";

/** Clients and users where the identity provider holds none of a tenant. */
const noAccounts = {
    countTenantClients: async () => 0,
    countTenantUsers: async () => 0,
    removeTenantClients: async () => 0,
    removeTenantUsers: async () => 0,
};

describe("TenantService updates", () => {
    let storedTenant: TenantEntity;
    let repository: {
        getWithClients: ReturnType<typeof vi.fn>;
        update: ReturnType<typeof vi.fn>;
    };
    let service: TenantService;
    let keyChains: {
        assertAccessKeyChain: ReturnType<typeof vi.fn>;
        getDefaultAccessKeyChain: ReturnType<typeof vi.fn>;
    };
    let auditLog: { record: ReturnType<typeof vi.fn> };

    beforeEach(() => {
        storedTenant = {
            id: "tenant",
            name: "Tenant",
            description: "Existing description",
            status: "active",
            clients: [],
        };
        repository = {
            getWithClients: vi.fn(async () => ({ ...storedTenant })),
            update: vi.fn(async (_criteria, update) => {
                Object.assign(storedTenant, update);
                return { affected: 1 };
            }),
        };

        keyChains = {
            assertAccessKeyChain: vi.fn(async () => undefined),
            getDefaultAccessKeyChain: vi.fn(async () => ({})),
        };
        auditLog = { record: vi.fn(async () => undefined) };
        service = new TenantService(
            {} as never,
            {} as never,
            {} as never,
            repository as never,
            {
                getUpDownCounter: vi.fn(() => ({ add: vi.fn() })),
            } as never,
            {} as never,
            { registerTenantSetup: vi.fn() } as never,
            auditLog as never,
            {} as never,
            {} as never,
            {} as never,
            keyChains as never,
            {} as never,
            {} as never,
            new TenantVariableNamespaceRegistry(),
            noAccounts as never,
        );
    });

    test("preserves the existing description when it is omitted", async () => {
        const updated = await service.updateTenant("tenant", {
            name: "Renamed",
        });

        expect(updated.description).toBe("Existing description");
        expect(repository.update).toHaveBeenCalledWith("tenant", {
            name: "Renamed",
        });
    });

    test("replaces an existing description", async () => {
        const updated = await service.updateTenant("tenant", {
            description: "Updated description",
        });

        expect(updated.description).toBe("Updated description");
    });

    test("persists null to clear an existing description", async () => {
        const updated = await service.updateTenant("tenant", {
            description: null,
        });

        expect(updated.description).toBeNull();
        expect(repository.update).toHaveBeenCalledWith("tenant", {
            description: null,
        });
    });

    describe("setDefaultAccessKeyChain", () => {
        const actor = { client: { clientId: "admin" } } as never;
        const meta = {} as never;

        test("checks a new default access key chain before saving it", async () => {
            await service.setDefaultAccessKeyChain(
                "tenant",
                "access",
                actor,
                meta,
            );

            expect(keyChains.assertAccessKeyChain).toHaveBeenCalledWith(
                "tenant",
                "access",
            );
            expect(storedTenant.defaultKeyChains).toEqual({ access: "access" });
        });

        test("saves nothing when the default access key chain is refused", async () => {
            keyChains.assertAccessKeyChain.mockRejectedValueOnce(
                new Error("not an access key chain"),
            );

            await expect(
                service.setDefaultAccessKeyChain(
                    "tenant",
                    "attestation",
                    actor,
                    meta,
                ),
            ).rejects.toThrow("not an access key chain");
            expect(repository.update).not.toHaveBeenCalled();
        });

        test("removes the default access key chain with null without a check", async () => {
            storedTenant.defaultKeyChains = { access: "access" };

            await service.setDefaultAccessKeyChain("tenant", null, actor, meta);

            expect(keyChains.assertAccessKeyChain).not.toHaveBeenCalled();
            expect(storedTenant.defaultKeyChains).toBeNull();
        });

        test("records a changed default access key chain in the audit log", async () => {
            storedTenant.defaultKeyChains = null;

            await service.setDefaultAccessKeyChain(
                "tenant",
                "access",
                actor,
                meta,
            );

            expect(auditLog.record).toHaveBeenCalledWith(
                expect.objectContaining({
                    actionType: "tenant_updated",
                    changedFields: ["defaultKeyChains"],
                    before: expect.objectContaining({
                        defaultKeyChains: null,
                    }),
                    after: expect.objectContaining({
                        defaultKeyChains: { access: "access" },
                    }),
                }),
            );
        });
    });
});

describe("TenantService setupTenant", () => {
    test.each([String.raw`x\..\victim`, "kms.json"])(
        "skips the folder %j, which is no tenant folder name",
        async (tenantId) => {
            const repository = { findActive: vi.fn() };
            const service = new TenantService(
                {} as never,
                { getOrThrow: vi.fn(() => "/config") } as never,
                {} as never,
                repository as never,
                {
                    getUpDownCounter: vi.fn(() => ({ add: vi.fn() })),
                } as never,
                {} as never,
                { registerTenantSetup: vi.fn() } as never,
                {} as never,
                {} as never,
                {} as never,
                {} as never,
                {} as never,
                {} as never,
                {} as never,
                new TenantVariableNamespaceRegistry(),
            );

            await expect(service.setupTenant(tenantId)).resolves.toBe(false);
            expect(repository.findActive).not.toHaveBeenCalled();
        },
    );
});

describe("TenantService variable prefixes", () => {
    let namespaces: TenantVariableNamespaceRegistry;
    let repository: {
        list: ReturnType<typeof vi.fn>;
        save: ReturnType<typeof vi.fn>;
        findById: ReturnType<typeof vi.fn>;
        getForToken: ReturnType<typeof vi.fn>;
        replaceTokensValidAfter: ReturnType<typeof vi.fn>;
        update: ReturnType<typeof vi.fn>;
        delete: ReturnType<typeof vi.fn>;
        deleteClaimed: ReturnType<typeof vi.fn>;
    };
    let service: TenantService;
    /** The stored tenants, as the database holds them. */
    let stored: Map<string, { id: string }>;

    beforeEach(() => {
        namespaces = new TenantVariableNamespaceRegistry();
        stored = new Map([
            ["acme-shop", { id: "acme-shop" }],
            ["beta", { id: "beta" }],
        ]);
        repository = {
            list: vi.fn(async () => [...stored.values()]),
            save: vi.fn(async (tenant: { id: string }) => {
                stored.set(tenant.id, tenant);
                return tenant;
            }),
            findById: vi.fn(async (id: string) => stored.get(id) ?? null),
            getForToken: vi.fn(async () => ({ tokensValidAfter: null })),
            replaceTokensValidAfter: vi.fn(async () => true),
            update: vi.fn(async () => undefined),
            delete: vi.fn(async (id: string) => {
                stored.delete(id);
            }),
            deleteClaimed: vi.fn(async (id: string) => stored.delete(id)),
        };
        service = new TenantService(
            noAccounts as never,
            {} as never,
            {} as never,
            repository as never,
            {
                getUpDownCounter: vi.fn(() => ({ add: vi.fn() })),
            } as never,
            { deleteByTenant: vi.fn(async () => undefined) } as never,
            { registerTenantSetup: vi.fn() } as never,
            { hasEntries: vi.fn(async () => false) } as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            namespaces,
            noAccounts as never,
        );
        vi.spyOn(
            service as unknown as { setUpTenant: () => Promise<void> },
            "setUpTenant",
        ).mockResolvedValue(undefined);
    });

    test("loads the tenants into the registry when the module starts", async () => {
        await service.onModuleInit();

        expect(namespaces.prefix("acme-shop")).toBe("EUDIPLO_ACME_SHOP__");
        expect(namespaces.sharingPrefix("acme_shop")).toBe("acme-shop");
    });

    test("logs two stored tenants that share a prefix once, and gives neither one", async () => {
        repository.list.mockResolvedValueOnce([
            { id: "acme_shop" },
            { id: "acme-shop" },
        ]);
        const error = vi
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => undefined);
        try {
            await service.onModuleInit();

            expect(error).toHaveBeenCalledTimes(1);
            expect(error.mock.calls[0][0]).toContain(
                "Tenants 'acme-shop' and 'acme_shop' map to the same variable prefix",
            );
            expect(namespaces.prefix("acme-shop")).toBeUndefined();
            expect(namespaces.prefix("acme_shop")).toBeUndefined();
        } finally {
            error.mockRestore();
        }
    });

    test("refuses with 409 a tenant whose ID maps to another tenant's prefix, and saves nothing", async () => {
        await service.onModuleInit();

        const created = service.createTenant({ id: "acme_shop" } as never);

        await expect(created).rejects.toBeInstanceOf(TenantVariablePrefixTaken);
        await expect(
            service.createTenant({ id: "acme_shop" } as never),
        ).rejects.toThrow(
            "Tenant ID 'acme_shop' maps to the same variable prefix as the tenant 'acme-shop'",
        );
        expect(repository.save).not.toHaveBeenCalled();
        expect(namespaces.prefix("acme-shop")).toBe("EUDIPLO_ACME_SHOP__");
    });

    test("keeps the registry current when tenants are created and deleted", async () => {
        await service.onModuleInit();

        await service.createTenant({ id: "gamma" } as never);
        expect(namespaces.prefix("gamma")).toBe("EUDIPLO_GAMMA__");
        // Creating the same tenant again is no conflict with itself.
        await expect(
            service.createTenant({ id: "gamma" } as never),
        ).resolves.toBeDefined();
        await expect(
            service.createTenant({ id: "gamma-" } as never),
        ).rejects.toThrow(TenantVariablePrefixTaken);

        await service.deleteTenant("acme-shop");
        await expect(
            service.createTenant({ id: "acme_shop" } as never),
        ).resolves.toBeDefined();
        expect(namespaces.prefix("acme_shop")).toBe("EUDIPLO_ACME_SHOP__");
    });

    test("refuses a tenant that another replica created, which this registry does not know", async () => {
        await service.onModuleInit();
        // Created through another replica after this one started.
        stored.set("gamma-delta", { id: "gamma-delta" });

        await expect(
            service.createTenant({ id: "gamma_delta" } as never),
        ).rejects.toThrow(
            "Tenant ID 'gamma_delta' maps to the same variable prefix as the tenant 'gamma-delta'",
        );
        expect(stored.has("gamma_delta")).toBe(false);
    });

    test("creates an existing tenant of a pair from before 11.0 again without a conflict", async () => {
        stored.set("Acme", { id: "Acme" });
        stored.set("acme", { id: "acme" });
        await service.onModuleInit();

        await expect(
            service.createTenant({ id: "acme" } as never),
        ).resolves.toBeDefined();
        expect(repository.delete).not.toHaveBeenCalled();
        // Neither gets variables while both exist.
        expect(namespaces.prefix("acme")).toBeUndefined();
    });

    test("removes a new tenant again when a colliding one was created at the same time", async () => {
        await service.onModuleInit();
        // The colliding tenant is stored while this create saves its own.
        repository.save.mockImplementationOnce(
            async (tenant: { id: string }) => {
                stored.set("delta-x", { id: "delta-x" });
                stored.set(tenant.id, tenant);
                return tenant;
            },
        );

        await expect(
            service.createTenant({ id: "delta_x" } as never),
        ).rejects.toBeInstanceOf(TenantVariablePrefixTaken);
        expect(stored.has("delta_x")).toBe(false);
        expect(stored.has("delta-x")).toBe(true);
        expect(namespaces.prefix("delta_x")).toBe("EUDIPLO_DELTA_X__");
    });
});

describe("TenantService info.json secret fields", () => {
    const service = new TenantService(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        { getUpDownCounter: vi.fn(() => ({ add: vi.fn() })) } as never,
        {} as never,
        { registerTenantSetup: vi.fn() } as never,
        {} as never,
        {} as never,
        new ConfigMigrationService(new ConfigResourceRegistry()),
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        new TenantVariableNamespaceRegistry(),
    );
    const upgrade = (spec: Record<string, unknown>) =>
        (
            Reflect.get(service, "upgradeTenantConfig") as (
                tenantId: string,
                raw: string,
            ) => { spec: Record<string, any> }
        ).call(
            service,
            "acme",
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec,
            }),
        ).spec;
    const publication = (secretAccessKey: string) => ({
        type: "s3",
        endpoint: "https://s3.example.com",
        region: "eu-central-1",
        bucket: "status-lists",
        accessKeyId: "AKIA",
        secretAccessKey,
    });

    test("reads a whole ${NAME} secret access key as the reference ${env:NAME}", () => {
        expect(
            upgrade({
                name: "Acme ${EUDIPLO_ACME__NAME}",
                statusListPublication: publication("${EUDIPLO_X__S3}"),
            }),
        ).toMatchObject({
            // Only the secret field: info.json resolves no other variable.
            name: "Acme ${EUDIPLO_ACME__NAME}",
            statusListPublication: { secretAccessKey: "${env:EUDIPLO_X__S3}" },
        });
    });

    test("keeps the escaped form $${NAME} as text", () => {
        expect(
            upgrade({
                name: "Acme $${EUDIPLO_ACME__NAME}",
                statusListPublication: publication("$${EUDIPLO_X__S3}"),
            }),
        ).toMatchObject({
            name: "Acme ${EUDIPLO_ACME__NAME}",
            statusListPublication: { secretAccessKey: "${EUDIPLO_X__S3}" },
        });
    });

    test("refuses a default in the secret access key, without the default", () => {
        let message = "";
        try {
            upgrade({
                name: "Acme",
                statusListPublication: publication(
                    "${EUDIPLO_ACME__S3:s3-default-secret}",
                ),
            });
        } catch (error) {
            message = (error as Error).message;
        }
        expect(message).toBe(
            "spec.statusListPublication.secretAccessKey: ${EUDIPLO_ACME__S3} in a secret field is read when it is used and has no default; set EUDIPLO_ACME__S3 instead of a default, or write the value",
        );
    });
});

describe("TenantService and a deleted tenant's ID", () => {
    const operator = { client: { clientId: "root" } } as never;
    const NOW = new Date("2026-03-01T10:15:30.250Z");
    let stored: Set<string>;
    /** `tokensValidAfter` of the tenant. */
    let limit: Date | null;
    let calls: string[];
    let clients: Record<string, ReturnType<typeof vi.fn>>;
    let users: Record<string, ReturnType<typeof vi.fn>>;
    let files: Record<string, ReturnType<typeof vi.fn>>;
    let auditLog: Record<string, ReturnType<typeof vi.fn>>;
    let repository: Record<string, ReturnType<typeof vi.fn>>;
    let service: TenantService;

    beforeEach(() => {
        vi.useFakeTimers({ now: NOW });
        stored = new Set();
        limit = null;
        calls = [];
        const sameLimit = (value: Date | null) =>
            limit?.getTime() === value?.getTime();
        const setLimit = (value: Date | null) => {
            limit = value;
        };
        const step = <T>(name: string, result: T) =>
            vi.fn(async () => {
                calls.push(name);
                return result;
            });
        clients = {
            assertCanCreateClients: vi.fn(),
            getClientById: vi.fn(async () => null),
            addClient: vi.fn(async () => ({
                clientId: "acme-admin",
                clientSecret: "new",
            })),
            countTenantClients: vi.fn(async () => 0),
            removeTenantClients: step("clients", 2),
        };
        users = {
            countTenantUsers: vi.fn(async () => 0),
            removeTenantUsers: step("users", 3),
        };
        files = { deleteByTenant: step("files", undefined) };
        auditLog = {
            hasEntries: vi.fn(async () => false),
            setAsideFormerTenant: step("set aside", undefined),
            record: vi.fn(async () => undefined),
        };
        repository = {
            list: vi.fn(async () => [...stored].map((id) => ({ id }))),
            findById: vi.fn(async (id: string) =>
                stored.has(id) ? { id } : null,
            ),
            save: vi.fn(async (tenant: { id: string }) => {
                calls.push("save");
                stored.add(tenant.id);
                return { id: tenant.id };
            }),
            update: vi.fn(async () => undefined),
            delete: vi.fn(async (id: string) => {
                calls.push("delete");
                stored.delete(id);
            }),
            getForToken: vi.fn(async (id: string) => ({
                tenant: { id },
                tokensValidAfter: limit,
            })),
            replaceTokensValidAfter: vi.fn(
                async (_id: string, expected: Date | null, next: Date | null) =>
                    sameLimit(expected) && (setLimit(next), true),
            ),
            deleteClaimed: vi.fn(
                async (id: string, claim: Date) =>
                    sameLimit(claim) &&
                    (calls.push("delete"), stored.delete(id)),
            ),
        };
        service = new TenantService(
            clients as never,
            {} as never,
            { onTenantInit: vi.fn(async () => undefined) } as never,
            repository as never,
            {
                getUpDownCounter: vi.fn(() => ({ add: vi.fn() })),
            } as never,
            files as never,
            { registerTenantSetup: vi.fn() } as never,
            auditLog as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            new TenantVariableNamespaceRegistry(),
            users as never,
        );
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    test("removes the accounts before the tenant and records how many", async () => {
        stored.add("acme");

        await service.deleteTenant("acme", operator);

        expect(calls).toEqual(["clients", "users", "files", "delete"]);
        expect(auditLog.record).toHaveBeenCalledWith(
            expect.objectContaining({
                actionType: "tenant_deleted",
                after: { removedUsers: 3, removedClients: 2 },
            }),
        );
    });

    test.each(["removeTenantClients", "removeTenantUsers"])(
        "keeps the tenant and its files when %s fails, and can be repeated",
        async (method) => {
            stored.add("acme");
            const provider = method === "removeTenantUsers" ? users : clients;
            provider[method].mockRejectedValueOnce(new Error("Keycloak down"));

            await expect(
                service.deleteTenant("acme", operator),
            ).rejects.toThrow("Keycloak down");
            expect(stored.has("acme")).toBe(true);
            expect(calls).not.toContain("files");
            expect(auditLog.record).not.toHaveBeenCalled();

            await service.deleteTenant("acme", operator);
            expect(stored.has("acme")).toBe(false);
        },
    );

    const accessWithTokenOf = (issuedAt: Date) =>
        service.getTenantOfToken("acme", issuedAt.getTime() / 1000);
    /** An unfinished delete that no longer shows a sign of life. */
    const interruptedClaim = () =>
        deleteClaim(new Date(NOW.getTime() - DELETE_CLAIM_MS));

    test.each([
        ["", () => null],
        [" with an earlier limit on tokens", () => new Date(5)],
        [" after an interrupted delete", interruptedClaim],
    ])(
        "refuses the tenant's tokens while its accounts are removed, and older ones after a failure%s",
        async (_name, before) => {
            stored.add("acme");
            limit = before();
            clients.removeTenantClients.mockImplementation(async () => {
                await expect(accessWithTokenOf(NOW)).resolves.toBe("deleting");
                throw new Error("Keycloak down");
            });

            await expect(
                service.deleteTenant("acme", operator),
            ).rejects.toThrow("Keycloak down");

            expect(limit).toEqual(NOW);
        },
    );

    test.each([
        // With Keycloak, tokens of the removed accounts must stay refused.
        ["files", 2, "no limit", () => null, NOW],
        ["row", 2, "no limit", () => null, NOW],
        // Other providers keep the accounts, so their tokens work as before.
        ["files", 0, "no limit", () => null, null],
        ["row", 0, "a limit", () => new Date(5), new Date(5)],
        ["row", 0, "an interrupted delete", interruptedClaim, NOW],
    ])(
        "gives access back when deleting the tenant's %s fails after %d accounts were removed (before: %s)",
        async (part, removed, _name, before, after) => {
            stored.add("acme");
            limit = before();
            clients.removeTenantClients.mockResolvedValue(removed);
            users.removeTenantUsers.mockResolvedValue(0);
            const failing =
                part === "files"
                    ? files.deleteByTenant
                    : repository.deleteClaimed;
            failing.mockRejectedValueOnce(new Error("storage down"));

            await expect(
                service.deleteTenant("acme", operator),
            ).rejects.toThrow("storage down");

            expect(stored.has("acme")).toBe(true);
            expect(limit).toEqual(after);
            expect(auditLog.record).not.toHaveBeenCalled();

            await service.deleteTenant("acme", operator);
            expect(stored.has("acme")).toBe(false);
        },
    );

    test("reports why the delete failed when access cannot be given back either", async () => {
        stored.add("acme");
        files.deleteByTenant.mockImplementation(async () => {
            repository.replaceTokensValidAfter.mockRejectedValue(
                new Error("db down"),
            );
            throw new Error("storage down");
        });
        const error = vi
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => undefined);
        try {
            await expect(
                service.deleteTenant("acme", operator),
            ).rejects.toThrow("storage down");
            expect(error.mock.calls[0][0]).toContain("tokens stay refused");
        } finally {
            error.mockRestore();
        }
    });

    test("refuses a second delete while one runs, which changes nothing", async () => {
        stored.add("acme");
        files.deleteByTenant.mockImplementationOnce(async () => {
            calls = [];
            const claim = limit;
            await expect(
                service.deleteTenant("acme", operator),
            ).rejects.toBeInstanceOf(TenantDeleteRunning);
            expect(calls).toEqual([]);
            expect(limit).toBe(claim);
            throw new Error("storage down");
        });

        await expect(service.deleteTenant("acme", operator)).rejects.toThrow(
            "storage down",
        );
        expect(limit).toEqual(NOW);
    });

    test("lets only one of two deletes that start together remove accounts", async () => {
        stored.add("acme");
        files.deleteByTenant.mockRejectedValue(new Error("storage down"));

        const results = await Promise.allSettled([
            service.deleteTenant("acme", operator),
            service.deleteTenant("acme", operator),
        ]);

        const reasons = results.map(
            (result) => (result as PromiseRejectedResult).reason,
        );
        expect(
            reasons.filter((reason) => reason instanceof TenantDeleteRunning),
        ).toHaveLength(1);
        expect(calls.filter((call) => call === "clients")).toHaveLength(1);
        expect(limit).toEqual(NOW);
    });

    test("keeps other deletes away for as long as the delete makes progress", async () => {
        stored.add("acme");
        const almost = DELETE_CLAIM_MS - 1;
        const refusesAnother = async () => {
            vi.setSystemTime(Date.now() + almost);
            await expect(
                service.deleteTenant("acme", operator),
            ).rejects.toBeInstanceOf(TenantDeleteRunning);
        };
        const slowly = async (_id: string, onProgress: () => Promise<void>) => {
            for (let batch = 0; batch < 3; batch++) {
                await refusesAnother();
                await onProgress();
            }
            await refusesAnother();
            return 1;
        };
        clients.removeTenantClients.mockImplementationOnce(slowly);
        users.removeTenantUsers.mockImplementationOnce(slowly);
        files.deleteByTenant.mockImplementationOnce(refusesAnother);

        await service.deleteTenant("acme", operator);
        expect(stored.has("acme")).toBe(false);
    });

    test.each([
        ["another delete took it over", () => deleteClaim(new Date())],
        ["its ID was given to a new tenant", () => new Date(7)],
    ])(
        "a stale delete leaves the tenant alone once %s",
        async (_name, current) => {
            stored.add("acme");
            let taken: Date | undefined;
            clients.removeTenantClients.mockImplementationOnce(async () => {
                vi.setSystemTime(Date.now() + DELETE_CLAIM_MS);
                taken = limit = current();
                return 1;
            });

            await expect(
                service.deleteTenant("acme", operator),
            ).rejects.toBeInstanceOf(TenantDeleteSuperseded);

            expect(limit).toBe(taken);
            expect(stored.has("acme")).toBe(true);
            expect(calls).toEqual([]);
        },
    );

    test("keeps a tenant re-created while the stale delete removed its files", async () => {
        stored.add("acme");
        files.deleteByTenant.mockImplementationOnce(async () => {
            limit = null;
        });

        await expect(
            service.deleteTenant("acme", operator),
        ).rejects.toBeInstanceOf(TenantDeleteSuperseded);
        expect(stored.has("acme")).toBe(true);
        expect(limit).toBeNull();
    });

    test("gives access back when a renewal of the claim fails", async () => {
        stored.add("acme");
        clients.removeTenantClients.mockImplementationOnce(async () => {
            repository.replaceTokensValidAfter.mockRejectedValueOnce(
                new Error("db down"),
            );
            return 1;
        });

        await expect(service.deleteTenant("acme", operator)).rejects.toThrow(
            "db down",
        );
        expect(limit).toEqual(NOW);
    });

    test("refuses every token of a tenant whose delete was interrupted", async () => {
        limit = interruptedClaim();

        await expect(
            accessWithTokenOf(new Date(NOW.getTime() + 60_000)),
        ).resolves.toBe("deleting");
    });

    test("removes only accounts for an ID without a tenant", async () => {
        await service.deleteTenant("acme", operator);

        expect(calls).toEqual(["clients", "users"]);
    });

    test.each([
        ["sets up a tenant of a prepared realm", false, true],
        ["skips a tenant whose ID was used before", true, false],
    ])("the startup import %s", async (_name, used, imported) => {
        const folder = mkdtempSync(join(tmpdir(), "tenant-setup-"));
        mkdirSync(join(folder, "acme"));
        writeFileSync(
            join(folder, "acme", "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec: { name: "ACME" },
            }),
        );
        users.countTenantUsers.mockResolvedValue(2);
        auditLog.hasEntries.mockResolvedValue(used);
        repository.findActive = vi.fn(async () => null);
        const internals = service as unknown as {
            configService: unknown;
            configOwnershipService: unknown;
            configMigrationService: unknown;
            logger: Logger;
        };
        internals.configService = { getOrThrow: () => folder };
        internals.configOwnershipService = {
            markApplied: vi.fn(async () => undefined),
        };
        internals.configMigrationService = new ConfigMigrationService(
            new ConfigResourceRegistry(),
        );
        const error = vi
            .spyOn(internals.logger, "error")
            .mockImplementation(() => undefined);
        vi.spyOn(internals.logger, "warn").mockImplementation(() => undefined);
        try {
            await expect(service.setupTenant("acme")).resolves.toBe(imported);

            expect(stored.has("acme")).toBe(imported);
            if (!imported)
                expect(error.mock.calls[0][0]).toContain("still has accounts");
        } finally {
            vi.restoreAllMocks();
            rmSync(folder, { recursive: true, force: true });
        }
    });

    test("creates a tenant with an unused ID without a limit on tokens", async () => {
        await service.createTenant({ id: "acme" } as never, operator);

        expect(repository.save).toHaveBeenCalledWith({ id: "acme" });
        expect(auditLog.setAsideFormerTenant).not.toHaveBeenCalled();
    });

    test("sets the old audit log aside before a tenant gets a used ID, and refuses older tokens", async () => {
        auditLog.hasEntries.mockResolvedValue(true);

        await service.createTenant({ id: "acme" } as never, operator);

        expect(calls).toEqual(["set aside", "save"]);
        expect(repository.save).toHaveBeenCalledWith({
            id: "acme",
            tokensValidAfter: NOW,
        });
    });

    test("saves no tenant when the old audit log cannot be set aside", async () => {
        auditLog.hasEntries.mockResolvedValue(true);
        auditLog.setAsideFormerTenant.mockRejectedValue(new Error("db down"));

        await expect(
            service.createTenant({ id: "acme" } as never, operator),
        ).rejects.toThrow("db down");
        expect(repository.save).not.toHaveBeenCalled();
    });

    test("changes neither when an existing tenant is created again, but gives its admin a new secret", async () => {
        stored.add("acme");
        auditLog.hasEntries.mockResolvedValue(true);

        const created = await service.createTenant(
            { id: "acme", roles: ["tenant:admin"] } as never,
            operator,
        );

        expect(auditLog.setAsideFormerTenant).not.toHaveBeenCalled();
        expect(repository.save.mock.calls[0][0]).not.toHaveProperty(
            "tokensValidAfter",
        );
        expect(clients.addClient).toHaveBeenCalledWith(
            "acme",
            expect.objectContaining({ clientId: "acme-admin" }),
            { newSecret: true },
        );
        expect(created.client?.clientSecret).toBe("new");
    });

    test.each([
        ["users", true, false],
        ["clients", true, false],
        // The startup import, for an ID that had a tenant.
        ["users", false, true],
    ])(
        "refuses an ID with %s left at the identity provider (API: %s, used before: %s)",
        async (kind, api, used) => {
            auditLog.hasEntries.mockResolvedValue(used);
            if (kind === "users") users.countTenantUsers.mockResolvedValue(1);
            else clients.countTenantClients.mockResolvedValue(1);

            await expect(
                service.createTenant(
                    { id: "acme" } as never,
                    api ? operator : undefined,
                    undefined,
                    { startupImport: !api },
                ),
            ).rejects.toBeInstanceOf(TenantIdentitiesRemain);
            expect(calls).toEqual([]);
        },
    );

    test.each(["countTenantUsers", "countTenantClients"])(
        "creates nothing when %s fails",
        async (method) => {
            const provider = method === "countTenantUsers" ? users : clients;
            provider[method].mockRejectedValue(new Error("Keycloak down"));

            await expect(
                service.createTenant({ id: "acme" } as never, operator),
            ).rejects.toThrow("Keycloak down");
            expect(calls).toEqual([]);
        },
    );

    test("records the removal of accounts left for an ID without a tenant, so that the ID counts as used", async () => {
        await service.deleteTenant("acme", operator);

        expect(auditLog.record).toHaveBeenCalledWith(
            expect.objectContaining({
                tenantId: "acme",
                actionType: "tenant_deleted",
                after: { removedUsers: 3, removedClients: 2 },
            }),
        );
    });

    test("lets the startup import create a new tenant for people of a prepared realm, with a warning", async () => {
        users.countTenantUsers.mockResolvedValue(2);
        const warn = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);
        try {
            await service.createTenant(
                { id: "acme" } as never,
                undefined,
                undefined,
                { startupImport: true },
            );

            expect(stored.has("acme")).toBe(true);
            expect(warn.mock.calls[0][0]).toContain("2 user(s)");
        } finally {
            warn.mockRestore();
        }
    });

    test.each([
        ["before the tenant was created again", -1, "former"],
        ["in the same second", 0, { id: "acme" }],
        ["later", 60, { id: "acme" }],
        ["without iat", undefined, "former"],
    ])("a token issued %s", async (_name, offset, expected) => {
        repository.getForToken.mockResolvedValue({
            tenant: { id: "acme" },
            tokensValidAfter: NOW,
        });
        const second = Math.floor(NOW.getTime() / 1000);

        await expect(
            service.getTenantOfToken(
                "acme",
                offset === undefined ? undefined : second + offset,
            ),
        ).resolves.toEqual(expected);
    });

    test("accepts every token for a tenant with an unused ID", async () => {
        repository.getForToken.mockResolvedValue({
            tenant: { id: "acme" },
            tokensValidAfter: null,
        });

        await expect(
            service.getTenantOfToken("acme", undefined),
        ).resolves.toEqual({ id: "acme" });
    });
});
