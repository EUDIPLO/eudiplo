import { ConflictException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { KeycloakClientsProvider } from "./keycloak-clients.service.js";

describe("KeycloakClientsProvider.removeClient", () => {
    const tenantMapper = (tenantId: string) => ({
        protocolMapper: "oidc-hardcoded-claim-mapper",
        config: { "claim.name": "tenant_id", "claim.value": tenantId },
    });

    function setup(kcClient?: Record<string, unknown>) {
        const del = vi.fn();
        const getServiceAccountUser = vi.fn();
        const deleteRecord = vi.fn();
        const warn = vi.fn();
        const clients = Object.assign(
            Object.create(KeycloakClientsProvider.prototype),
            {
                kc: {
                    clients: {
                        find: vi
                            .fn()
                            .mockResolvedValue(kcClient ? [kcClient] : []),
                        del,
                        getServiceAccountUser,
                    },
                },
                clientRepo: {
                    findOneBy: vi.fn().mockResolvedValue({
                        clientId: "app",
                        tenantId: "tenant-1",
                        roles: ["clients:manage"],
                    }),
                    delete: deleteRecord,
                },
                logger: { warn },
            },
        ) as KeycloakClientsProvider;
        return { clients, del, getServiceAccountUser, deleteRecord, warn };
    }

    it("deletes the record when Keycloak no longer has the client", async () => {
        const { clients, del, deleteRecord, warn } = setup();

        await clients.removeClient("tenant-1", "app");

        expect(del).not.toHaveBeenCalled();
        expect(deleteRecord).toHaveBeenCalledOnce();
        expect(warn).not.toHaveBeenCalled();
    });

    it("deletes the tenant's client and its record", async () => {
        const { clients, del, deleteRecord, warn } = setup({
            id: "kc-app",
            attributes: { tenant_id: "tenant-1" },
        });

        await clients.removeClient("tenant-1", "app");

        expect(del).toHaveBeenCalledWith({ id: "kc-app" });
        expect(deleteRecord).toHaveBeenCalledWith({
            clientId: "app",
            tenant: { id: "tenant-1" },
        });
        expect(warn).not.toHaveBeenCalled();
    });

    it.each([
        ["names no tenant", {}],
        ["names another tenant", { attributes: { tenant_id: "tenant-2" } }],
        [
            "puts another tenant into its tokens",
            { protocolMappers: [tenantMapper("tenant-2")] },
        ],
    ])(
        "deletes only the record when the Keycloak client %s",
        async (_name, kcClient) => {
            const { clients, del, getServiceAccountUser, deleteRecord, warn } =
                setup({ id: "kc-other-app", clientId: "app", ...kcClient });

            await expect(
                clients.getClientRoles("tenant-1", "app", {
                    forDeletion: true,
                }),
            ).resolves.toEqual(["clients:manage"]);
            await clients.removeClient("tenant-1", "app");

            expect(getServiceAccountUser).not.toHaveBeenCalled();
            expect(del).not.toHaveBeenCalled();
            expect(deleteRecord).toHaveBeenCalledWith({
                clientId: "app",
                tenant: { id: "tenant-1" },
            });
            expect(warn).toHaveBeenCalledOnce();
        },
    );

    // Such a client still gets tokens for the tenant.
    it.each([
        ["lacks the attribute", {}],
        ["names another tenant", { attributes: { tenant_id: "tenant-2" } }],
    ])(
        "keeps client and record when a mapper names the tenant but the client %s",
        async (_name, kcClient) => {
            const { clients, del, deleteRecord } = setup({
                id: "kc-app",
                clientId: "app",
                protocolMappers: [tenantMapper("tenant-1")],
                ...kcClient,
            });

            await expect(
                clients.getClientRoles("tenant-1", "app", {
                    forDeletion: true,
                }),
            ).rejects.toBeInstanceOf(ConflictException);
            await expect(
                clients.removeClient("tenant-1", "app"),
            ).rejects.toBeInstanceOf(ConflictException);
            expect(del).not.toHaveBeenCalled();
            expect(deleteRecord).not.toHaveBeenCalled();
        },
    );
});

describe("KeycloakClientsProvider refusing a client whose mapper names the tenant", () => {
    it("says to set the attribute or remove the mapper", async () => {
        const clients = Object.assign(
            Object.create(KeycloakClientsProvider.prototype),
            {
                kc: {
                    clients: {
                        find: vi.fn().mockResolvedValue([
                            {
                                id: "kc-app",
                                clientId: "app",
                                protocolMappers: [
                                    {
                                        protocolMapper:
                                            "oidc-hardcoded-claim-mapper",
                                        config: {
                                            "claim.name": "tenant_id",
                                            "claim.value": "tenant-1",
                                        },
                                    },
                                ],
                            },
                        ]),
                    },
                },
            },
        ) as KeycloakClientsProvider;

        await expect(clients.removeClient("tenant-1", "app")).rejects.toThrow(
            "set the attribute to 'tenant-1' in Keycloak; otherwise remove its mapper",
        );
    });
});
