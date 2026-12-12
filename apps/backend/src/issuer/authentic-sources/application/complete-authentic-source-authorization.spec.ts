import { describe, expect, it, vi } from "vitest";
import { AuthenticSourceAuthorizationFailed } from "../domain/authentic-source-authorization.js";
import { sha256 } from "./begin-authentic-source-authorization.js";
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
        const { complete, client } = setup();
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
    });

    it.each([
        ["another issuer", { iss: "https://attacker.example" }, {}],
        ["no iss where it is required", {}, { requireIssParameter: true }],
        ["an error", { error: "access_denied" }, {}],
    ])("refuses and records a callback with %s", async (_, change, config) => {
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
            }),
        );
    });
});
