import { describe, expect, it, vi } from "vitest";
import { SessionNotFound } from "../../../../session/application/session-errors.js";
import {
    CorrelateCredentialTokenSession,
    CredentialSessionAuthorizationDenied,
} from "./correlate-credential-token-session.js";

function fixture(boundSession: Record<string, unknown> = {}) {
    const sources = {
        tokenIssuers: vi.fn().mockResolvedValue({
            localIssuer: "local",
            chainedIssuer: "chained",
            hasChainedAuthorizationServer: true,
            managedAuthorizationServerIssuers: new Set(["managed"]),
        }),
        externalServer: vi.fn().mockResolvedValue({
            advertised: true,
            configuration: { id: "external-as", bindingClaim: "binding" },
        }),
    };
    const session = {
        id: "session",
        tenantId: "tenant",
        walletNonce: "wallet-ref",
        authorizationServerId: "external-as",
        externalIssuer: "external",
        externalSubject: "user",
        ...boundSession,
    };
    const sessions = {
        getForTenant: vi.fn().mockResolvedValue(session),
        getIssuanceForWalletReference: vi.fn().mockResolvedValue(session),
    };
    return {
        sources,
        sessions,
        useCase: new CorrelateCredentialTokenSession(sources, sessions),
    };
}

/** External tokens carry the offer's wallet reference, not the session ID. */
const external = { iss: "external", sub: "user", binding: "wallet-ref" };

describe("CorrelateCredentialTokenSession.execute", () => {
    it("uses the local token subject as session id", async () => {
        const f = fixture();
        expect(
            await f.useCase.execute("tenant", { iss: "local", sub: "session" }),
        ).toEqual({ kind: "local", sessionId: "session" });
        expect(f.sources.tokenIssuers).toHaveBeenCalledWith("tenant");
    });

    it("uses issuer_state for chained and managed tokens", async () => {
        const f = fixture();
        expect(
            await f.useCase.execute("tenant", {
                iss: "chained",
                sub: "x",
                issuer_state: "session",
            }),
        ).toEqual({
            kind: "chained",
            sessionId: "session",
            viaChainedIssuer: true,
        });
        expect(
            await f.useCase.execute("tenant", {
                iss: "managed",
                sub: "x",
                issuer_state: "session",
            }),
        ).toEqual({
            kind: "chained",
            sessionId: "session",
            viaChainedIssuer: false,
        });
        await expect(
            f.useCase.execute("tenant", { iss: "chained", sub: "x" }),
        ).rejects.toThrow("missing issuer_state");
    });

    it("uses the configured binding claim for external tokens without binding", async () => {
        const f = fixture();
        expect(await f.useCase.execute("tenant", external)).toEqual({
            kind: "external",
            walletReference: "wallet-ref",
            authorizationServerId: "external-as",
        });
        expect(f.sources.externalServer).toHaveBeenCalledWith(
            "tenant",
            "external",
        );
        expect(f.sessions.getForTenant).not.toHaveBeenCalled();
        expect(f.sessions.getIssuanceForWalletReference).not.toHaveBeenCalled();
    });

    it("refuses every token of an external server without a binding claim", async () => {
        const f = fixture();
        f.sources.externalServer.mockResolvedValue({
            advertised: true,
            configuration: { id: "external-as" },
        });
        await expect(f.useCase.execute("tenant", external)).rejects.toThrow(
            CredentialSessionAuthorizationDenied,
        );
    });
});

describe("CorrelateCredentialTokenSession.resolveSession", () => {
    it.each([
        [{ iss: "local", sub: "session" }],
        [{ iss: "chained", sub: "x", issuer_state: "session" }],
        [{ iss: "managed", sub: "x", issuer_state: "session" }],
    ])("loads the session of the token %j", async (token) => {
        const f = fixture();
        await expect(
            f.useCase.resolveSession("tenant", token),
        ).resolves.toMatchObject({ id: "session" });
        expect(f.sessions.getForTenant).toHaveBeenCalledExactlyOnceWith(
            "tenant",
            "session",
        );
    });

    it("loads the session of an external token by its wallet reference", async () => {
        const f = fixture();
        await expect(
            f.useCase.resolveSession("tenant", external),
        ).resolves.toMatchObject({ id: "session" });
        expect(
            f.sessions.getIssuanceForWalletReference,
        ).toHaveBeenCalledExactlyOnceWith("tenant", "wallet-ref");
        expect(f.sessions.getForTenant).not.toHaveBeenCalled();
    });

    it("never finds the session of an external token by its ID", async () => {
        const f = fixture();
        f.sessions.getIssuanceForWalletReference.mockRejectedValue(
            new SessionNotFound(),
        );
        await expect(
            f.useCase.resolveSession("tenant", {
                ...external,
                binding: "session",
            }),
        ).rejects.toBeInstanceOf(SessionNotFound);
        expect(f.sessions.getForTenant).not.toHaveBeenCalled();
    });

    it.each([
        [{ iss: "chained", sub: "session" }],
        [{ iss: "external", sub: "user" }],
    ])("denies a token naming no session %j", async (token) => {
        const f = fixture();
        await expect(f.useCase.resolveSession("tenant", token)).rejects.toThrow(
            CredentialSessionAuthorizationDenied,
        );
        expect(f.sessions.getForTenant).not.toHaveBeenCalled();
    });

    it.each([
        { externalSubject: "someone-else" },
        { externalIssuer: "other-issuer" },
        { authorizationServerId: "other-as" },
        { externalIssuer: undefined, externalSubject: undefined },
    ])(
        "denies an external token not bound to the session %j",
        async (bound) => {
            const f = fixture(bound);
            await expect(
                f.useCase.resolveSession("tenant", external),
            ).rejects.toThrow(CredentialSessionAuthorizationDenied);
        },
    );

    it("denies a session that does not match the token", async () => {
        const f = fixture({ id: "other" });
        await expect(
            f.useCase.resolveSession("tenant", {
                iss: "local",
                sub: "session",
            }),
        ).rejects.toThrow(CredentialSessionAuthorizationDenied);
    });

    it("propagates a missing session", async () => {
        const f = fixture();
        const notFound = new SessionNotFound();
        f.sessions.getForTenant.mockRejectedValue(notFound);
        await expect(
            f.useCase.resolveSession("tenant", {
                iss: "chained",
                sub: "x",
                issuer_state: "session",
            }),
        ).rejects.toBe(notFound);
    });
});

describe("CorrelateCredentialTokenSession.belongsToSession", () => {
    it.each([
        [{ iss: "local", sub: "session" }],
        [{ iss: "chained", sub: "x", issuer_state: "session" }],
        [external],
    ])("accepts a token of the session %j", async (token) => {
        const f = fixture();
        expect(
            await f.useCase.belongsToSession("tenant", token, "session"),
        ).toBe(true);
    });

    it.each([
        [{ iss: "local", sub: "other" }],
        [{ iss: "chained", sub: "session", issuer_state: "other" }],
        [{ iss: "chained", sub: "session" }],
        [{ ...external, binding: "other" }],
        [{ ...external, binding: "session" }],
        [{ iss: "external", sub: "user" }],
    ])("rejects a token of another session %j", async (token) => {
        const f = fixture();
        expect(
            await f.useCase.belongsToSession("tenant", token, "session"),
        ).toBe(false);
    });

    it("loads external sessions within the tenant", async () => {
        const f = fixture();
        await f.useCase.belongsToSession("tenant", external, "session");
        expect(f.sessions.getForTenant).toHaveBeenCalledWith(
            "tenant",
            "session",
        );
    });

    it.each([
        { externalSubject: "someone-else" },
        { externalIssuer: "other-issuer" },
        { authorizationServerId: "other-as" },
        { externalIssuer: undefined, externalSubject: undefined },
    ])(
        "rejects an external token not bound to the session %j",
        async (bound) => {
            const f = fixture(bound);
            expect(
                await f.useCase.belongsToSession("tenant", external, "session"),
            ).toBe(false);
        },
    );

    it("rejects an external token whose session no longer exists", async () => {
        const f = fixture();
        f.sessions.getForTenant.mockRejectedValue(new SessionNotFound());
        expect(
            await f.useCase.belongsToSession("tenant", external, "session"),
        ).toBe(false);
    });
});
