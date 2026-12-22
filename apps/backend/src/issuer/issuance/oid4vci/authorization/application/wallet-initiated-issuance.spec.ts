import { describe, expect, it, vi } from "vitest";
import type { NewSession } from "../../../../../session/domain/session-data.js";
import {
    assertWalletInitiatedAllowed,
    startWalletInitiatedIssuance,
} from "./wallet-initiated-issuance.js";

describe("assertWalletInitiatedAllowed", () => {
    const wallet = "https://wallet.example/cb";
    const server = { walletInitiatedRedirectUris: [wallet] };

    it.each([undefined, []])(
        "refuses a request without issuer_state when the list is %s",
        (walletInitiatedRedirectUris) => {
            expect(() =>
                assertWalletInitiatedAllowed(
                    { walletInitiatedRedirectUris },
                    { redirect_uri: wallet },
                ),
            ).toThrow(expect.objectContaining({ code: "invalid_request" }));
        },
    );

    it.each([
        undefined,
        "https://attacker.example/cb",
        `${wallet}/`,
        `${wallet}?next=https://attacker.example`,
        "https://WALLET.example/cb",
    ])("refuses redirect_uri %s, which is not listed exactly", (uri) => {
        expect(() =>
            assertWalletInitiatedAllowed(server, { redirect_uri: uri }),
        ).toThrow(expect.objectContaining({ code: "invalid_request" }));
    });

    it("accepts a listed redirect_uri, and any for an offer's request", () => {
        expect(() =>
            assertWalletInitiatedAllowed(server, { redirect_uri: wallet }),
        ).not.toThrow();
        expect(() =>
            assertWalletInitiatedAllowed(
                {},
                {
                    issuer_state: "nonce",
                    redirect_uri: "https://other.example",
                },
            ),
        ).not.toThrow();
    });
});

describe("startWalletInitiatedIssuance", () => {
    const start = async (details?: Record<string, unknown>[]) => {
        const execute = vi.fn(async (session: NewSession) => session as any);
        const id = await startWalletInitiatedIssuance(
            { execute },
            "tenant-1",
            details,
        );
        return { id, created: execute.mock.calls[0][0] };
    };

    it("creates a session that keeps what the wallet requested, not as offered", async () => {
        const { id, created } = await start([
            { type: "openid_credential", credential_configuration_id: "pid" },
        ]);
        expect(created).toEqual({
            id,
            tenantId: "tenant-1",
            credentialConfigurationIds: [],
            credentialPayload: {
                response_type: "uri",
                flow: "authorization_code",
                credentialConfigurationIds: ["pid"],
            },
        });
    });

    it("names no configuration for a request without authorization_details", async () => {
        const { created } = await start();
        expect(created.credentialPayload?.credentialConfigurationIds).toEqual(
            [],
        );
    });
});
