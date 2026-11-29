import { describe, expect, it, vi } from "vitest";
import type { ClientData } from "../domain/client-data.js";
import type { UpdateClient } from "../schemas/client.schema.js";
import { KeycloakClientsProvider } from "./keycloak-clients.service.js";

const stored: ClientData = {
    clientId: "app",
    tenantId: "tenant-1",
    roles: ["issuance:offer"] as never,
    allowedIssuanceConfigs: ["pid"],
    allowedPresentationConfigs: ["age"],
};

/** A provider whose Keycloak has `kcClient` (none: the mirror row is all that is left). */
function provider(kcClient?: { id: string }) {
    const kc = {
        clients: {
            find: vi.fn().mockResolvedValue(
                kcClient
                    ? [
                          {
                              ...kcClient,
                              attributes: { tenant_id: "tenant-1" },
                          },
                      ]
                    : [],
            ),
            update: vi.fn().mockResolvedValue(undefined),
        },
    };
    const clientRepo = {
        delete: vi.fn(),
        update: vi.fn(),
    };
    const clients = Object.assign(
        Object.create(KeycloakClientsProvider.prototype),
        { kc, clientRepo, logger: { warn: vi.fn() } },
    ) as KeycloakClientsProvider;
    vi.spyOn(clients, "getClient").mockResolvedValue(stored);
    const addClient = vi
        .spyOn(clients, "addClient")
        .mockResolvedValue(stored as never);
    return { clients, clientRepo, addClient };
}

const cases: Array<[string, UpdateClient, string[] | null]> = [
    ["null lifts the limit", { allowedIssuanceConfigs: null }, null],
    ["[] allows none", { allowedIssuanceConfigs: [] }, []],
    ["an absent field keeps the stored list", {}, ["pid"]],
];

describe("KeycloakClientsProvider.updateClient allow-lists", () => {
    it.each(cases)(
        "recreating a client missing in Keycloak: %s",
        async (_, update, expected) => {
            const { clients, addClient } = provider();

            await clients.updateClient("tenant-1", "app", update);

            expect(addClient).toHaveBeenCalledWith(
                "tenant-1",
                expect.objectContaining({
                    allowedIssuanceConfigs: expected,
                    allowedPresentationConfigs: ["age"],
                }),
            );
        },
    );

    it.each(cases)(
        "updating the mirror of a Keycloak client: %s",
        async (_, update, expected) => {
            const { clients, clientRepo } = provider({ id: "kc-app" });

            await clients.updateClient("tenant-1", "app", update);

            const [, changes] = clientRepo.update.mock.calls[0];
            // The mirror keeps what the update leaves out.
            expect(
                "allowedIssuanceConfigs" in changes
                    ? changes.allowedIssuanceConfigs
                    : stored.allowedIssuanceConfigs,
            ).toEqual(expected);
        },
    );
});
