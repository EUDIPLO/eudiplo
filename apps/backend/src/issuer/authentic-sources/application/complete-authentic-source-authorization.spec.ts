import { describe, expect, it, vi } from "vitest";
import {
    AuthenticSourceAuthorizationFailed,
    sha256,
} from "../domain/authentic-source-authorization.js";
import { CompleteAuthenticSourceAuthorization } from "./complete-authentic-source-authorization.js";

const NOW = new Date("2026-06-01T10:00:00Z");

function setup(overrides: { requireIssParameter?: boolean } = {}) {
    const pending = {
        id: "a-1",
        tenantId: "t",
        sessionId: "s",
        sourceId: "registry",
        authSession: "auth-1",
        request: { codeVerifier: "verifier", nonce: "nonce" },
    };
    const authorizations = {
        consumePending: vi.fn(
            async (_t: string, stateHash: string, browserHash: string) =>
                stateHash === sha256("state") &&
                browserHash === sha256("browser")
                    ? pending
                    : undefined,
        ),
        saveToken: vi.fn(async () => {}),
    };
    const client = {
        exchangeCode: vi.fn(async () => ({
            token: { accessToken: "at", dpopPrivateJwk: {}, dpopPublicJwk: {} },
            expiresInSeconds: 60,
        })),
    };
    const steps = {
        complete: vi.fn(async () => ({ redirectUri: "https://wallet/cb" })),
        walletReturn: vi.fn(async () => ({
            redirectUri: "https://wallet/cb",
            state: "wallet-state",
            authSession: "auth-1",
        })),
    };
    const events = {
        record: vi.fn(async () => {}),
        recordQuietly: vi.fn(async () => {}),
    };
    const complete = new CompleteAuthenticSourceAuthorization(
        {
            find: async () =>
                ({
                    id: "registry",
                    issuer: "https://as.example",
                    ...overrides,
                }) as never,
        },
        authorizations as never,
        client as never,
        steps as never,
        events as never,
        () => "https://eudiplo/callback",
        () => NOW,
    );
    return { complete, authorizations, client, steps, events };
}

describe("CompleteAuthenticSourceAuthorization", () => {
    it("exchanges the code, stores the token until it expires and completes the step", async () => {
        const { complete, authorizations, client, steps, events } = setup();
        await expect(
            complete.execute({
                tenantId: "t",
                state: "state",
                code: "code",
                iss: "https://as.example",
                browserSecret: "browser",
            }),
        ).resolves.toEqual({ redirectUri: "https://wallet/cb" });
        expect(client.exchangeCode).toHaveBeenCalledWith(
            "t",
            expect.anything(),
            {
                code: "code",
                codeVerifier: "verifier",
                redirectUri: "https://eudiplo/callback",
                nonce: "nonce",
            },
        );
        expect(authorizations.saveToken).toHaveBeenCalledWith(
            "a-1",
            expect.objectContaining({ accessToken: "at" }),
            new Date(NOW.getTime() + 60_000),
        );
        expect(steps.complete).toHaveBeenCalledWith("t", "auth-1", NOW);
        expect(events.record).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "authentic_source.authorized",
                outcome: "success",
                sessionId: "s",
            }),
        );
    });

    it.each([
        ["without the browser's cookie", { browserSecret: undefined }],
        ["in another browser", { browserSecret: "other" }],
        ["with an unknown state", { state: "other" }],
    ])("refuses a callback %s", async (_, change) => {
        const { complete, client, steps } = setup();
        const error = await complete
            .execute({
                tenantId: "t",
                state: "state",
                code: "code",
                browserSecret: "browser",
                ...change,
            })
            .catch((e) => e);
        expect(error).toBeInstanceOf(AuthenticSourceAuthorizationFailed);
        // No known wallet: the browser gets the error page, not a redirect.
        expect(error.walletReturn).toBeUndefined();
        expect(steps.walletReturn).not.toHaveBeenCalled();
        expect(client.exchangeCode).not.toHaveBeenCalled();
    });

    it.each([
        [
            "another issuer",
            { iss: "https://attacker.example" },
            {},
            "The callback does not name the issuer of the authentic source",
        ],
        [
            "no iss where it is required",
            {},
            { requireIssParameter: true },
            "The callback does not name the issuer of the authentic source",
        ],
        [
            "an error",
            { error: "access_denied" },
            {},
            "The authentic source refused the authorization: access_denied",
        ],
        [
            "an error that is no OAuth error code",
            { error: 'a"b' },
            {},
            "The authentic source refused the authorization: invalid error code",
        ],
    ])(
        "refuses and records a callback with %s",
        async (_, change, config, diagnosis) => {
            const { complete, client, events } = setup(config);
            await expect(
                complete.execute({
                    tenantId: "t",
                    state: "state",
                    code: "code",
                    browserSecret: "browser",
                    ...change,
                }),
            ).rejects.toBeInstanceOf(AuthenticSourceAuthorizationFailed);
            expect(client.exchangeCode).not.toHaveBeenCalled();
            expect(events.recordQuietly).toHaveBeenCalledWith(
                expect.objectContaining({
                    type: "authentic_source.authorized",
                    outcome: "failure",
                    // The cause can hold what the callback sent.
                    reason: "The sign-in at the authentic source failed",
                    diagnosis,
                }),
            );
        },
    );

    it.each([
        [
            "no code",
            { code: undefined },
            {},
            "access_denied",
            "The callback has no authorization code",
        ],
        [
            "a failed token request",
            {},
            { exchangeFails: true },
            "server_error",
            "The token request to the authentic source failed",
        ],
        [
            "an expired interactive authorization",
            {},
            { stepGone: true },
            "access_denied",
            "The interactive authorization of the wallet expired",
        ],
        [
            "a source that is no longer configured",
            {},
            { sourceGone: true },
            "server_error",
            'Authentic source "registry" is not configured',
        ],
    ])(
        "refuses and records a callback with %s",
        async (_, change, fault, walletError, diagnosis) => {
            const { complete, client, steps, events } = setup();
            if (fault.exchangeFails) {
                client.exchangeCode.mockRejectedValueOnce(new Error("timeout"));
            }
            if (fault.stepGone)
                steps.complete.mockResolvedValueOnce(undefined as never);
            const run = fault.sourceGone
                ? new CompleteAuthenticSourceAuthorization(
                      { find: async () => undefined },
                      setup().authorizations as never,
                      client as never,
                      steps as never,
                      events as never,
                      () => "https://eudiplo/callback",
                      () => NOW,
                  )
                : complete;
            const error = await run
                .execute({
                    tenantId: "t",
                    state: "state",
                    code: "code",
                    browserSecret: "browser",
                    ...change,
                })
                .catch((e) => e);
            expect(error).toBeInstanceOf(AuthenticSourceAuthorizationFailed);
            expect(error.message).toBe(diagnosis);
            // For the server log only.
            expect(error.cause?.message).toBe(
                fault.exchangeFails ? "timeout" : undefined,
            );
            expect(error.authorization).toEqual({
                sessionId: "s",
                sourceId: "registry",
            });
            // The wallet is known: its browser goes back with the error.
            expect(error.walletError).toBe(walletError);
            expect(steps.walletReturn).toHaveBeenCalledWith("t", "auth-1");
            expect(error.walletReturn).toEqual({
                redirectUri: "https://wallet/cb",
                state: "wallet-state",
                authSession: "auth-1",
            });
            expect(events.recordQuietly).toHaveBeenCalledWith(
                expect.objectContaining({
                    type: "authentic_source.authorized",
                    outcome: "failure",
                    reason: "The sign-in at the authentic source failed",
                    diagnosis,
                }),
            );
            expect(events.record).not.toHaveBeenCalled();
        },
    );

    it("keeps the reason when the wallet cannot be looked up", async () => {
        const { complete, steps } = setup();
        steps.walletReturn.mockRejectedValueOnce(new Error("db down"));
        const error = await complete
            .execute({
                tenantId: "t",
                state: "state",
                browserSecret: "browser",
            })
            .catch((e) => e);
        expect(error).toBeInstanceOf(AuthenticSourceAuthorizationFailed);
        expect(error.message).not.toContain("db down");
        expect(error.walletReturn).toBeUndefined();
    });
});
