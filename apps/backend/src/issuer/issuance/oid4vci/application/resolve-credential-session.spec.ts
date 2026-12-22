import { describe, expect, it, vi } from "vitest";
import { CorrelateCredentialTokenSession } from "./correlate-credential-token-session.js";
import { ResolveCredentialSession } from "./resolve-credential-session.js";

function fixture() {
    const session = { id: "session", tenantId: "tenant" };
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
        upstreamIdentity: vi.fn().mockResolvedValue({
            iss: "upstream",
            sub: "user",
            token_claims: {},
        }),
    };
    const sessions = { getForTenant: vi.fn().mockResolvedValue(session) };
    const external = { execute: vi.fn().mockResolvedValue(session) };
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
            new CorrelateCredentialTokenSession(sources, sessions),
            sources,
            sessions,
            external,
            claims,
            subjectBinding,
        ),
        subjectBinding,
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
            "tenant",
            "external",
            "user",
            "external",
            "binding",
            "correlation",
        );
        expect(f.claims.resolveClaims).toHaveBeenCalledWith(
            expect.objectContaining({ requireProvider: true }),
        );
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
