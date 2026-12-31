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
        authorizationServerId: vi.fn(
            async (_tenantId: string, issuer: string) =>
                ({ local: "built-in", managed: "vp" })[issuer],
        ),
        // Only `keycloak` is an enabled chained entry.
        chainedAuthorizationServerId: vi.fn(
            async (
                _tenantId: string,
                entryId: string | undefined,
                _upstream: string | undefined,
                _client: string | undefined,
            ) => (entryId === "keycloak" ? entryId : undefined),
        ),
    };
    const bindings = { boundAmong: vi.fn().mockResolvedValue([]) };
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
        bindings,
        useCase: new CorrelateCredentialTokenSession(
            sources,
            sessions,
            bindings,
        ),
    };
}

/** External tokens carry the offer's wallet reference, not the session ID. */
const external = { iss: "external", sub: "user", binding: "wallet-ref" };

describe("CorrelateCredentialTokenSession.execute", () => {
    it("uses the local token subject as session id", async () => {
        const f = fixture();
        expect(
            await f.useCase.execute("tenant", { iss: "local", sub: "session" }),
        ).toEqual({
            kind: "local",
            sessionId: "session",
            authorizationServerId: "built-in",
        });
        expect(f.sources.authorizationServerId).toHaveBeenCalledWith(
            "tenant",
            "local",
        );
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
            // Chained entries share the issuer; this token names none.
            authorizationServerId: undefined,
        });
        expect(f.sources.authorizationServerId).not.toHaveBeenCalled();
        expect(
            await f.useCase.execute("tenant", {
                iss: "chained",
                sub: "x",
                issuer_state: "session",
                authorization_server_id: "keycloak",
            }),
        ).toMatchObject({ authorizationServerId: "keycloak" });
        // An entry that was removed or disabled since, or a malformed claim.
        for (const authorization_server_id of ["old-login", 7, ["keycloak"]])
            expect(
                await f.useCase.execute("tenant", {
                    iss: "chained",
                    sub: "x",
                    issuer_state: "session",
                    authorization_server_id,
                }),
            ).toMatchObject({ authorizationServerId: undefined });
        // A claim that is no string is not passed on as an entry ID.
        expect(
            f.sources.chainedAuthorizationServerId.mock.calls.map(
                ([, entryId]) => entryId,
            ),
        ).toEqual([undefined, "keycloak", "old-login", undefined, undefined]);
        await f.useCase.execute("tenant", {
            iss: "chained",
            sub: "x",
            issuer_state: "session",
            authorization_server_id: "keycloak",
            authorization_server_upstream: "https://kc.example",
            authorization_server_upstream_client: "eudiplo",
        });
        expect(f.sources.chainedAuthorizationServerId).toHaveBeenLastCalledWith(
            "tenant",
            "keycloak",
            "https://kc.example",
            "eudiplo",
        );
        await f.useCase.execute("tenant", {
            iss: "chained",
            sub: "x",
            issuer_state: "session",
            authorization_server_id: "keycloak",
            // Not the login's `upstream_iss`, which a refresh may lose.
            upstream_iss: "https://kc.example",
            authorization_server_upstream: 7,
            authorization_server_upstream_client: ["eudiplo"],
        });
        expect(f.sources.chainedAuthorizationServerId).toHaveBeenLastCalledWith(
            "tenant",
            "keycloak",
            undefined,
            undefined,
        );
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
            authorizationServerId: "vp",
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

describe("CorrelateCredentialTokenSession.assertServerAuthorizes", () => {
    const local = {
        kind: "local",
        sessionId: "session",
        authorizationServerId: "built-in",
    } as const;

    it("accepts a configuration that names no authorization server", async () => {
        const f = fixture();
        await expect(
            f.useCase.assertServerAuthorizes("tenant", local, "pid"),
        ).resolves.toBeUndefined();
        expect(f.bindings.boundAmong).toHaveBeenCalledWith("tenant", ["pid"]);
    });

    it("accepts a token of a server the configuration names", async () => {
        const f = fixture();
        f.bindings.boundAmong.mockResolvedValue([
            { id: "pid", authorizationServers: ["keycloak", "built-in"] },
        ]);
        await expect(
            f.useCase.assertServerAuthorizes("tenant", local, "pid"),
        ).resolves.toBeUndefined();
    });

    it.each([
        ["another server", local],
        [
            "a server without an enabled entry",
            { ...local, authorizationServerId: undefined },
        ],
        [
            "another external server",
            {
                kind: "external",
                walletReference: "wallet-ref",
                authorizationServerId: "other-idp",
            } as const,
        ],
    ])("refuses a token of %s", async (_name, reference) => {
        const f = fixture();
        f.bindings.boundAmong.mockResolvedValue([
            { id: "pid", authorizationServers: ["keycloak"] },
        ]);
        const refused = f.useCase.assertServerAuthorizes(
            "tenant",
            reference,
            "pid",
        );
        await expect(refused).rejects.toBeInstanceOf(
            CredentialSessionAuthorizationDenied,
        );
        await expect(refused).rejects.toThrow(
            "This authorization server does not authorize: pid",
        );
    });
});
