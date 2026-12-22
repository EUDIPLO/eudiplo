import { describe, expect, it, vi } from "vitest";
import type { NewSession } from "../../../../../session/domain/session-data.js";
import { SessionStatus } from "../../../../../session/domain/session-state.js";
import { assertOfferRedeemable } from "../domain/offer-redemption.js";
import {
    assertWalletInitiatedAllowed,
    keepWalletInitiatedIssuanceForCode,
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
            900,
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
            expiresAt: expect.any(Date),
            credentialConfigurationIds: [],
            requestedConfigurationIds: ["pid"],
            credentialPayload: {
                response_type: "uri",
                flow: "authorization_code",
                credentialConfigurationIds: ["pid"],
            },
        });
    });

    it("expires when the wallet does not redeem its code in time", async () => {
        vi.useFakeTimers({ now: new Date("2026-12-22T10:00:00Z") });
        try {
            const { created } = await start();
            expect(created.expiresAt).toEqual(new Date("2026-12-22T10:15:00Z"));
        } finally {
            vi.useRealTimers();
        }
    });

    it("names no configuration for a request without authorization_details", async () => {
        const { created } = await start();
        expect(created.credentialPayload?.credentialConfigurationIds).toEqual(
            [],
        );
    });
});

describe("keepWalletInitiatedIssuanceForCode", () => {
    const codeExpiresAt = new Date("2026-12-22T10:20:00Z");
    const keep = async (session: object) => {
        const sessions = {
            getForTenant: vi.fn().mockResolvedValue(session),
            updateForTenant: vi.fn().mockResolvedValue(true),
        };
        await keepWalletInitiatedIssuanceForCode(
            sessions as any,
            "tenant-1",
            "session-1",
            codeExpiresAt,
        );
        return sessions.updateForTenant;
    };

    it("extends a session that ends before the code", async () => {
        expect(
            await keep({
                credentialConfigurationIds: [],
                expiresAt: new Date("2026-12-22T10:15:00Z"),
            }),
        ).toHaveBeenCalledWith("tenant-1", "session-1", {
            expiresAt: codeExpiresAt,
        });
    });

    it.each([
        [
            "a session that outlives the code",
            {
                credentialConfigurationIds: [],
                expiresAt: new Date("2026-12-22T10:30:00Z"),
            },
        ],
        [
            "the session of an offer",
            {
                credentialConfigurationIds: ["pid"],
                expiresAt: new Date("2026-12-22T10:15:00Z"),
            },
        ],
    ])("leaves %s as it is", async (_name, session) => {
        expect(await keep(session)).not.toHaveBeenCalled();
    });
});

describe("the refusal of a session that is over", () => {
    const now = new Date("2026-12-22T10:00:00Z");
    const refusal = (
        requestedConfigurationIds: string[] | undefined,
        over: { status: SessionStatus; expiresAt?: Date },
    ) => {
        try {
            assertOfferRedeemable(
                { requestedConfigurationIds, ...over },
                now,
                "invalid_grant",
            );
        } catch (error) {
            return (error as { description?: string }).description;
        }
        return undefined;
    };
    const expired = {
        status: SessionStatus.Active,
        expiresAt: new Date("2026-12-22T09:00:00Z"),
    };
    const cancelled = { status: SessionStatus.Cancelled };

    it("does not name an offer when the wallet started without one", () => {
        expect(refusal(["pid"], expired)).toBe(
            "The authorization request has expired",
        );
        expect(refusal(["pid"], cancelled)).toBe(
            "The authorization request is no longer valid",
        );
    });

    it("names the offer otherwise", () => {
        expect(refusal(undefined, expired)).toBe(
            "The credential offer has expired",
        );
        expect(refusal(undefined, cancelled)).toBe(
            "The credential offer is no longer valid",
        );
    });
});
