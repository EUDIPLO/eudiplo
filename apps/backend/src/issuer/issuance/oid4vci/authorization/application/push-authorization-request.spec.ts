import type { Oauth2AuthorizationServer } from "@openid4vc/oauth2";
import { describe, expect, it, vi } from "vitest";
import { PushAuthorizationRequest } from "./push-authorization-request.js";

const ISSUER = "https://issuer.example/issuers/tenant-1";

/** Built-in PAR endpoint with fake ports. */
function pushAuthorizationRequest(
    issuanceConfig: Record<string, unknown>,
    options: {
        body?: Record<string, unknown>;
        offerConfigurationIds?: string[];
        /** Keep the offer's IDs only in its offer request, as older sessions do. */
        offerInPayloadOnly?: boolean;
        knownConfigurationIds?: string[];
        /** Configurations with `iaeActions`. */
        interactiveConfigurationIds?: string[];
        /** Configurations that name their authorization servers. */
        boundConfigurations?: { id: string; authorizationServers: string[] }[];
        /** Further fields of the offer's session. */
        offerSession?: Record<string, unknown>;
    } = {},
) {
    const server = {
        verifyPushedAuthorizationRequest: vi.fn().mockResolvedValue({}),
    };
    const clientAttestation = { verify: vi.fn().mockResolvedValue(undefined) };
    const sessions = {
        getIssuanceForWalletReference: vi.fn().mockResolvedValue(
            options.offerConfigurationIds
                ? {
                      id: "offer-session",
                      createdAt: new Date(),
                      expiresAt: new Date(Date.now() + 60_000),
                      ...options.offerSession,
                      ...(options.offerInPayloadOnly
                          ? {
                                credentialPayload: {
                                    credentialConfigurationIds:
                                        options.offerConfigurationIds,
                                },
                            }
                          : {
                                credentialConfigurationIds:
                                    options.offerConfigurationIds,
                            }),
                  }
                : undefined,
        ),
        getForTenant: vi.fn(),
        updateIfUnconsumed: vi.fn().mockResolvedValue(true),
    };
    const createSession = { execute: vi.fn().mockResolvedValue(undefined) };
    const known = options.knownConfigurationIds ?? ["pid"];
    const unknownConfigurations = {
        boundAmong: vi.fn(async (_tenantId: string, ids: readonly string[]) =>
            (options.boundConfigurations ?? []).filter(({ id }) =>
                ids.includes(id),
            ),
        ),
        unknownAmong: vi.fn(async (_tenantId: string, ids: readonly string[]) =>
            ids.filter((id) => !known.includes(id)),
        ),
        scopes: vi.fn(async () => known.map((id) => ({ id, scope: id }))),
        withInteractiveSteps: vi.fn(
            async (_tenantId: string, ids: readonly string[]) =>
                ids.filter((id) =>
                    options.interactiveConfigurationIds?.includes(id),
                ),
        ),
    };
    const events = { recordQuietly: vi.fn().mockResolvedValue(undefined) };
    const useCase = new PushAuthorizationRequest(
        {
            forTenant: () => server as unknown as Oauth2AuthorizationServer,
        },
        sessions,
        createSession,
        {
            issuanceConfiguration: vi.fn().mockResolvedValue(issuanceConfig),
            statusListAggregationEnabled: vi.fn().mockResolvedValue(false),
            sessionTtlSeconds: vi.fn().mockResolvedValue(3600),
        } as any,
        {
            execute: vi.fn().mockResolvedValue({
                issuer: ISSUER,
                dpop_signing_alg_values_supported: ["ES256"],
            }),
        },
        clientAttestation,
        { register: vi.fn().mockResolvedValue(true) },
        unknownConfigurations,
        events as any,
    );
    const execute = () =>
        useCase.execute({
            tenantId: "tenant-1",
            body: {
                response_type: "code",
                client_id: "wallet",
                redirect_uri: "https://wallet.example/cb",
                code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                code_challenge_method: "S256",
                scope: "pid",
                ...(options.offerConfigurationIds
                    ? { issuer_state: "wallet-reference" }
                    : {}),
                ...options.body,
            },
            request: {
                url: `${ISSUER}/authorize/par`,
                method: "POST",
                headers: new Headers(),
            },
        });
    const dpopRequired = () =>
        server.verifyPushedAuthorizationRequest.mock.calls[0][0].dpop.required;
    return {
        execute,
        dpopRequired,
        clientAttestation,
        sessions,
        createSession,
        unknownConfigurations,
        server,
        events,
    };
}

describe("PushAuthorizationRequest DPoP", () => {
    it("keeps DPoP optional by default and with dPopRequired alone", async () => {
        for (const config of [
            { authorizationServers: [{ type: "built-in", id: "built-in" }] },
            {
                dPopRequired: true,
                authorizationServers: [{ type: "built-in", id: "built-in" }],
            },
        ]) {
            const { execute, dpopRequired } = pushAuthorizationRequest(config);
            await execute();
            expect(dpopRequired()).toBe(false);
        }
    });

    it("requires DPoP when the built-in server sets requireDPoP", async () => {
        const { execute, dpopRequired } = pushAuthorizationRequest({
            authorizationServers: [
                { type: "built-in", id: "built-in", requireDPoP: true },
            ],
        });

        await execute();

        expect(dpopRequired()).toBe(true);
    });
});

describe("PushAuthorizationRequest without a built-in server", () => {
    it.each([
        ["disabled", { type: "built-in", id: "built-in", enabled: false }],
        ["not configured", { type: "oid4vp", id: "vp" }],
    ])("refuses the request when it is %s", async (_label, entry) => {
        const { execute, createSession } = pushAuthorizationRequest({
            authorizationServers: [entry],
        });

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_request",
            description: expect.stringContaining("not enabled"),
        });
        expect(createSession.execute).not.toHaveBeenCalled();
    });
});

describe("PushAuthorizationRequest wallet attestation", () => {
    it("passes the resolved status check mode to the verifier", async () => {
        const { execute, clientAttestation } = pushAuthorizationRequest({
            walletAttestationStatusCheckMode: "strict",
            authorizationServers: [
                {
                    type: "built-in",
                    id: "built-in",
                    walletAttestationStatusCheckMode: "disabled",
                },
            ],
        });

        await execute();

        expect(clientAttestation.verify.mock.calls[0][5]).toBe("disabled");
    });

    it("uses best_effort when no status check mode is set", async () => {
        const { execute, clientAttestation } = pushAuthorizationRequest({
            authorizationServers: [{ type: "built-in", id: "built-in" }],
        });

        await execute();

        expect(clientAttestation.verify.mock.calls[0][5]).toBe("best_effort");
    });
});

describe("PushAuthorizationRequest authorization_details", () => {
    const builtIn = {
        authorizationServers: [{ type: "built-in", id: "built-in" }],
    };
    const details = (...ids: string[]) =>
        JSON.stringify(
            ids.map((id) => ({
                type: "openid_credential",
                credential_configuration_id: id,
            })),
        );

    it("refuses an existing configuration the offer does not contain", async () => {
        for (const offerInPayloadOnly of [false, true]) {
            const { execute, sessions } = pushAuthorizationRequest(builtIn, {
                offerConfigurationIds: ["pid"],
                offerInPayloadOnly,
                knownConfigurationIds: ["pid", "mdl"],
                body: { authorization_details: details("mdl") },
            });

            await expect(execute()).rejects.toMatchObject({
                code: "invalid_authorization_details",
                description:
                    "authorization_details names a credential configuration that is not in the credential offer: mdl",
            });
            expect(sessions.updateIfUnconsumed).not.toHaveBeenCalled();
        }
    });

    it("refuses before the DPoP proof is verified and its jti recorded", async () => {
        const { execute, server, createSession } = pushAuthorizationRequest(
            builtIn,
            {
                offerConfigurationIds: ["pid"],
                knownConfigurationIds: ["pid", "mdl"],
                body: { authorization_details: details("mdl") },
            },
        );

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_authorization_details",
        });
        expect(server.verifyPushedAuthorizationRequest).not.toHaveBeenCalled();
        expect(createSession.execute).not.toHaveBeenCalled();
    });

    it("refuses an unusable issuer_state before the DPoP proof is verified", async () => {
        const { execute, server, sessions } = pushAuthorizationRequest(
            builtIn,
            { offerConfigurationIds: ["pid"], knownConfigurationIds: ["pid"] },
        );
        sessions.getIssuanceForWalletReference.mockResolvedValue({
            id: "offer-session",
            createdAt: new Date(),
            expiresAt: new Date(Date.now() - 1000),
            credentialConfigurationIds: ["pid"],
        });

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_request",
        });
        expect(server.verifyPushedAuthorizationRequest).not.toHaveBeenCalled();
    });

    it("refuses an offered configuration that no longer exists", async () => {
        const { execute } = pushAuthorizationRequest(builtIn, {
            offerConfigurationIds: ["pid"],
            knownConfigurationIds: [],
            body: { authorization_details: details("pid") },
        });

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_authorization_details",
            description: "Unknown credential configuration: pid",
        });
    });

    it("accepts an existing configuration without an offer", async () => {
        const { execute, createSession } = pushAuthorizationRequest(builtIn, {
            knownConfigurationIds: ["pid"],
            body: { authorization_details: details("pid") },
        });

        const before = Date.now();
        await expect(execute()).resolves.toMatchObject({ expires_in: 60 });
        expect(createSession.execute).toHaveBeenCalledWith(
            expect.objectContaining({
                requestedConfigurationIds: ["pid"],
                expiresAt: expect.any(Date),
            }),
        );
        // Until the request_uri and then the code expire.
        const { expiresAt } = createSession.execute.mock.calls[0][0];
        expect(expiresAt.getTime() - before).toBeGreaterThanOrEqual(120_000);
        expect(expiresAt.getTime() - before).toBeLessThan(125_000);
    });

    it("refuses a configuration that only another authorization server may authorize, with or without an offer", async () => {
        // The built-in server asks the user for nothing.
        const bound = [{ id: "pid", authorizationServers: ["keycloak"] }];
        for (const request of [
            { body: { authorization_details: details("pid") } },
            {
                body: { authorization_details: details("pid") },
                offerConfigurationIds: ["pid"],
            },
        ]) {
            const { execute, createSession, server } = pushAuthorizationRequest(
                builtIn,
                { ...request, boundConfigurations: bound },
            );

            await expect(execute()).rejects.toMatchObject({
                code: "invalid_authorization_details",
                description:
                    "This authorization server does not authorize: pid",
            });
            expect(createSession.execute).not.toHaveBeenCalled();
            expect(
                server.verifyPushedAuthorizationRequest,
            ).not.toHaveBeenCalled();
        }

        // By scope, the configuration is left out like a disabled one.
        const byScope = pushAuthorizationRequest(builtIn, {
            boundConfigurations: bound,
        });
        await expect(byScope.execute()).rejects.toMatchObject({
            code: "invalid_scope",
        });
        expect(byScope.createSession.execute).not.toHaveBeenCalled();
    });

    it("accepts a configuration that names the built-in server", async () => {
        const { execute } = pushAuthorizationRequest(builtIn, {
            body: { authorization_details: details("pid") },
            boundConfigurations: [
                { id: "pid", authorizationServers: ["keycloak", "built-in"] },
            ],
        });
        await expect(execute()).resolves.toMatchObject({ expires_in: 60 });
    });

    it("refuses an unknown configuration without an offer", async () => {
        const { execute, createSession } = pushAuthorizationRequest(builtIn, {
            knownConfigurationIds: ["pid"],
            body: { authorization_details: details("pid", "does-not-exist") },
        });

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_authorization_details",
            description: "Unknown credential configuration: does-not-exist",
        });
        expect(createSession.execute).not.toHaveBeenCalled();
    });

    it("refuses malformed authorization_details", async () => {
        for (const authorization_details of [
            "{not json",
            "null",
            JSON.stringify([{ type: "other" }]),
            JSON.stringify([{ type: "openid_credential" }]),
        ]) {
            const { execute } = pushAuthorizationRequest(builtIn, {
                offerConfigurationIds: ["pid"],
                knownConfigurationIds: ["pid"],
                body: { authorization_details },
            });
            await expect(execute()).rejects.toMatchObject({
                code: "invalid_authorization_details",
            });
        }
    });

    it("accepts as many entries as the limit allows", async () => {
        const ids = Array.from({ length: 64 }, (_, i) => `config-${i}`);
        const { execute } = pushAuthorizationRequest(builtIn, {
            knownConfigurationIds: ids,
            body: { authorization_details: details(...ids) },
        });

        await expect(execute()).resolves.toMatchObject({ expires_in: 60 });
    });

    it("refuses too many entries before looking any configuration up", async () => {
        const ids = Array.from({ length: 65 }, (_, i) => `config-${i}`);
        const { execute, unknownConfigurations } = pushAuthorizationRequest(
            builtIn,
            { body: { authorization_details: details(...ids) } },
        );

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_authorization_details",
        });
        expect(unknownConfigurations.unknownAmong).not.toHaveBeenCalled();
    });

    it("accepts offered configurations and requests without authorization_details", async () => {
        for (const body of [
            { authorization_details: details("pid") },
            {
                authorization_details: [
                    {
                        type: "openid_credential",
                        credential_configuration_id: "pid",
                    },
                ],
            },
            { scope: "pid" },
        ]) {
            const { execute, sessions } = pushAuthorizationRequest(builtIn, {
                offerConfigurationIds: ["pid", "mdl"],
                knownConfigurationIds: ["pid", "mdl"],
                body,
            });
            await expect(execute()).resolves.toMatchObject({
                expires_in: 60,
            });
            expect(sessions.updateIfUnconsumed).toHaveBeenCalled();
        }
    });

    it("stores the grant of a scope request instead of the requested scope", async () => {
        const { execute, sessions } = pushAuthorizationRequest(builtIn, {
            offerConfigurationIds: ["pid", "mdl"],
            knownConfigurationIds: ["pid", "mdl"],
            body: { scope: "openid pid" },
        });
        await execute();
        expect(sessions.updateIfUnconsumed).toHaveBeenCalledWith(
            "tenant-1",
            "offer-session",
            expect.objectContaining({
                auth_queries: expect.objectContaining({
                    scope: "pid",
                    authorization_details: [
                        {
                            type: "openid_credential",
                            credential_configuration_id: "pid",
                            granted_by: "scope",
                        },
                    ],
                }),
            }),
        );
    });

    it("refuses a wallet-initiated request that names no configuration", async () => {
        for (const scope of [undefined, "openid"]) {
            const { execute, createSession, server } = pushAuthorizationRequest(
                builtIn,
                { body: { scope } },
            );
            await expect(execute()).rejects.toMatchObject({
                code: "invalid_scope",
            });
            expect(createSession.execute).not.toHaveBeenCalled();
            expect(
                server.verifyPushedAuthorizationRequest,
            ).not.toHaveBeenCalled();
        }
    });
});

describe("PushAuthorizationRequest with interactive authorization steps", () => {
    const builtIn = {
        authorizationServers: [{ type: "built-in", id: "built-in" }],
    };
    const configurations = {
        knownConfigurationIds: ["pid", "citizen"],
        interactiveConfigurationIds: ["citizen"],
    };

    it.each([
        ["the whole offer", ["pid", "citizen"], undefined],
        ["a scope of the offer", ["pid", "citizen"], "citizen"],
        ["a scope without an offer", undefined, "citizen"],
    ])("refuses %s", async (_name, offerConfigurationIds, scope) => {
        const par = pushAuthorizationRequest(builtIn, {
            ...configurations,
            offerConfigurationIds,
            body: { scope },
        });

        await expect(par.execute()).rejects.toMatchObject({
            code: "invalid_request",
            description: "Interactive authorization is required for: citizen",
        });
        // The DPoP proof stays unused, and nothing was authorized.
        expect(
            par.server.verifyPushedAuthorizationRequest,
        ).not.toHaveBeenCalled();
        expect(par.sessions.updateIfUnconsumed).not.toHaveBeenCalled();
        expect(par.createSession.execute).not.toHaveBeenCalled();
    });

    it("accepts a request for the other configurations of the offer", async () => {
        const par = pushAuthorizationRequest(builtIn, {
            ...configurations,
            offerConfigurationIds: ["pid", "citizen"],
            body: { scope: "pid" },
        });

        await expect(par.execute()).resolves.toMatchObject({ expires_in: 60 });
    });
});

describe("PushAuthorizationRequest offer binding", () => {
    it.each([
        { credentialPayload: { flow: "pre_authorized_code" } },
        {
            authorizationServerId: "login",
            credentialPayload: { flow: "authorization_code" },
        },
    ])(
        "refuses an offer of another grant or server: %j",
        async (offerSession) => {
            const par = pushAuthorizationRequest(
                { authorizationServers: [{ type: "built-in", id: "eudiplo" }] },
                { offerConfigurationIds: ["pid"], offerSession },
            );
            await expect(par.execute()).rejects.toMatchObject({
                code: "invalid_request",
                description: "Invalid issuer_state",
            });
            // Neither bound to the offer nor started without one.
            expect(par.sessions.updateIfUnconsumed).not.toHaveBeenCalled();
            expect(par.createSession.execute).not.toHaveBeenCalled();
        },
    );
});

describe("PushAuthorizationRequest wallet attestation", () => {
    const config = {
        authorizationServers: [{ type: "built-in", id: "built-in" }],
    };

    it("is recorded when refused, for the offer the request names", async () => {
        const { execute, clientAttestation, events } = pushAuthorizationRequest(
            config,
            { offerConfigurationIds: ["pid"] },
        );
        clientAttestation.verify.mockRejectedValue(new Error("expired"));

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_client",
        });
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                sessionId: "offer-session",
                type: "wallet_attestation.checked",
                outcome: "failure",
                reason: "The wallet attestation was refused",
                diagnosis: "expired",
                details: expect.objectContaining({ endpoint: "par" }),
            }),
        );
    });

    it("is not recorded when refused without an offer", async () => {
        const { execute, clientAttestation, events } =
            pushAuthorizationRequest(config);
        clientAttestation.verify.mockRejectedValue(new Error("expired"));

        await expect(execute()).rejects.toMatchObject({
            code: "invalid_client",
        });
        expect(events.recordQuietly).not.toHaveBeenCalled();
    });

    it("is not recorded when accepted, as the request can be repeated", async () => {
        const { execute, events } = pushAuthorizationRequest(config, {
            offerConfigurationIds: ["pid"],
        });
        await execute();
        expect(events.recordQuietly).not.toHaveBeenCalled();
    });
});
