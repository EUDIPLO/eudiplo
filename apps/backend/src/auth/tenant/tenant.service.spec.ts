import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import { Logger } from "@nestjs/common";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ConfigMigrationService } from "../../platform/config-portability/config-migration.service.js";
import { ConfigResourceRegistry } from "../../platform/config-portability/config-resource.registry.js";
import { TenantVariableNamespaceRegistry } from "../../platform/secrets/application/tenant-variable-namespaces.js";
import { TenantVariablePrefixTaken } from "./domain/tenant-data.js";
import { TenantEntity } from "./entities/tenant.entity.js";
import { TenantService } from "./tenant.service.js";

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
        delete: ReturnType<typeof vi.fn>;
    };
    let service: TenantService;
    let identityUsers: { removeTenantUsers: ReturnType<typeof vi.fn> };
    let identityClients: { removeTenantClients: ReturnType<typeof vi.fn> };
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
            delete: vi.fn(async (id: string) => {
                stored.delete(id);
            }),
        };
        identityUsers = { removeTenantUsers: vi.fn(async () => undefined) };
        identityClients = {
            removeTenantClients: vi.fn(async () => undefined),
        };
        service = new TenantService(
            identityClients as never,
            identityUsers as never,
            {} as never,
            {} as never,
            repository as never,
            {
                getUpDownCounter: vi.fn(() => ({ add: vi.fn() })),
            } as never,
            { deleteByTenant: vi.fn(async () => undefined) } as never,
            { registerTenantSetup: vi.fn() } as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            namespaces,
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

    test("deleting a tenant removes its people and clients at the identity provider first", async () => {
        const order: string[] = [];
        identityUsers.removeTenantUsers.mockImplementation(async () => {
            order.push("users");
        });
        identityClients.removeTenantClients.mockImplementation(async () => {
            order.push("clients");
        });
        repository.delete.mockImplementation(async (id: string) => {
            order.push("tenant");
            stored.delete(id);
        });

        await service.deleteTenant("acme-shop");

        expect(identityUsers.removeTenantUsers).toHaveBeenCalledWith(
            "acme-shop",
        );
        expect(identityClients.removeTenantClients).toHaveBeenCalledWith(
            "acme-shop",
        );
        // And once more after the tenant is gone, for what it added meanwhile.
        expect(order).toEqual([
            "users",
            "clients",
            "tenant",
            "users",
            "clients",
        ]);
    });

    test("keeps the tenant when the identity provider fails, so the delete can be repeated", async () => {
        identityUsers.removeTenantUsers.mockRejectedValueOnce(
            new Error("Keycloak unavailable"),
        );

        await expect(service.deleteTenant("acme-shop")).rejects.toThrow(
            "Keycloak unavailable",
        );

        expect(stored.has("acme-shop")).toBe(true);
        expect(repository.delete).not.toHaveBeenCalled();
    });

    test("records the delete before the second removal, whose failure surfaces so the delete is repeated", async () => {
        const record = vi.fn(async () => undefined);
        (
            service as unknown as { tenantActionLogService: object }
        ).tenantActionLogService = { record };
        identityUsers.removeTenantUsers
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(new Error("Keycloak unavailable"));

        await expect(
            service.deleteTenant("acme-shop", { roles: [] } as never),
        ).rejects.toThrow("Keycloak unavailable");

        expect(stored.has("acme-shop")).toBe(false);
        expect(record).toHaveBeenCalledWith(
            expect.objectContaining({
                tenantId: "acme-shop",
                actionType: "tenant_deleted",
            }),
        );
        // The repeat finds no tenant and removes what is left.
        await service.deleteTenant("acme-shop");
        expect(identityUsers.removeTenantUsers).toHaveBeenCalledTimes(4);
    });

    test("deleting an ID without a tenant removes what an earlier delete left at the identity provider", async () => {
        await service.deleteTenant("gone");

        expect(identityUsers.removeTenantUsers).toHaveBeenCalledWith("gone");
        expect(identityClients.removeTenantClients).toHaveBeenCalledWith(
            "gone",
        );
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
