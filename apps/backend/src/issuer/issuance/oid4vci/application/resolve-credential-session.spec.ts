import { describe, expect, it, vi } from "vitest";
import type { ResolveExternalAuthorizationSession } from "../../../../session/application/resolve-external-authorization-session.js";
import type { SessionData } from "../../../../session/domain/session-data.js";
import { CorrelateCredentialTokenSession } from "./correlate-credential-token-session.js";
import { ResolveCredentialSession } from "./resolve-credential-session.js";

function fixture(sessionOverrides: Record<string, unknown> = {}) {
    const session = {
        id: "session",
        tenantId: "tenant",
        credentialConfigurationIds: ["pid"],
        ...sessionOverrides,
    };
    const statuses = {
        sessionStatuses: vi.fn(async (): Promise<number[]> => []),
        statuses: vi.fn(async (): Promise<number[]> => []),
    };
    const sources = {
        tokenIssuers: vi.fn().mockResolvedValue({
            localIssuer: "local",
            chainedIssuer: "chained",
            hasChainedAuthorizationServer: true,
            managedAuthorizationServerIssuers: new Set(["managed"]),
        }),
        externalServer: vi.fn().mockResolvedValue({
            advertised: true,
            configuration: { id: "external", bindingClaim: "binding" },
        }),
        authorizationServerId: vi.fn(
            async (_tenantId: string, issuer: string) =>
                ({ local: "built-in", managed: "vp" })[issuer],
        ),
        chainedAuthorizationServerId: vi.fn(
            async (_tenantId: string, entryId: string | undefined) =>
                entryId === "keycloak" ? entryId : undefined,
        ),
        upstreamIdentity: vi.fn().mockResolvedValue({
            iss: "upstream",
            sub: "user",
            token_claims: {},
        }),
    };
    const sessions = { getForTenant: vi.fn().mockResolvedValue(session) };
    const bindings = {
        boundAmong: vi.fn(
            async (): Promise<
                { id: string; authorizationServers: string[] }[]
            > => [],
        ),
    };
    const external = {
        execute: vi.fn(
            async (
                ...[, authorize]: Parameters<
                    ResolveExternalAuthorizationSession["execute"]
                >
            ) => {
                authorize(session as unknown as SessionData);
                return session as unknown as SessionData;
            },
        ),
    };
    const claims = {
        resolveClaims: vi
            .fn()
            .mockResolvedValue({ deferred: false, claims: {} }),
    };
    const subjectBinding = { execute: vi.fn().mockResolvedValue(undefined) };
    return {
        session,
        sources,
        sessions,
        external,
        claims,
        useCase: new ResolveCredentialSession(
            new CorrelateCredentialTokenSession(sources, sessions, bindings),
            sources,
            sessions,
            external,
            claims,
            subjectBinding,
            statuses,
        ),
        subjectBinding,
        statuses,
        bindings,
    };
}

describe("ResolveCredentialSession", () => {
    it("tells the session before its claims are fetched, not one of another subject", async () => {
        const f = fixture();
        f.claims.resolveClaims.mockRejectedValue(new Error("offline"));
        const onSession = vi.fn();
        const execute = (sub: string) =>
            f.useCase.execute(
                "tenant",
                "pid",
                { iss: "local", sub },
                onSession,
            );

        await expect(execute("other")).rejects.toThrow("valid session");
        expect(onSession).not.toHaveBeenCalled();
        await expect(execute("session")).rejects.toThrow("offline");
        expect(onSession).toHaveBeenCalledWith(f.session);
    });

    const local = { iss: "local", sub: "session" };

    it("refuses a configuration bound to another authorization server before anything else", async () => {
        const f = fixture();
        f.bindings.boundAmong.mockResolvedValue([
            { id: "pid", authorizationServers: ["keycloak"] },
        ]);
        const onSession = vi.fn();

        // The built-in server authenticates nobody.
        await expect(
            f.useCase.execute("tenant", "pid", local, onSession),
        ).rejects.toThrow("This authorization server does not authorize: pid");
        // Nor may an external user be bound to the session by such a token.
        await expect(
            f.useCase.execute(
                "tenant",
                "pid",
                { iss: "idp", sub: "user", binding: "wallet-ref" },
                onSession,
            ),
        ).rejects.toThrow("This authorization server does not authorize: pid");
        expect(f.bindings.boundAmong).toHaveBeenCalledWith("tenant", ["pid"]);
        expect(f.sessions.getForTenant).not.toHaveBeenCalled();
        expect(f.external.execute).not.toHaveBeenCalled();
        expect(f.claims.resolveClaims).not.toHaveBeenCalled();
        expect(onSession).not.toHaveBeenCalled();
    });

    it("issues a bound configuration for a token of its server", async () => {
        const f = fixture();
        f.bindings.boundAmong.mockResolvedValue([
            { id: "pid", authorizationServers: ["built-in"] },
        ]);
        await expect(
            f.useCase.execute("tenant", "pid", local, vi.fn()),
        ).resolves.toMatchObject({ session: f.session });
    });

    it("credits a chained token to the entry it names, not to the shared issuer", async () => {
        const f = fixture();
        f.bindings.boundAmong.mockResolvedValue([
            { id: "pid", authorizationServers: ["keycloak"] },
        ]);
        const chained = { iss: "chained", sub: "wallet", issuer_state: "s" };

        await expect(
            f.useCase.execute(
                "tenant",
                "pid",
                { ...chained, authorization_server_id: "keycloak" },
                vi.fn(),
            ),
        ).resolves.toMatchObject({ session: f.session });
        // Another entry's login, and a token from before entries were named.
        for (const token of [
            { ...chained, authorization_server_id: "other-login" },
            chained,
        ])
            await expect(
                f.useCase.execute("tenant", "pid", token, vi.fn()),
            ).rejects.toThrow(
                "This authorization server does not authorize: pid",
            );
    });

    it.each([
        [1, "The credentials of this session were revoked"],
        [2, "The credentials of this session are suspended"],
    ])(
        "issues nothing more for a session with a credential of status %i, before its claims are fetched",
        async (status, message) => {
            const f = fixture();
            f.statuses.sessionStatuses.mockResolvedValue([status]);

            const onSession = vi.fn();
            await expect(
                f.useCase.execute("tenant", "pid", local, onSession),
            ).rejects.toThrow(message);
            expect(f.statuses.sessionStatuses).toHaveBeenCalledWith(
                "tenant",
                "session",
            );
            expect(f.claims.resolveClaims).not.toHaveBeenCalled();
            // Told first, so that the refusal is recorded on the session.
            expect(onSession).toHaveBeenCalledWith(f.session);
        },
    );

    it("reads the status of the whole refresh grant for a session that belongs to one", async () => {
        const f = fixture({
            refreshGrantId: "grant",
            credentialPayload: { flow: "pre_authorized_code" },
        });
        f.statuses.statuses.mockResolvedValue([1]);

        await expect(
            f.useCase.execute("tenant", "pid", local, vi.fn()),
        ).rejects.toThrow("revoked");
        expect(f.statuses.statuses).toHaveBeenCalledWith("tenant", "grant");
        expect(f.statuses.sessionStatuses).not.toHaveBeenCalled();
    });

    it("applies the rule to a session of the chained authorization server", async () => {
        const f = fixture();
        f.statuses.sessionStatuses.mockResolvedValue([1]);

        await expect(
            f.useCase.execute(
                "tenant",
                "pid",
                { iss: "chained", sub: "user", issuer_state: "session" },
                vi.fn(),
            ),
        ).rejects.toThrow("The credentials of this session were revoked");
        expect(f.claims.resolveClaims).not.toHaveBeenCalled();
    });

    it("issues nothing for a cancelled session", async () => {
        const f = fixture({ status: "cancelled" });
        await expect(
            f.useCase.execute("tenant", "pid", local, vi.fn()),
        ).rejects.toThrow("The issuance session was cancelled");
        expect(f.claims.resolveClaims).not.toHaveBeenCalled();
    });

    it("leaves the sessions of an external authorization server to their own rule", async () => {
        const f = fixture({ status: "cancelled" });
        f.statuses.sessionStatuses.mockResolvedValue([1]);

        await f.useCase.execute(
            "tenant",
            "pid",
            { iss: "external", sub: "user", binding: "correlation" },
            vi.fn(),
        );
        expect(f.statuses.sessionStatuses).not.toHaveBeenCalled();
        expect(f.statuses.statuses).not.toHaveBeenCalled();
        expect(f.claims.resolveClaims).toHaveBeenCalled();
    });

    it("resolves local token subjects within their tenant", async () => {
        const f = fixture();
        expect(
            await f.useCase.execute(
                "tenant",
                "pid",
                {
                    iss: "local",
                    sub: "session",
                },
                vi.fn(),
            ),
        ).toMatchObject({
            session: f.session,
            isExternalAsToken: false,
            isChainedAsToken: false,
        });
        expect(f.sessions.getForTenant).toHaveBeenCalledWith(
            "tenant",
            "session",
        );
        expect(f.external.execute).not.toHaveBeenCalled();
        expect(f.claims.resolveClaims).toHaveBeenCalledWith(
            expect.objectContaining({
                session: f.session,
                credentialConfigurationId: "pid",
                identity: {
                    iss: "local",
                    sub: "session",
                    token_claims: { iss: "local", sub: "session" },
                },
            }),
        );
    });
    it("refuses a session of a sealed grant whose claims were removed, without asking the sources", async () => {
        const f = fixture();
        f.sessions.getForTenant.mockResolvedValue({
            ...f.session,
            refreshGrantId: "grant",
            credentialPayload: null,
        });
        await expect(
            f.useCase.execute(
                "tenant",
                "pid",
                {
                    iss: "local",
                    sub: "session",
                },
                vi.fn(),
            ),
        ).rejects.toMatchObject({
            name: "CredentialClaimsResolutionError",
            code: "claims_unavailable",
        });
        expect(f.claims.resolveClaims).not.toHaveBeenCalled();
    });
    it("rejects a local token for a different returned session", async () => {
        const f = fixture();
        await expect(
            f.useCase.execute(
                "tenant",
                "pid",
                { iss: "local", sub: "wrong" },
                vi.fn(),
            ),
        ).rejects.toMatchObject({
            name: "CredentialSessionAuthorizationDenied",
        });
        expect(f.claims.resolveClaims).not.toHaveBeenCalled();
    });
    it("uses the upstream identity for chained tokens", async () => {
        const f = fixture();
        const token = {
            iss: "chained",
            sub: "token-sub",
            issuer_state: "session",
            jti: "token-1",
        };
        await f.useCase.execute("tenant", "pid", token, vi.fn());
        expect(f.sources.upstreamIdentity).toHaveBeenCalledWith(
            "tenant",
            "session",
            token,
        );
        expect(f.claims.resolveClaims).toHaveBeenCalledWith(
            expect.objectContaining({
                identity: { iss: "upstream", sub: "user", token_claims: {} },
            }),
        );
    });
    it("uses managed token identity without legacy chained lookup", async () => {
        const f = fixture();
        await f.useCase.execute(
            "tenant",
            "pid",
            {
                iss: "managed",
                sub: "token-sub",
                upstream_sub: "user",
                issuer_state: "session",
            },
            vi.fn(),
        );
        expect(f.sources.upstreamIdentity).not.toHaveBeenCalled();
        expect(f.claims.resolveClaims).toHaveBeenCalledWith(
            expect.objectContaining({
                identity: expect.objectContaining({
                    iss: "managed",
                    sub: "user",
                }),
            }),
        );
    });
    it("forwards credentials presented to a managed authorization server", async () => {
        const f = fixture();
        const credentials = [
            {
                id: "pid",
                values: [{ given_name: "Erika", family_name: "Mustermann" }],
            },
        ];
        f.sessions.getForTenant.mockResolvedValue({
            ...f.session,
            credentials,
        });
        await f.useCase.execute(
            "tenant",
            "mdl",
            {
                iss: "managed",
                sub: "token-sub",
                issuer_state: "session",
            },
            vi.fn(),
        );
        expect(f.claims.resolveClaims).toHaveBeenCalledWith(
            expect.objectContaining({ credentials }),
        );
    });
    it("requires issuer_state before looking up a chained session", async () => {
        const f = fixture();
        await expect(
            f.useCase.execute(
                "tenant",
                "pid",
                {
                    iss: "chained",
                    sub: "session",
                },
                vi.fn(),
            ),
        ).rejects.toThrow("missing issuer_state");
        expect(f.sessions.getForTenant).not.toHaveBeenCalled();
    });
    it("binds external identities and requires a claims provider", async () => {
        const f = fixture();
        await f.useCase.execute(
            "tenant",
            "pid",
            {
                iss: "external",
                sub: "user",
                binding: "correlation",
            },
            vi.fn(),
        );
        expect(f.external.execute).toHaveBeenCalledWith(
            {
                tenantId: "tenant",
                externalIssuer: "external",
                externalSubject: "user",
                authorizationServerId: "external",
                walletReference: "correlation",
            },
            expect.any(Function),
        );
        expect(f.claims.resolveClaims).toHaveBeenCalledWith(
            expect.objectContaining({ requireProvider: true }),
        );
    });
    describe("external tokens and the offer", () => {
        const request = (
            configurationId: string,
            authorization_details?: unknown,
        ) => {
            const f = fixture();
            const onSession = vi.fn();
            const result = f.useCase.execute(
                "tenant",
                configurationId,
                {
                    iss: "external",
                    sub: "user",
                    binding: "correlation",
                    ...(authorization_details === undefined
                        ? {}
                        : { authorization_details }),
                },
                onSession,
            );
            return { f, onSession, result };
        };

        it.each([undefined, [], "pid"])(
            "refuses a configuration outside the offer with authorization_details %j",
            async (details) => {
                const { f, onSession, result } = request("mdl", details);
                await expect(result).rejects.toMatchObject({
                    name: "CredentialAuthorizationError",
                    code: "invalid_credential_request",
                });
                // The refusal is recorded at the session.
                expect(onSession).toHaveBeenCalledWith(f.session);
                expect(f.claims.resolveClaims).not.toHaveBeenCalled();
            },
        );

        it("records nothing at a session the token is not accepted for", async () => {
            const f = fixture();
            const refused = new Error("another user");
            f.external.execute.mockRejectedValue(refused);
            const onSession = vi.fn();
            await expect(
                f.useCase.execute(
                    "tenant",
                    "pid",
                    { iss: "external", sub: "user", binding: "correlation" },
                    onSession,
                ),
            ).rejects.toBe(refused);
            expect(onSession).not.toHaveBeenCalled();
        });

        it("leaves a token with authorization_details to their check", async () => {
            const { f, result } = request("mdl", [
                {
                    type: "openid_credential",
                    credential_configuration_id: "mdl",
                },
            ]);
            await result;
            expect(f.claims.resolveClaims).toHaveBeenCalled();
        });

        it.each([
            { iss: "local", sub: "session" },
            { iss: "chained", sub: "wallet", issuer_state: "session" },
        ])("does not apply to EUDIPLO's own token %j", async (token) => {
            const f = fixture();
            await f.useCase.execute("tenant", "mdl", token, vi.fn());
            expect(f.claims.resolveClaims).toHaveBeenCalled();
        });

        it("refuses every configuration when the session names none", async () => {
            const f = fixture();
            f.session.credentialConfigurationIds = [];
            await expect(
                f.useCase.execute(
                    "tenant",
                    "pid",
                    { iss: "external", sub: "user", binding: "correlation" },
                    vi.fn(),
                ),
            ).rejects.toMatchObject({ code: "invalid_credential_request" });
        });
    });
    it.each([
        { advertised: false },
        { advertised: true },
        { advertised: true, configuration: { id: "external" } },
    ])("rejects unavailable external bindings %j", async (result) => {
        const f = fixture();
        f.sources.externalServer.mockResolvedValue(result);
        await expect(
            f.useCase.execute(
                "tenant",
                "pid",
                {
                    iss: "external",
                    sub: "user",
                },
                vi.fn(),
            ),
        ).rejects.toMatchObject({
            name: "CredentialSessionAuthorizationDenied",
        });
        expect(f.external.execute).not.toHaveBeenCalled();
        expect(f.claims.resolveClaims).not.toHaveBeenCalled();
    });

    describe("subject binding", () => {
        const local = { iss: "local", sub: "session" };

        it("checks remote claims with the session the answer named", async () => {
            const f = fixture();
            f.claims.resolveClaims.mockResolvedValue({
                deferred: false,
                claims: { surname: "Doe" },
                remote: true,
                session: "session",
            });
            const result = await f.useCase.execute(
                "tenant",
                "pid",
                local,
                vi.fn(),
            );
            expect(f.subjectBinding.execute).toHaveBeenCalledWith({
                session: f.session,
                credentialConfigurationId: "pid",
                claims: { surname: "Doe" },
                stage: "credential_request",
                sourceAnswer: { session: "session" },
            });
            expect(result.claimsResult?.claims).toEqual({ surname: "Doe" });
        });

        it("checks offer claims without a source answer", async () => {
            const f = fixture();
            f.claims.resolveClaims.mockResolvedValue({
                deferred: false,
                claims: { surname: "Doe" },
            });
            await f.useCase.execute("tenant", "pid", local, vi.fn());
            expect(f.subjectBinding.execute).toHaveBeenCalledWith({
                session: f.session,
                credentialConfigurationId: "pid",
                claims: { surname: "Doe" },
                stage: "credential_request",
            });
        });

        it("checks without claims when no source applies", async () => {
            const f = fixture();
            f.claims.resolveClaims.mockResolvedValue(undefined);
            await f.useCase.execute("tenant", "pid", local, vi.fn());
            expect(f.subjectBinding.execute).toHaveBeenCalledWith({
                session: f.session,
                credentialConfigurationId: "pid",
                claims: undefined,
                stage: "credential_request",
            });
        });

        it("does not check the sealed claims of a refresh again", async () => {
            const f = fixture();
            f.session.credentialPayload = {
                response_type: "uri",
                flow: "authorization_code",
                credentialConfigurationIds: ["pid"],
                credentialClaims: {
                    pid: {
                        type: "inline",
                        claims: { surname: "Doe" },
                        sealed: true,
                    },
                },
            };
            f.claims.resolveClaims.mockResolvedValue({
                deferred: false,
                claims: { surname: "Doe" },
            });
            const result = await f.useCase.execute(
                "tenant",
                "pid",
                local,
                vi.fn(),
            );
            // Checked at the first token request; the renewal session has
            // no presented credentials to compare with.
            expect(f.subjectBinding.execute).not.toHaveBeenCalled();
            expect(result.claimsResult?.claims).toEqual({ surname: "Doe" });
        });

        it("defers the credential when the check says defer", async () => {
            const f = fixture();
            f.subjectBinding.execute.mockResolvedValue({ action: "defer" });
            const result = await f.useCase.execute(
                "tenant",
                "pid",
                local,
                vi.fn(),
            );
            expect(result.claimsResult).toEqual({
                deferred: true,
                interval: 5,
                heldForReview: true,
            });
        });

        it("leaves a deferred answer to the deferred completion", async () => {
            const f = fixture();
            f.claims.resolveClaims.mockResolvedValue({
                deferred: true,
                interval: 7,
            });
            const result = await f.useCase.execute(
                "tenant",
                "pid",
                local,
                vi.fn(),
            );
            expect(f.subjectBinding.execute).not.toHaveBeenCalled();
            expect(result.claimsResult).toEqual({
                deferred: true,
                interval: 7,
            });
        });

        it("propagates a rejection", async () => {
            const f = fixture();
            const error = new Error("rejected");
            f.subjectBinding.execute.mockRejectedValue(error);
            await expect(
                f.useCase.execute("tenant", "pid", local, vi.fn()),
            ).rejects.toBe(error);
        });
    });
});
