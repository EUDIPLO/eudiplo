import { describe, expect, it, vi } from "vitest";
import { KeycloakClientsProvider } from "./client/adapters/keycloak-clients.service.js";
import { KeycloakUsersProvider } from "./user/adapters/keycloak-users.service.js";

/**
 * What a deleted tenant leaves in Keycloak would work again in a tenant
 * created later under the same ID: its people sign in with their roles, and
 * its clients get tokens with its `tenant_id`.
 */
describe("removing a tenant from Keycloak", () => {
    it("deletes the people of the tenant, and nobody else", async () => {
        const kc = {
            users: {
                find: vi.fn().mockResolvedValue([
                    { id: "alice", attributes: { tenant_id: ["acme"] } },
                    { id: "bob", attributes: { tenant_id: "acme" } },
                    { id: "carol", attributes: { tenant_id: ["acme-2"] } },
                    { id: "operator" },
                    // Deleted with its client.
                    {
                        id: "service-account",
                        serviceAccountClientId: "acme-admin",
                        attributes: { tenant_id: ["acme"] },
                    },
                ]),
                del: vi.fn().mockResolvedValue(undefined),
            },
        };
        const users = Object.assign(
            Object.create(KeycloakUsersProvider.prototype),
            { kc },
        ) as KeycloakUsersProvider;

        await users.removeTenantUsers("acme");

        expect(kc.users.find).toHaveBeenCalledWith({
            q: "tenant_id:acme",
            first: 0,
            max: 100,
        });
        expect(kc.users.del.mock.calls).toEqual([
            [{ id: "alice" }],
            [{ id: "bob" }],
        ]);
    });

    it("deletes the clients of the tenant with their records, and no instance client", async () => {
        const kc = {
            clients: {
                find: vi.fn().mockResolvedValue([
                    { id: "kc-admin", attributes: { tenant_id: "acme" } },
                    // Not in EUDIPLO's records, such as one left by a delete.
                    { id: "kc-left", attributes: { tenant_id: "acme" } },
                    { id: "kc-other", attributes: { tenant_id: "beta" } },
                    { id: "kc-bootstrap", clientId: "root" },
                    { id: "kc-ui", clientId: "eudiplo-ui" },
                ]),
                del: vi.fn().mockResolvedValue(undefined),
            },
        };
        const clientRepo = { delete: vi.fn() };
        const clients = Object.assign(
            Object.create(KeycloakClientsProvider.prototype),
            { kc, clientRepo },
        ) as KeycloakClientsProvider;

        await clients.removeTenantClients("acme");

        expect(kc.clients.del.mock.calls).toEqual([
            [{ id: "kc-admin" }],
            [{ id: "kc-left" }],
        ]);
        expect(clientRepo.delete).toHaveBeenCalledWith({ tenantId: "acme" });
    });
});
