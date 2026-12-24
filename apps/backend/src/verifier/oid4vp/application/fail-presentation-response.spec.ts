import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../session/domain/session-data.js";
import { FailPresentationResponse } from "./fail-presentation-response.js";

describe("FailPresentationResponse", () => {
    const session = {
        id: "session",
        tenantId: "tenant",
        transaction_data: [{ type: "payment" }],
    } as unknown as SessionData;
    const webhook = {
        url: "https://webhook.example",
        auth: { type: "none" as const },
    };

    function fixture(options: { updated?: boolean } = {}) {
        const writes: string[] = [];
        const updateIfUnconsumed = vi.fn().mockImplementation(async () => {
            writes.push("update");
            return options.updated ?? true;
        });
        const announce = vi.fn().mockImplementation(() => {
            writes.push("announce");
        });
        const rejected = vi.fn().mockImplementation(async () => {
            writes.push("record");
        });
        const publish = vi.fn().mockImplementation(async () => {
            writes.push("publish");
            return {};
        });
        const useCase = new FailPresentationResponse(
            { updateIfUnconsumed },
            { announce },
            { publish },
            { rejected },
        );
        return {
            useCase,
            updateIfUnconsumed,
            announce,
            rejected,
            publish,
            writes,
        };
    }

    it.each([undefined, "invalid_signature"])(
        "persists failure and clears keys with code %s",
        async (code) => {
            const f = fixture();
            await expect(
                f.useCase.execute({
                    tenantId: "tenant",
                    sessionId: "session",
                    requestId: "presentation",
                    createdAt: new Date("2026-12-01T10:00:00Z"),
                    message: "failed",
                    code,
                    source: "verifier",
                }),
            ).resolves.toEqual({ failed: true, publicationFailed: false });
            expect(f.announce).toHaveBeenCalledExactlyOnceWith(
                {
                    id: "session",
                    tenantId: "tenant",
                    requestId: "presentation",
                    createdAt: new Date("2026-12-01T10:00:00Z"),
                },
                "failed",
                code,
            );
            expect(f.updateIfUnconsumed).toHaveBeenCalledWith(
                "tenant",
                "session",
                {
                    status: "failed",
                    errorReason: "failed",
                    responseEncryptionPrivateJwk: null,
                    ...(code ? { failureCode: code } : {}),
                    outcome: {
                        result: "failed",
                        source: "verifier",
                        message: "failed",
                        ...(code ? { error: code } : {}),
                    },
                },
            );
            expect(f.publish).not.toHaveBeenCalled();
        },
    );

    it("does not announce or publish a failure when no session was updated", async () => {
        const f = fixture({ updated: false });
        await expect(
            f.useCase.execute({
                tenantId: "tenant",
                sessionId: "gone",
                message: "failed",
                source: "verifier",
                publish: { webhook, session },
            }),
        ).resolves.toEqual({ failed: false, publicationFailed: false });
        expect(f.announce).not.toHaveBeenCalled();
        expect(f.publish).not.toHaveBeenCalled();
    });

    it("publishes the persisted outcome without credentials after recording the failure", async () => {
        const f = fixture();
        const credential = {
            id: "mdl",
            format: "mso_mdoc",
            docType: "org.iso.18013.5.1.mDL",
            verified: false,
            error: "trust_chain_not_trusted",
            message: "The credential issuer is not in the trusted list.",
        };

        await f.useCase.execute({
            tenantId: "tenant",
            sessionId: "session",
            message: "The credential issuer is not in the trusted list.",
            code: "trust_chain_not_trusted",
            source: "verifier",
            credentials: [credential],
            publish: { webhook, session },
        });

        const outcome = {
            result: "failed",
            source: "verifier",
            error: "trust_chain_not_trusted",
            message: "The credential issuer is not in the trusted list.",
            credentials: [credential],
        };
        expect(f.updateIfUnconsumed).toHaveBeenCalledWith(
            "tenant",
            "session",
            expect.objectContaining({
                failureCode: "trust_chain_not_trusted",
                outcome,
            }),
        );
        expect(f.publish).toHaveBeenCalledExactlyOnceWith({
            webhook,
            session,
            status: "failed",
            outcome,
        });
        expect(f.writes).toEqual(["update", "announce", "record", "publish"]);
    });

    it("keeps the final state of a finished or expired session", async () => {
        const f = fixture({ updated: false });

        await expect(
            f.useCase.execute({
                tenantId: "tenant",
                sessionId: "session",
                message: "Wallet error: access_denied",
                code: "access_denied",
                source: "wallet",
                publish: { webhook, session },
            }),
        ).resolves.toEqual({ failed: false, publicationFailed: false });
        expect(f.updateIfUnconsumed).toHaveBeenCalledOnce();
        expect(f.announce).not.toHaveBeenCalled();
        expect(f.rejected).not.toHaveBeenCalled();
        expect(f.publish).not.toHaveBeenCalled();
    });

    it("records the failure without the texts of the wallet", async () => {
        const f = fixture();
        await f.useCase.execute({
            tenantId: "tenant",
            sessionId: "session",
            requestId: "presentation",
            createdBy: "client:shop",
            message: "Wallet error: access_denied: Jane declined",
            description: "Jane declined",
            code: "access_denied",
            source: "wallet",
        });
        expect(f.rejected).toHaveBeenCalledExactlyOnceWith({
            tenantId: "tenant",
            sessionId: "session",
            createdBy: "client:shop",
            presentationConfigId: "presentation",
            source: "wallet",
            code: "access_denied",
        });
    });

    it("returns the webhook's redirect override", async () => {
        const f = fixture();
        f.publish.mockResolvedValue({
            redirectUri: "https://override.example/failed",
        });

        await expect(
            f.useCase.execute({
                tenantId: "tenant",
                sessionId: "session",
                message: "failed",
                publish: { webhook, session },
            }),
        ).resolves.toEqual({
            failed: true,
            redirectUri: "https://override.example/failed",
            publicationFailed: false,
        });
    });

    it("keeps the failure when delivery fails and returns its audit context", async () => {
        const f = fixture();
        const error = new Error("delivery");
        f.publish.mockRejectedValue(error);

        await expect(
            f.useCase.execute({
                tenantId: "tenant",
                sessionId: "session",
                message: "failed",
                publish: { webhook, session },
            }),
        ).resolves.toEqual({
            failed: true,
            publicationFailed: true,
            publicationError: error,
        });
        expect(f.updateIfUnconsumed).toHaveBeenCalledOnce();
        expect(f.announce).toHaveBeenCalledOnce();
    });

    it.each([
        ["wallet", "access_denied", "access_denied"],
        ["wallet", "made_up_by_the_wallet", "wallet_other"],
        ["verifier", "trust_chain_not_trusted", "trust_chain_not_trusted"],
        ["wallet", undefined, undefined],
    ] as const)(
        "announces %s code %s as %s",
        async (source, code, expected) => {
            const f = fixture();
            await f.useCase.execute({
                tenantId: "tenant",
                sessionId: "session",
                message: "failed",
                code,
                source,
            });
            expect(f.announce.mock.calls[0][2]).toBe(expected);
            expect(f.updateIfUnconsumed.mock.calls[0][2]).toMatchObject(
                code ? { failureCode: code } : {},
            );
        },
    );
});
