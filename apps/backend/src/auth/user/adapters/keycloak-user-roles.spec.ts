import { ConflictException, NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { KeycloakUsersProvider } from "./keycloak-users.service.js";

function provider(
    user:
        | {
              id: string;
              username: string;
              firstName?: string;
              email?: string;
              enabled?: boolean;
              attributes?: object;
          }
        | undefined,
) {
    const kc = {
        clients: {
            find: vi
                .fn()
                .mockImplementation(async (query?: { first?: number }) =>
                    query?.first ? [] : [{ id: "kc-realm-management" }],
                ),
            listRoles: vi.fn().mockResolvedValue([{ name: "any" }]),
        },
        groups: { findOne: vi.fn() },
        roles: {
            find: vi
                .fn()
                .mockResolvedValue(
                    [
                        "issuance:offer",
                        "clients:manage",
                        "presentation:request",
                        "default-roles-eudiplo",
                    ].map((name) => ({ id: `id-${name}`, name })),
                ),
            create: vi.fn(),
        },
        users: {
            findOne: vi.fn().mockResolvedValue(user),
            find: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({ id: user?.id }),
            update: vi.fn(),
            del: vi.fn(),
            resetPassword: vi.fn(),
            listGroups: vi.fn().mockResolvedValue([]),
            listRealmRoleMappings: vi
                .fn()
                .mockResolvedValue(
                    [
                        "issuance:offer",
                        "clients:manage",
                        "default-roles-eudiplo",
                    ].map((name) => ({ id: `id-${name}`, name })),
                ),
            addRealmRoleMappings: vi.fn(),
            delRealmRoleMappings: vi.fn(),
            listCompositeRealmRoleMappings: vi
                .fn()
                .mockResolvedValue([
                    { name: "issuance:offer" },
                    { name: "tenant:admin" },
                    { name: "offline_access" },
                    {},
                ]),
            // Effective, so also from a group or composite realm role.
            listCompositeClientRoleMappings: vi
                .fn()
                .mockResolvedValue([{ name: "realm-admin" }]),
            listRoleMappings: vi.fn().mockResolvedValue({
                clientMappings: {
                    "realm-management": {
                        client: "realm-management",
                        mappings: [{ name: "manage-users" }],
                    },
                },
            }),
        },
    };
    // Later reads see an update, as in Keycloak.
    kc.users.update.mockImplementation(async (_id: unknown, change: object) => {
        kc.users.findOne.mockResolvedValue({ ...user, ...change });
    });
    return {
        kc,
        users: Object.assign(Object.create(KeycloakUsersProvider.prototype), {
            kc,
            logger: { error: vi.fn(), warn: vi.fn() },
        }) as KeycloakUsersProvider,
    };
}

describe("KeycloakUsersProvider.getUserRoles", () => {
    it("returns the effective EUDIPLO and realm-management roles and the direct client roles", async () => {
        const { users, kc } = provider({
            id: "u1",
            username: "alice",
            attributes: { tenant_id: ["tenant-1"] },
        });

        await expect(users.getUserRoles("tenant-1", "u1")).resolves.toEqual([
            "issuance:offer",
            "tenant:admin",
            "realm-management/realm-admin",
            "realm-management/manage-users",
        ]);
        expect(kc.users.listCompositeRealmRoleMappings).toHaveBeenCalledWith({
            id: "u1",
        });
    });
});

describe("KeycloakUsersProvider and accounts outside the tenant", () => {
    it.each([
        ["an unknown user", undefined],
        [
            "a user of another tenant",
            {
                id: "u1",
                username: "alice",
                attributes: { tenant_id: ["tenant-2"] },
            },
        ],
        ["a user without a tenant", { id: "u1", username: "alice" }],
        ["a service account", { id: "u1", username: "service-account-shop" }],
    ])("treats %s as not found", async (_name, account) => {
        const { users, kc } = provider(account);
        const notFound = new NotFoundException("User not found");

        await expect(users.getUser("tenant-1", "u1")).rejects.toEqual(notFound);
        await expect(
            users.updateUser("tenant-1", "u1", { password: "new-password" }),
        ).rejects.toEqual(notFound);
        await expect(
            users.getUserRoles("tenant-1", "u1"),
        ).resolves.toBeUndefined();
        await expect(
            users.removeUser("tenant-1", "u1"),
        ).resolves.toBeUndefined();
        expect(kc.users.update).not.toHaveBeenCalled();
        expect(kc.users.resetPassword).not.toHaveBeenCalled();
        expect(kc.users.del).not.toHaveBeenCalled();
    });
});

describe("KeycloakUsersProvider.updateUser", () => {
    const alice = {
        id: "u1",
        username: "alice",
        attributes: { tenant_id: ["tenant-1"] },
    };
    const own = {
        ...alice,
        attributes: { tenant_id: ["tenant-1"], eudiplo_created: ["true"] },
    };

    it("keeps the other fields and attributes of the account", async () => {
        const { users, kc } = provider({
            ...alice,
            firstName: "Alice",
            attributes: {
                tenant_id: ["tenant-1"],
                eudiplo_created: ["true"],
                department: ["d"],
            },
        });

        await users.updateUser("tenant-1", "u1", { enabled: false });

        expect(kc.users.update).toHaveBeenCalledWith(
            { id: "u1" },
            expect.objectContaining({
                firstName: "Alice",
                enabled: false,
                attributes: {
                    tenant_id: ["tenant-1"],
                    eudiplo_created: ["true"],
                    department: ["d"],
                },
            }),
        );
    });

    it.each([
        ["keeps the email", "alice@example.com", "alice@example.com"],
        ["derives a missing email", undefined, "alice+tenant-1@eudiplo.local"],
    ])(
        "%s of an account that EUDIPLO created",
        async (_name, email, expected) => {
            const { users, kc } = provider({ ...own, email });

            await users.updateUser("tenant-1", "u1", { enabled: false });

            expect(kc.users.update.mock.calls[0][1].email).toBe(expected);
        },
    );

    it("sets the password of an account that EUDIPLO created", async () => {
        const { users, kc } = provider(own);

        await users.updateUser("tenant-1", "u1", { password: "new-password" });

        expect(kc.users.resetPassword).toHaveBeenCalledWith({
            id: "u1",
            credential: {
                temporary: false,
                type: "password",
                value: "new-password",
            },
        });
    });

    it.each([
        ["a password", alice, { password: "new-password" }],
        ["disabling", alice, { enabled: false }],
        ["enabling", { ...alice, enabled: false }, { enabled: true }],
        [
            "a password with a mark other than true",
            {
                ...alice,
                attributes: {
                    tenant_id: ["tenant-1"],
                    eudiplo_created: ["false"],
                },
            },
            { password: "new-password" },
        ],
    ])(
        "refuses %s for an account that EUDIPLO did not create and changes nothing",
        async (_name, account, change) => {
            const { users, kc } = provider(account);

            const error = await users
                .updateUser("tenant-1", "u1", { ...change, roles: [] })
                .catch((reason: unknown) => reason);

            expect(error).toBeInstanceOf(ConflictException);
            expect((error as Error).message).toContain(
                "user 'alice' is not marked as created by EUDIPLO",
            );
            expect(kc.users.update).not.toHaveBeenCalled();
            expect(kc.users.resetPassword).not.toHaveBeenCalled();
            expect(kc.users.delRealmRoleMappings).not.toHaveBeenCalled();
            expect(kc.users.addRealmRoleMappings).not.toHaveBeenCalled();
        },
    );

    it.each([
        ["enabled", alice, true],
        ["disabled", { ...alice, enabled: false }, false],
    ])(
        "changes only the roles of an account that EUDIPLO did not create and that stays %s",
        async (_name, account, enabled) => {
            const { users, kc } = provider(account);

            await users.updateUser("tenant-1", "u1", { enabled, roles: [] });

            expect(kc.users.delRealmRoleMappings).toHaveBeenCalled();
            expect(kc.users.update).not.toHaveBeenCalled();
        },
    );

    it("keeps the roles in Keycloak when the update has none", async () => {
        const { users, kc } = provider(own);

        await users.updateUser("tenant-1", "u1", { enabled: false });

        expect(kc.users.delRealmRoleMappings).not.toHaveBeenCalled();
        expect(kc.users.addRealmRoleMappings).not.toHaveBeenCalled();
    });

    it("removes every EUDIPLO role but keeps the default roles for no roles", async () => {
        const { users, kc } = provider(alice);

        await users.updateUser("tenant-1", "u1", { roles: [] });

        expect(kc.users.delRealmRoleMappings).toHaveBeenCalledWith({
            id: "u1",
            roles: [
                { id: "id-issuance:offer", name: "issuance:offer" },
                { id: "id-clients:manage", name: "clients:manage" },
            ],
        });
        expect(kc.users.addRealmRoleMappings).not.toHaveBeenCalled();
    });

    it("replaces only the EUDIPLO roles and returns only those", async () => {
        const { users, kc } = provider(alice);
        // Mappings before the sync; the response reads those after it.
        kc.users.listRealmRoleMappings
            .mockResolvedValueOnce(
                [
                    "issuance:offer",
                    "clients:manage",
                    "default-roles-eudiplo",
                ].map((name) => ({ id: `id-${name}`, name })),
            )
            .mockResolvedValueOnce(
                [
                    "issuance:offer",
                    "presentation:request",
                    "default-roles-eudiplo",
                ].map((name) => ({ id: `id-${name}`, name })),
            );

        const updated = await users.updateUser("tenant-1", "u1", {
            roles: ["issuance:offer", "presentation:request"] as never,
        });

        expect(kc.users.delRealmRoleMappings).toHaveBeenCalledWith({
            id: "u1",
            roles: [{ id: "id-clients:manage", name: "clients:manage" }],
        });
        expect(kc.users.addRealmRoleMappings).toHaveBeenCalledWith({
            id: "u1",
            roles: [
                {
                    id: "id-presentation:request",
                    name: "presentation:request",
                },
            ],
        });
        expect(updated.roles).toEqual([
            "issuance:offer",
            "presentation:request",
        ]);
    });
});

describe("KeycloakUsersProvider.removeUser", () => {
    it("deletes an account that EUDIPLO created", async () => {
        const { users, kc } = provider({
            id: "u1",
            username: "alice",
            attributes: {
                tenant_id: ["tenant-1"],
                eudiplo_created: ["true"],
            },
        });

        kc.users.listCompositeClientRoleMappings.mockResolvedValue([]);

        await users.removeUser("tenant-1", "u1");

        expect(kc.users.del).toHaveBeenCalledWith({ id: "u1" });
        expect(kc.users.update).not.toHaveBeenCalled();
    });

    it("only takes the tenant from an account with a role of another client", async () => {
        const { users, kc } = provider({
            id: "u1",
            username: "alice",
            attributes: {
                tenant_id: ["tenant-1"],
                eudiplo_created: ["true"],
            },
        });

        await users.removeUser("tenant-1", "u1");

        expect(kc.users.del).not.toHaveBeenCalled();
        expect(kc.users.update).toHaveBeenCalledWith(
            { id: "u1" },
            expect.objectContaining({ attributes: {} }),
        );
    });

    it("only takes the tenant from another account", async () => {
        const { users, kc } = provider({
            id: "u1",
            username: "alice",
            firstName: "Alice",
            attributes: { tenant_id: ["tenant-1"], department: ["d"] },
        });

        await users.removeUser("tenant-1", "u1");

        expect(kc.users.del).not.toHaveBeenCalled();
        expect(kc.users.update).toHaveBeenCalledWith(
            { id: "u1" },
            {
                id: "u1",
                username: "alice",
                firstName: "Alice",
                attributes: { department: ["d"] },
            },
        );
    });

    it("fails when Keycloak keeps the tenant, as from a read-only LDAP mapper", async () => {
        const { users, kc } = provider({
            id: "u1",
            username: "alice",
            attributes: { tenant_id: ["tenant-1"] },
        });
        kc.users.update.mockResolvedValue(undefined);

        const removal = users.removeUser("tenant-1", "u1");
        await expect(removal).rejects.toBeInstanceOf(ConflictException);
        await expect(removal).rejects.toThrow(
            "LDAP or identity provider mapper",
        );
    });

    it.each([
        ["a group names the tenant", { id: "g1" }, "tenant-1"],
        [
            "a group above it names the tenant",
            { id: "g2", parentId: "g1" },
            "tenant-1",
        ],
        ["a group names another tenant", { id: "g1" }, "tenant-2"],
    ])("changes nothing when %s", async (_name, group, tenant) => {
        const { users, kc } = provider({
            id: "u1",
            username: "alice",
            attributes: { tenant_id: ["tenant-1"] },
        });
        const parent = {
            id: "g1",
            path: "/a",
            attributes: { tenant_id: [tenant] },
        };
        kc.users.listGroups.mockImplementation(
            async ({ first }: { first: number }) =>
                first ? [] : [group.id === "g1" ? parent : group],
        );
        kc.groups.findOne.mockResolvedValue(parent);

        const removal = users.removeUser("tenant-1", "u1");
        await expect(removal).rejects.toBeInstanceOf(ConflictException);
        await expect(removal).rejects.toThrow("the Keycloak group '/a'");
        expect(kc.users.update).not.toHaveBeenCalled();
    });

    it("takes the tenant when no group names one", async () => {
        const { users, kc } = provider({
            id: "u1",
            username: "alice",
            attributes: { tenant_id: ["tenant-1"] },
        });
        kc.users.listGroups.mockImplementation(
            async ({ first }: { first: number }) =>
                first ? [] : [{ id: "g1", attributes: { floor: ["2"] } }],
        );

        await users.removeUser("tenant-1", "u1");

        expect(kc.users.update).toHaveBeenCalledOnce();
    });

    it("accepts that the account is gone meanwhile", async () => {
        const { users, kc } = provider({
            id: "u1",
            username: "alice",
            attributes: { tenant_id: ["tenant-1"] },
        });
        kc.users.update.mockRejectedValue({ response: { status: 404 } });

        await expect(
            users.removeUser("tenant-1", "u1"),
        ).resolves.toBeUndefined();
    });
});

describe("KeycloakUsersProvider.addUser", () => {
    it("deletes the account again when Keycloak does not keep its tenant", async () => {
        const { users, kc } = provider({ id: "u1", username: "alice" });

        await expect(
            users.addUser("tenant-1", {
                username: "alice",
                roles: ["issuance:offer"] as never,
            }),
        ).rejects.toMatchObject({
            status: 502,
            message: expect.stringContaining("'tenant_id'"),
        });

        expect(kc.users.del).toHaveBeenCalledExactlyOnceWith({ id: "u1" });
        expect(kc.users.resetPassword).not.toHaveBeenCalled();
        expect(kc.users.addRealmRoleMappings).not.toHaveBeenCalled();
    });

    it("names the account that it could not delete again", async () => {
        const { users, kc } = provider({ id: "u1", username: "alice" });
        kc.users.del.mockRejectedValue(new Error("HTTP 500"));

        await expect(
            users.addUser("tenant-1", {
                username: "alice",
                roles: ["issuance:offer"] as never,
            }),
        ).rejects.toMatchObject({
            status: 502,
            message: expect.stringMatching(/'tenant_id'.*'u1' could not be/),
        });
        expect(kc.users.resetPassword).not.toHaveBeenCalled();
    });

    it("marks the account as created by EUDIPLO", async () => {
        const { users, kc } = provider({
            id: "u1",
            username: "alice",
            attributes: { tenant_id: ["tenant-1"] },
        });
        const attributes = {
            tenant_id: ["tenant-1"],
            eudiplo_created: ["true"],
        };

        const created = await users.addUser("tenant-1", {
            username: "alice",
            roles: [],
        });

        expect(kc.users.create).toHaveBeenCalledWith(
            expect.objectContaining({ attributes }),
        );
        // Keycloak dropped the mark here: the account is usable, but kept.
        expect(created.createdByEudiplo).toBe(false);
        expect(kc.users.del).not.toHaveBeenCalled();
    });

    it("keeps Keycloak's default roles of the new user", async () => {
        const { users, kc } = provider({
            id: "u1",
            username: "alice",
            attributes: { tenant_id: ["tenant-1"] },
        });
        kc.users.listRealmRoleMappings.mockResolvedValue([
            { id: "id-default-roles-eudiplo", name: "default-roles-eudiplo" },
        ]);

        await users.addUser("tenant-1", {
            username: "alice",
            roles: ["issuance:offer"] as never,
        });

        expect(kc.users.delRealmRoleMappings).not.toHaveBeenCalled();
        expect(kc.users.addRealmRoleMappings).toHaveBeenCalledWith({
            id: "u1",
            roles: [{ id: "id-issuance:offer", name: "issuance:offer" }],
        });
    });
});
