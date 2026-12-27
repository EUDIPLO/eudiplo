import { Logger } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import {
    ConfigurationWalletUnitRevocationSettings,
    WebhookWalletUnitRevocationNotifier,
} from "./wallet-unit-revocation.adapters.js";

const event = {
    tenantId: "tenant-1",
    sessionId: "session-1",
    credentialConfigurationId: "pid",
    statusEntries: [{ uri: "https://issuer.example/status/list-1", idx: 3 }],
};

/** The webhook of a stored endpoint of the event's tenant. */
const stored = (id: string) => ({
    url: `https://hooks.example/${id}`,
    auth: undefined,
    storedAs: { kind: "WebhookEndpoint", tenantId: "tenant-1", id },
});

function setup(options: {
    configurationEndpoint?: string;
    session?: Record<string, unknown> | null;
    deliveryError?: Error;
    missingEndpoints?: string[];
}) {
    const webhooks = {
        sendCredentialsRevokedWebhook: vi.fn(async () => {
            if (options.deliveryError) throw options.deliveryError;
        }),
    };
    const endpoints = {
        findForTenant: vi.fn(async (_tenant: string, id: string) =>
            options.missingEndpoints?.includes(id)
                ? null
                : {
                      id,
                      tenantId: "tenant-1",
                      url: `https://hooks.example/${id}`,
                      auth: undefined,
                  },
        ),
    };
    const configurations = {
        findForTenant: vi.fn(async () => ({
            webhookEndpointId: options.configurationEndpoint,
        })),
    };
    const sessions = {
        getForTenant: vi.fn(async () => {
            if (options.session === null) throw new Error("not found");
            return options.session ?? {};
        }),
    };
    const notifier = new WebhookWalletUnitRevocationNotifier(
        webhooks,
        endpoints as never,
        configurations as never,
        sessions as never,
    );
    return { notifier, webhooks };
}

describe("WebhookWalletUnitRevocationNotifier", () => {
    it("sends to the webhook endpoint of the credential configuration", async () => {
        const { notifier, webhooks } = setup({
            configurationEndpoint: "lifecycle",
            session: { webhookEndpointId: "offer", reference: "order-4711" },
        });

        await notifier.credentialsRevoked(event);

        expect(webhooks.sendCredentialsRevokedWebhook).toHaveBeenCalledWith(
            "tenant-1",
            stored("lifecycle"),
            {
                session: "session-1",
                reference: "order-4711",
                credentialConfigurationId: "pid",
                statusEntries: event.statusEntries,
            },
        );
    });

    it("falls back to the webhook endpoint of the offer", async () => {
        const { notifier, webhooks } = setup({
            session: { webhookEndpointId: "offer" },
        });

        await notifier.credentialsRevoked(event);

        expect(webhooks.sendCredentialsRevokedWebhook).toHaveBeenCalledWith(
            "tenant-1",
            stored("offer"),
            expect.not.objectContaining({ reference: expect.anything() }),
        );
    });

    it("sends nothing once the session is gone and the configuration has no endpoint", async () => {
        const { notifier, webhooks } = setup({ session: null });

        await notifier.credentialsRevoked(event);

        expect(webhooks.sendCredentialsRevokedWebhook).not.toHaveBeenCalled();
    });

    it("does not throw when the delivery fails", async () => {
        const { notifier } = setup({
            configurationEndpoint: "lifecycle",
            deliveryError: new Error("HTTP 500"),
        });
        const logged = vi.spyOn(Logger.prototype, "warn").mockReturnValue();

        await expect(
            notifier.credentialsRevoked(event),
        ).resolves.toBeUndefined();
        expect(logged).toHaveBeenCalledExactlyOnceWith(
            { sessionId: "session-1" },
            expect.stringContaining("HTTP 500"),
        );
        logged.mockRestore();
    });

    it("falls back to the offer's endpoint when the configuration's no longer exists", async () => {
        const { notifier, webhooks } = setup({
            configurationEndpoint: "deleted",
            missingEndpoints: ["deleted"],
            session: { webhookEndpointId: "offer" },
        });

        await notifier.credentialsRevoked(event);

        expect(webhooks.sendCredentialsRevokedWebhook).toHaveBeenCalledWith(
            "tenant-1",
            stored("offer"),
            expect.anything(),
        );
    });
});

describe("ConfigurationWalletUnitRevocationSettings.walletProviderTrustLists", () => {
    const issuanceLists = [{ trustListId: "issuance", url: "" }];
    const serverLists = [{ trustListId: "built-in", url: "" }];
    const read = (
        kind: "key" | "wallet",
        authorizationServers: Record<string, unknown>[],
    ) =>
        new ConfigurationWalletUnitRevocationSettings(
            {
                getIssuanceConfiguration: async () => ({
                    walletProviderTrustLists: issuanceLists,
                    authorizationServers,
                }),
            } as never,
            {} as never,
        ).walletProviderTrustLists("tenant-1", kind);

    it("gives the lists each attestation was accepted against", async () => {
        const servers = [
            { type: "chained", walletProviderTrustLists: [] },
            { type: "built-in", walletProviderTrustLists: serverLists },
        ];
        expect(await read("key", servers)).toEqual(issuanceLists);
        expect(await read("wallet", servers)).toEqual(serverLists);
        // Credentials issued before the server was disabled stay followed.
        expect(
            await read("wallet", [
                {
                    type: "built-in",
                    enabled: false,
                    walletProviderTrustLists: serverLists,
                },
            ]),
        ).toEqual(serverLists);
    });

    it("gives the issuance lists a built-in server without own lists inherits", async () => {
        expect(await read("wallet", [{ type: "built-in" }])).toEqual(
            issuanceLists,
        );
    });
});
