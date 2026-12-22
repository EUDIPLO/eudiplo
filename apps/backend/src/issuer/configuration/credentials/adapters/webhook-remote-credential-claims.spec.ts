import { describe, expect, it, vi } from "vitest";
import { CredentialClaimsSourceFailed } from "../domain/credential-claims.js";
import type { RemoteCredentialClaimsRequest } from "../ports/remote-credential-claims.js";
import { WebhookRemoteCredentialClaims } from "./webhook-remote-credential-claims.js";

describe("WebhookRemoteCredentialClaims", () => {
    const request: RemoteCredentialClaimsRequest = {
        webhook: { url: "https://claims.example", auth: { type: "none" } },
        session: "session-1",
        credentialConfigurationId: "pid",
        identity: {
            iss: "https://as.example",
            sub: "wallet",
            token_claims: {},
        },
        credentials: [{ id: "presented" }],
    };

    it("forwards delivery context and selects only the requested credential", async () => {
        const sendClaimsWebhook = vi.fn().mockResolvedValue({
            pid: { name: "Alice" },
            other: { name: "Bob" },
        });
        const adapter = new WebhookRemoteCredentialClaims({
            sendClaimsWebhook,
        });
        await expect(adapter.fetchClaims(request)).resolves.toEqual({
            deferred: false,
            remote: true,
            raw: expect.anything(),
            claims: { name: "Alice" },
        });
        expect(sendClaimsWebhook).toHaveBeenCalledWith(request);
    });

    it.each([undefined, 0, 12])(
        "preserves deferred interval %s with a default of five",
        async (interval) => {
            const adapter = new WebhookRemoteCredentialClaims({
                sendClaimsWebhook: vi
                    .fn()
                    .mockResolvedValue({ deferred: true, interval }),
            });
            await expect(adapter.fetchClaims(request)).resolves.toEqual({
                deferred: true,
                interval: interval ?? 5,
                remote: true,
                raw: expect.anything(),
            });
        },
    );

    it("passes on when the data stops being valid", async () => {
        const answer = (
            valid_until: unknown,
            credentialConfigurationId = request.credentialConfigurationId,
        ) =>
            new WebhookRemoteCredentialClaims({
                sendClaimsWebhook: vi
                    .fn()
                    .mockResolvedValue({ valid_until, pid: { name: "Alice" } }),
            }).fetchClaims({ ...request, credentialConfigurationId });
        await expect(
            answer("2027-01-01T01:00:00+01:00"),
        ).resolves.toMatchObject({
            validUntil: new Date("2027-01-01T00:00:00Z"),
        });
        for (const invalid of ["2027-01-01", "tomorrow", 1798761600, ["x"], {}])
            await expect(answer(invalid)).rejects.toMatchObject({
                code: "valid_until_invalid",
            });
        await expect(answer(null)).resolves.not.toHaveProperty("validUntil");
        // The claims of a configuration of that name.
        const named = await answer({ name: "Alice" }, "valid_until");
        expect(named).not.toHaveProperty("validUntil");
        expect(named).toMatchObject({ claims: { name: "Alice" } });
    });

    it("preserves missing claims and delivery failures", async () => {
        const sendClaimsWebhook = vi.fn().mockResolvedValue({ other: {} });
        const adapter = new WebhookRemoteCredentialClaims({
            sendClaimsWebhook,
        });
        await expect(adapter.fetchClaims(request)).resolves.toEqual({
            deferred: false,
            remote: true,
            raw: expect.anything(),
            claims: undefined,
        });
        const error = new Error("delivery failed");
        sendClaimsWebhook.mockRejectedValue(error);
        const failure = await adapter.fetchClaims(request).catch((e) => e);
        expect(failure).toBeInstanceOf(CredentialClaimsSourceFailed);
        expect(failure).toMatchObject({
            message: "delivery failed",
            cause: error,
        });
    });

    it("passes on the session ID the answer names", async () => {
        const adapter = new WebhookRemoteCredentialClaims({
            sendClaimsWebhook: vi.fn().mockResolvedValue({
                session: "session-1",
                pid: { name: "Alice" },
            }),
        });
        await expect(adapter.fetchClaims(request)).resolves.toEqual({
            deferred: false,
            remote: true,
            raw: expect.anything(),
            session: "session-1",
            claims: { name: "Alice" },
        });
    });

    it("reads a configuration named session as claims, not as the session ID", async () => {
        const adapter = new WebhookRemoteCredentialClaims({
            sendClaimsWebhook: vi
                .fn()
                .mockResolvedValue({ session: { name: "Alice" } }),
        });
        await expect(
            adapter.fetchClaims({
                ...request,
                credentialConfigurationId: "session",
            }),
        ).resolves.toEqual({
            deferred: false,
            remote: true,
            raw: expect.anything(),
            claims: { name: "Alice" },
        });
    });

    it("reads retrieved_at as the retrieval time", async () => {
        const adapter = new WebhookRemoteCredentialClaims({
            sendClaimsWebhook: vi.fn().mockResolvedValue({
                retrieved_at: "2026-12-01T10:00:00Z",
                pid: { name: "Alice" },
            }),
        });
        const result = await adapter.fetchClaims(request);
        expect(result.retrievedAt?.toISOString()).toBe(
            "2026-12-01T10:00:00.000Z",
        );
        expect(result.invalidRetrievedAt).toBeUndefined();
    });

    it.each(["yesterday", "2026-12-01", 1733040000, "2026-02-30T10:00:00Z"])(
        "reports retrieved_at %s as invalid",
        async (retrieved_at) => {
            const adapter = new WebhookRemoteCredentialClaims({
                sendClaimsWebhook: vi
                    .fn()
                    .mockResolvedValue({ retrieved_at, pid: {} }),
            });
            const result = await adapter.fetchClaims(request);
            expect(result.retrievedAt).toBeUndefined();
            expect(result.invalidRetrievedAt).toBe(true);
        },
    );
});
