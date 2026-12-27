import { ConflictException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { KeycloakClientsProvider } from "./keycloak-clients.service.js";

/** A client the tenant has a record of, with these attributes in Keycloak. */
function provider(attributes: Record<string, unknown> | undefined) {
    const record = {
        clientId: "shop",
        tenantId: "tenant-1",
        roles: ["issuance:offer"],
    };
    const kc = {
        clients: {
            find: vi
                .fn()
                .mockResolvedValue([
                    { id: "kc-shop", clientId: "shop", attributes },
                ]),
            generateNewClientSecret: vi
                .fn()
                .mockResolvedValue({ value: "new-secret" }),
            getServiceAccountUser: vi.fn().mockResolvedValue({}),
            update: vi.fn(),
            del: vi.fn(),
        },
    };
    const clientRepo = {
        findOneBy: vi.fn().mockResolvedValue(record),
        findOneByOrFail: vi.fn().mockResolvedValue(record),
        update: vi.fn(),
        delete: vi.fn(),
    };
    const logger = { warn: vi.fn() };
    const clients = Object.assign(
        Object.create(KeycloakClientsProvider.prototype),
        { kc, clientRepo, logger, configService: { get: vi.fn() } },
    ) as KeycloakClientsProvider;
    return { kc, clientRepo, logger, clients };
}

type Mocks = ReturnType<typeof provider>;

/** Each operation, and what it does to a client of the tenant. */
const operations: [
    string,
    (clients: KeycloakClientsProvider) => unknown,
    (mocks: Mocks, result: unknown) => void,
][] = [
    [
        "read the roles",
        (c) => c.getClientRoles("tenant-1", "shop"),
        (_, result) => expect(result).toEqual(["issuance:offer"]),
    ],
    [
        "rotate the secret",
        (c) => c.rotateClientSecret("tenant-1", "shop"),
        (_, result) => expect(result).toBe("new-secret"),
    ],
    [
        "rotate it as the operator",
        (c) => c.rotateClientSecret(null, "shop"),
        (_, result) => expect(result).toBe("new-secret"),
    ],
    [
        "set the secret",
        (c) => c.setClientSecret("tenant-1", "shop", "s3cret"),
        ({ kc }) =>
            expect(kc.clients.update).toHaveBeenCalledExactlyOnceWith(
                { id: "kc-shop" },
                { secret: "s3cret" },
            ),
    ],
    [
        "update the client",
        (c) => c.updateClient("tenant-1", "shop", { description: "x" }),
        ({ kc }) =>
            expect(kc.clients.update).toHaveBeenCalledExactlyOnceWith(
                { id: "kc-shop" },
                { description: "x" },
            ),
    ],
    [
        "delete the client",
        (c) => c.removeClient("tenant-1", "shop"),
        ({ kc, clientRepo }) => {
            expect(kc.clients.del).toHaveBeenCalledExactlyOnceWith({
                id: "kc-shop",
            });
            expect(clientRepo.delete).toHaveBeenCalledExactlyOnceWith({
                clientId: "shop",
                tenant: { id: "tenant-1" },
            });
        },
    ],
];

describe("KeycloakClientsProvider with a record of another client", () => {
    // A record left from the built-in server can have the ID of a client of
    // another application in the realm.
    describe.each([
        ["no attributes", undefined, "no tenant_id attribute"],
        ["no tenant_id", { other: "x" }, "no tenant_id attribute"],
        ["another tenant", { tenant_id: "acme-rival" }, "'acme-rival'"],
    ])("in Keycloak with %s", (_name, attributes, logged) => {
        it.each(operations)("does not %s", async (_operation, run) => {
            const { clients, kc, clientRepo, logger } = provider(attributes);

            const error = await Promise.resolve(run(clients)).catch((e) => e);

            expect(error).toBeInstanceOf(ConflictException);
            expect(error.message).toContain("not marked");
            expect(error.message).not.toMatch(/acme-rival|tenant-1/);
            expect(logger.warn).toHaveBeenCalledWith(
                expect.stringContaining(logged),
            );
            expect(kc.clients.getServiceAccountUser).not.toHaveBeenCalled();
            expect(kc.clients.generateNewClientSecret).not.toHaveBeenCalled();
            expect(kc.clients.update).not.toHaveBeenCalled();
            expect(kc.clients.del).not.toHaveBeenCalled();
            expect(clientRepo.update).not.toHaveBeenCalled();
            expect(clientRepo.delete).not.toHaveBeenCalled();
        });
    });

    it.each(operations)(
        "can %s once the attribute names the tenant",
        async (_operation, run, expectEffect) => {
            const mocks = provider({ tenant_id: "tenant-1" });

            const result = await run(mocks.clients);

            expectEffect(mocks, result);
            expect(mocks.logger.warn).not.toHaveBeenCalled();
        },
    );

    it("is not replaced by the client file of a tenant folder", async () => {
        const { clients, kc, clientRepo } = provider(undefined);
        const importConfigsForTenant = vi.fn();
        Object.assign(clients, {
            configImportService: { importConfigsForTenant },
        });
        await clients.importForTenant("tenant-1");
        const { deleteExisting } = importConfigsForTenant.mock.calls[0][1];

        await expect(
            deleteExisting("tenant-1", { clientId: "shop" }),
        ).rejects.toBeInstanceOf(ConflictException);

        expect(kc.clients.del).not.toHaveBeenCalled();
        expect(clientRepo.delete).not.toHaveBeenCalled();
    });
});
