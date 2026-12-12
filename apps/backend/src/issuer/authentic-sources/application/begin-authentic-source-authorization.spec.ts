import { describe, expect, it, vi } from "vitest";
import {
    AuthenticSourceAuthorizationFailed,
    authenticSourceCookieName,
    sha256,
} from "../domain/authentic-source-authorization.js";
import {
    AUTHENTIC_SOURCE_AUTHORIZATION_LIFETIME_SECONDS,
    BeginAuthenticSourceAuthorization,
} from "./begin-authentic-source-authorization.js";

const NOW = new Date("2026-06-01T10:00:00Z");

function setup(
    options: {
        step?: Record<string, unknown> | undefined;
        source?: Record<string, unknown> | undefined;
        authorizationUrl?: () => Promise<string>;
    } = {},
) {
    const step =
        "step" in options
            ? options.step
            : {
                  authSession: "auth-1",
                  tenantId: "t",
                  sessionId: "s",
                  sourceId: "registry",
              };
    const source =
        "source" in options
            ? options.source
            : { id: "registry", issuer: "https://as.example" };
    const steps = { take: vi.fn(async () => step), complete: vi.fn() };
    const authorizations = { createPending: vi.fn(async () => {}) };
    const client = {
        authorizationUrl: vi.fn(
            options.authorizationUrl ??
                (async () => "https://as.example/authorize?x=1"),
        ),
    };
    const begin = new BeginAuthenticSourceAuthorization(
        steps as never,
        { find: async () => source as never },
        authorizations as never,
        client as never,
        () => "https://eudiplo/callback",
        () => NOW,
    );
    return { begin, steps, authorizations, client };
}

describe("BeginAuthenticSourceAuthorization", () => {
    it("stores the request hashed, bound to the browser, and sends the person to the authentic source", async () => {
        const { begin, steps, authorizations, client } = setup();
        const begun = await begin.execute("t", "urn:req:1", "wallet");
        expect(steps.take).toHaveBeenCalledWith(
            "t",
            "urn:req:1",
            "wallet",
            NOW,
        );
        expect(begun?.location).toBe("https://as.example/authorize?x=1");

        const [parameters] = client.authorizationUrl.mock.calls[0].slice(2) as [
            { state: string; codeChallenge: string; nonce: string },
        ];
        const pending = (
            authorizations.createPending.mock.calls[0] as unknown[]
        )[0] as {
            stateHash: string;
            browserHash: string;
            request: { codeVerifier: string; nonce: string };
            expiresAt: Date;
        };
        expect(pending.stateHash).toBe(sha256(parameters.state));
        expect(pending.browserHash).toBe(sha256(begun?.browserSecret ?? ""));
        expect(parameters.codeChallenge).toBe(
            sha256(pending.request.codeVerifier),
        );
        expect(parameters.nonce).toBe(pending.request.nonce);
        expect(pending.expiresAt).toEqual(
            new Date(
                NOW.getTime() +
                    AUTHENTIC_SOURCE_AUTHORIZATION_LIFETIME_SECONDS * 1000,
            ),
        );
        expect(begun?.cookieName).toBe(
            authenticSourceCookieName(parameters.state),
        );
    });

    it("leaves a request_uri that names no authentic source step to the pushed authorization request", async () => {
        const { begin, authorizations } = setup({ step: undefined });
        await expect(begin.execute("t", "urn:req:1")).resolves.toBeUndefined();
        expect(authorizations.createPending).not.toHaveBeenCalled();
    });

    it.each([
        [
            "without an offer of the issuer",
            {
                step: {
                    authSession: "auth-1",
                    tenantId: "t",
                    sourceId: "registry",
                },
            },
        ],
        ["for a source that is not configured", { source: undefined }],
    ])("refuses a step %s", async (_, options) => {
        const { begin, authorizations } = setup(options);
        await expect(begin.execute("t", "urn:req:1")).rejects.toBeInstanceOf(
            AuthenticSourceAuthorizationFailed,
        );
        expect(authorizations.createPending).not.toHaveBeenCalled();
    });

    it("gives the browser a generic reason when the authorization request fails", async () => {
        const { begin } = setup({
            authorizationUrl: async () => {
                throw new Error("key chain k1 not found");
            },
        });
        const error = await begin.execute("t", "urn:req:1").catch((e) => e);
        expect(error).toBeInstanceOf(AuthenticSourceAuthorizationFailed);
        expect(error.message).not.toContain("k1");
        expect(error.cause).toBeInstanceOf(Error);
    });
});
