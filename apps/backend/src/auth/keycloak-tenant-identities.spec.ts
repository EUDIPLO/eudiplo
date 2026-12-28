import { BadGatewayException, Logger } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { ConflictError } from "../shared/domain/conflict-error.js";
import { KeycloakClientsProvider } from "./client/adapters/keycloak-clients.service.js";
import { orBadGateway, removeAllListed } from "./keycloak-tenant-identities.js";
import { KeycloakUsersProvider } from "./user/adapters/keycloak-users.service.js";

interface Account {
    id: string;
    clientId?: string;
    email?: string;
    attributes?: Record<string, unknown>;
    protocolMappers?: object[];
}

/** A page of the stored accounts, as Keycloak's list endpoints return it. */
const pageOf =
    (stored: Map<string, Account>) =>
    async ({ first, max }: { first: number; max: number }) =>
        [...stored.values()].slice(first, first + max);

const stored = (accounts: Account[]) =>
    new Map(accounts.map((account) => [account.id, account]));

const logger = { warn: vi.fn(), error: vi.fn() };

function usersProvider(
    accounts: Account[],
    roles: Record<string, { realm?: string[]; client?: [string, string] }> = {},
) {
    const users = stored(accounts);
    const kc = {
        clients: {
            find: vi.fn(
                pageOf(
                    stored(
                        ["account", "realm-management", "shop", "no-roles"].map(
                            (id) => ({ id, clientId: id }),
                        ),
                    ),
                ),
            ),
            listRoles: vi.fn(async ({ id }: { id: string }) =>
                id === "no-roles" ? [] : [{ name: "any" }],
            ),
        },
        users: {
            find: vi.fn(pageOf(users)),
            findOne: vi.fn(async ({ id }: { id: string }) => users.get(id)),
            del: vi.fn(async ({ id }: { id: string }) => {
                users.delete(id);
            }),
            update: vi.fn(async ({ id }: { id: string }, user: Account) => {
                users.set(id, user);
            }),
            listRealmRoleMappings: vi.fn(async () => []),
            listGroups: vi.fn(async () => []),
            listCompositeRealmRoleMappings: vi.fn(
                async ({ id }: { id: string }) =>
                    (roles[id]?.realm ?? []).map((name) => ({ name })),
            ),
            // Effective roles, so also those from groups and composite roles.
            listCompositeClientRoleMappings: vi.fn(
                async (query: { id: string; clientUniqueId: string }) => {
                    const [client, name] = roles[query.id]?.client ?? [];
                    return client === query.clientUniqueId ? [{ name }] : [];
                },
            ),
        },
    };
    const provider = Object.assign(
        Object.create(KeycloakUsersProvider.prototype),
        { kc, logger },
    ) as KeycloakUsersProvider;
    return { kc, users, provider };
}

function clientsProvider(accounts: Account[], mirrored: string[] = []) {
    const clients = stored(accounts);
    const kc = {
        clients: {
            find: vi.fn(pageOf(clients)),
            del: vi.fn(async ({ id }: { id: string }) => {
                clients.delete(id);
            }),
        },
    };
    const settings: Record<string, string> = {
        OIDC_CLIENT_ID: "eudiplo-admin",
        AUTH_CLIENT_ID: "root",
    };
    const provider = Object.assign(
        Object.create(KeycloakClientsProvider.prototype),
        {
            kc,
            logger,
            configService: { get: (key: string) => settings[key] },
            clientRepo: {
                findBy: vi.fn(async () =>
                    mirrored.map((clientId) => ({ clientId })),
                ),
            },
        },
    ) as KeycloakClientsProvider;
    return { kc, clients, provider };
}

/** A person an administrator added in Keycloak. */
const foreignUser = (id: string, tenant?: string): Account => ({
    id,
    email: `${id}@example.com`,
    attributes: { department: ["d"], ...(tenant && { tenant_id: [tenant] }) },
});
/** A person created through EUDIPLO. */
const user = (id: string, tenant?: string): Account => {
    const account = foreignUser(id, tenant);
    return {
        ...account,
        attributes: { ...account.attributes, eudiplo_created: ["true"] },
    };
};
const client = (id: string, tenant?: string): Account => ({
    id,
    clientId: id,
    attributes: tenant ? { tenant_id: tenant } : {},
});
const tenantMapper = (tenant: string) => ({
    protocolMapper: "oidc-hardcoded-claim-mapper",
    config: { "claim.name": "tenant_id", "claim.value": tenant },
});
const httpError = (status: number) =>
    Object.assign(new Error(`HTTP ${status}`), { response: { status } });

describe("KeycloakUsersProvider.removeTenantUsers", () => {
    it("deletes the people of every page, and only of exactly this tenant", async () => {
        const { users, provider } = usersProvider([
            ...Array.from({ length: 230 }, (_, i) => user(`u${i}`, "acme")),
            user("case", "ACME"),
            user("longer", "acme-2"),
            user("none"),
        ]);

        const onProgress = vi.fn(async () => undefined);
        await expect(
            provider.removeTenantUsers("acme", onProgress),
        ).resolves.toBe(230);
        expect(onProgress).toHaveBeenCalledTimes(23);

        expect([...users.keys()]).toEqual(["case", "longer", "none"]);
    });

    it("quotes the tenant ID in Keycloak's attribute search", async () => {
        const { kc, provider } = usersProvider([]);

        await provider.countTenantUsers('a"b\\c');

        expect(kc.users.find).toHaveBeenCalledWith(
            expect.objectContaining({ q: 'tenant_id:"a\\"b\\\\c"' }),
        );
    });

    it.each([
        ["manages tenants", { realm: ["tenants:manage"] }],
        ["administers the realm", { client: ["realm-management", "x"] }],
        ["uses another application", { client: ["shop", "buyer"] }],
    ])("only takes the tenant from a person who %s", async (_name, roles) => {
        const { kc, users, provider } = usersProvider([user("olga", "acme")], {
            olga: roles as never,
        });

        await expect(provider.removeTenantUsers("acme")).resolves.toBe(1);

        expect(kc.users.del).not.toHaveBeenCalled();
        // The other fields must be sent, or Keycloak clears them.
        expect(users.get("olga")).toEqual({
            id: "olga",
            email: "olga@example.com",
            attributes: { department: ["d"] },
        });
    });

    it.each([
        ["no mark", {}],
        ["another value as mark", { eudiplo_created: ["false"] }],
    ])("only takes the tenant from an account with %s", async (_name, mark) => {
        const account = foreignUser("erik", "acme");
        const { kc, users, provider } = usersProvider([
            {
                ...account,
                attributes: { ...account.attributes, ...mark },
            },
            user("alice", "acme"),
        ]);

        await expect(provider.removeTenantUsers("acme")).resolves.toBe(2);

        expect(kc.users.del.mock.calls).toEqual([[{ id: "alice" }]]);
        expect([...users.values()]).toEqual([foreignUser("erik")]);
    });

    it("fails when Keycloak keeps the tenant of an account", async () => {
        const { kc, provider } = usersProvider([foreignUser("erik", "acme")]);
        // As with a value from a read-only LDAP mapper.
        kc.users.update.mockResolvedValue(undefined);

        const removal = provider.removeTenantUsers("acme");
        await expect(removal).rejects.toBeInstanceOf(BadGatewayException);
        // Repeating the delete does not help, so the answer says what does.
        await expect(removal).rejects.toThrow(
            /was not deleted.*LDAP or identity provider mapper/,
        );
    });

    it("deletes nobody when the roles of a person cannot be read", async () => {
        const { kc, users, provider } = usersProvider([user("a", "acme")]);
        kc.users.listCompositeClientRoleMappings.mockRejectedValue(
            httpError(500),
        );

        await expect(provider.removeTenantUsers("acme")).rejects.toBeInstanceOf(
            BadGatewayException,
        );
        expect(users.size).toBe(1);
    });

    it("deletes a person with tenant roles and Keycloak's account roles", async () => {
        const { users, provider } = usersProvider([user("alice", "acme")], {
            alice: {
                realm: ["tenant:admin"],
                client: ["account", "view-profile"],
            },
        });

        await provider.removeTenantUsers("acme");

        expect(users.size).toBe(0);
    });

    it("fails with 502 when Keycloak fails halfway, and finishes when repeated", async () => {
        const { kc, users, provider } = usersProvider([
            user("a", "acme"),
            user("b", "acme"),
        ]);
        kc.users.del.mockImplementationOnce(async () => {
            throw httpError(500);
        });

        await expect(provider.removeTenantUsers("acme")).rejects.toBeInstanceOf(
            BadGatewayException,
        );
        await expect(provider.removeTenantUsers("acme")).resolves.toBe(1);
        expect(users.size).toBe(0);
    });

    it("counts a person someone else deleted meanwhile as removed", async () => {
        const { kc, users, provider } = usersProvider([user("a", "acme")]);
        kc.users.del.mockImplementationOnce(async ({ id }) => {
            users.delete(id);
            throw httpError(404);
        });

        await expect(provider.removeTenantUsers("acme")).resolves.toBe(1);
    });
});

describe("KeycloakUsersProvider.getUsers", () => {
    it("lists the people of the tenant in a realm of any size, and who created them", async () => {
        const { provider } = usersProvider([
            ...Array.from({ length: 1200 }, (_, i) => foreignUser(`x${i}`)),
            user("alice", "acme"),
            foreignUser("erik", "acme"),
        ]);

        const listed = await provider.getUsers("acme");

        expect(
            listed.map(({ id, createdByEudiplo }) => [id, createdByEudiplo]),
        ).toEqual([
            ["alice", true],
            ["erik", false],
        ]);
    });
});

describe("KeycloakClientsProvider.removeTenantClients", () => {
    it("deletes the clients of every page, and only of exactly this tenant", async () => {
        const { clients, provider } = clientsProvider([
            ...Array.from({ length: 130 }, (_, i) => client(`c${i}`, "acme")),
            client("other", "acme-2"),
            client("shop"),
        ]);

        const onProgress = vi.fn(async () => undefined);
        await expect(
            provider.removeTenantClients("acme", onProgress),
        ).resolves.toBe(130);
        expect(onProgress).toHaveBeenCalledTimes(13);

        expect([...clients.keys()]).toEqual(["other", "shop"]);
    });

    it("never deletes the instance's own clients", async () => {
        const { clients, provider } = clientsProvider(
            ["eudiplo-admin", "root", "eudiplo-ui"].map((id) =>
                client(id, "acme"),
            ),
        );

        await expect(provider.removeTenantClients("acme")).resolves.toBe(0);

        expect(clients.size).toBe(3);
    });

    it("deletes a client without the attribute only when EUDIPLO lists it, and counts it either way", async () => {
        const { clients, provider } = clientsProvider(
            [
                { ...client("old"), protocolMappers: [tenantMapper("acme")] },
                { ...client("own"), protocolMappers: [tenantMapper("acme")] },
                { ...client("beta"), protocolMappers: [tenantMapper("beta")] },
            ],
            ["old", "beta"],
        );
        await expect(provider.countTenantClients("acme")).resolves.toBe(2);

        await expect(provider.removeTenantClients("acme")).resolves.toBe(1);

        expect([...clients.keys()]).toEqual(["own", "beta"]);
        await expect(provider.countTenantClients("acme")).resolves.toBe(1);
    });

    it.each(["removeTenantClients", "countTenantClients"] as const)(
        "%s fails with 502 when Keycloak cannot be reached",
        async (method) => {
            const { kc, provider } = clientsProvider([]);
            kc.clients.find.mockRejectedValue(new TypeError("fetch failed"));

            await expect(provider[method]("acme")).rejects.toBeInstanceOf(
                BadGatewayException,
            );
        },
    );
});

describe("removeAllListed", () => {
    it("removes an account created during the run", async () => {
        const pages = [["a"], ["late"], []];
        const remove = vi.fn(async (_id: string) => undefined);

        await expect(
            removeAllListed(async () => pages.shift() ?? [], remove),
        ).resolves.toBe(2);
        expect(remove.mock.calls.flat()).toEqual(["a", "late"]);
    });

    it("reports progress after each batch, and stops when that throws", async () => {
        const items = Array.from({ length: 30 }, (_, item) => item);
        const removed: number[] = [];
        const lost = new ConflictError("lost");
        const onProgress = vi
            .fn(async () => undefined)
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(lost);

        const removal = removeAllListed(
            async () => items,
            async (item) => removed.push(item),
            onProgress,
        );

        // Not Keycloak's failure, so not a 502.
        await expect(
            orBadGateway(new Logger(), "Keycloak failed", () => removal),
        ).rejects.toBe(lost);
        expect(removed).toHaveLength(20);
    });

    it("fails only once the other removals of the batch have ended", async () => {
        let ended = false;

        await expect(
            removeAllListed(
                async () => ["fails", "slow"],
                async (id) => {
                    if (id === "fails") throw new Error("down");
                    await new Promise((resolve) => setTimeout(resolve, 20));
                    ended = true;
                },
            ),
        ).rejects.toThrow("down");
        expect(ended).toBe(true);
    });

    it("fails instead of trying forever when an account stays", async () => {
        await expect(
            removeAllListed(
                async () => ["stays"],
                async () => undefined,
            ),
        ).rejects.toThrow("still lists accounts");
    });
});
