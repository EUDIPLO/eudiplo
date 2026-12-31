import { BadRequestException, Logger } from "@nestjs/common";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import type { Oid4vciRequestContext } from "../../request-context.js";
import type { InteractiveAuthSession } from "../domain/interactive-auth-session.js";
import type { InteractiveAuthorizationRequestDto } from "./dto/interactive-authorization.dto.js";
import { InteractiveAuthorizationService } from "./interactive-authorization.service.js";

const CODE_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CODE_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

function interactiveAuthorization(
    storedSession?: Partial<InteractiveAuthSession>,
    ports: {
        sessionStore?: Record<string, unknown>;
        oid4vpService?: Record<string, unknown>;
        createSession?: Record<string, unknown>;
        presentationConfigService?: Record<string, unknown>;
        credentialsService?: Record<string, unknown>;
        unknownConfigurations?: Record<string, unknown>;
        issuanceConfig?: unknown;
    } = {},
) {
    const authSessionRepository = {
        create: vi.fn().mockResolvedValue(undefined),
        findForTenant: vi.fn().mockResolvedValue(
            storedSession && {
                id: "id-1",
                authSession: "auth-session",
                tenantId: "tenant-1",
                clientId: "wallet",
                interactionTypesSupported: "redirect_to_web",
                currentStepIndex: 0,
                status: "web_auth_completed",
                expiresAt: new Date(Date.now() + 60_000),
                createdAt: new Date(),
                updatedAt: new Date(),
                ...storedSession,
            },
        ),
        update: vi.fn().mockResolvedValue(undefined),
        updateForTenant: vi.fn().mockResolvedValue(true),
        delete: vi.fn(),
    };
    const sessionStore = {
        updateIfUnconsumed: vi.fn().mockResolvedValue(true),
        ...ports.sessionStore,
    };
    const sessionLog = { logFailedAuthorization: vi.fn() };
    const events = {
        record: vi.fn().mockResolvedValue(undefined),
        recordQuietly: vi.fn().mockResolvedValue(undefined),
        keyedDigest: vi.fn(),
    };
    const service = new InteractiveAuthorizationService(
        { publicUrl: "https://issuer.example" } as any,
        {} as any,
        (ports.createSession ?? {}) as any,
        sessionStore as any,
        {
            getIssuanceConfigurationOrDefault: async () =>
                ports.issuanceConfig ?? {},
        } as any,
        (ports.credentialsService ?? {}) as any,
        (ports.oid4vpService ?? {}) as any,
        (ports.presentationConfigService ?? {}) as any,
        authSessionRepository,
        (ports.unknownConfigurations ?? {
            boundAmong: vi.fn(async () => []),
            unknownAmong: async () => [],
            scopes: async () => [],
        }) as any,
        sessionLog as any,
        events,
    );
    const handle = (body: InteractiveAuthorizationRequestDto) =>
        service.handleRequest(
            body,
            { headers: {} } as unknown as Oid4vciRequestContext,
            "tenant-1",
            "https://issuer.example",
        );
    return {
        handle,
        service,
        authSessionRepository,
        sessionStore,
        sessionLog,
        events,
    };
}

const initialRequest = {
    response_type: "code",
    client_id: "wallet",
    interaction_types_supported: "redirect_to_web",
} as InteractiveAuthorizationRequestDto;

describe("InteractiveAuthorizationService without a built-in server", () => {
    it.each([
        ["an initial request", undefined, initialRequest],
        ["a started session", {}, { auth_session: "auth-session" }],
    ])("refuses %s", async (_label, storedSession, body) => {
        const { handle, authSessionRepository } = interactiveAuthorization(
            storedSession,
            {
                issuanceConfig: {
                    authorizationServers: [{ type: "oid4vp", id: "vp" }],
                },
            },
        );

        await expect(
            handle(body as InteractiveAuthorizationRequestDto),
        ).resolves.toMatchObject({
            error: "invalid_request",
            error_description: expect.stringContaining("not enabled"),
        });
        expect(authSessionRepository.create).not.toHaveBeenCalled();
        expect(authSessionRepository.updateForTenant).not.toHaveBeenCalled();
    });
});

describe("InteractiveAuthorizationService request errors", () => {
    it("tells the wallet which parameter is missing", async () => {
        const { handle } = interactiveAuthorization();

        await expect(
            handle({
                ...initialRequest,
                interaction_types_supported: undefined,
            } as unknown as InteractiveAuthorizationRequestDto),
        ).resolves.toEqual({
            error: "invalid_request",
            error_description:
                "Missing required parameter: interaction_types_supported",
        });
    });

    it("does not pass on the text of a bad request the wallet did not cause", async () => {
        const failure = new BadRequestException(
            "Unknown KMS provider 'hsm'. Configured providers: db, vault",
        );
        const logged = vi
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => undefined);
        try {
            const { handle } = interactiveAuthorization(undefined, {
                unknownConfigurations: {
                    boundAmong: vi.fn(async () => []),
                    unknownAmong: vi.fn().mockRejectedValue(failure),
                    scopes: vi.fn().mockRejectedValue(failure),
                },
            });

            await expect(
                handle({
                    ...initialRequest,
                    scope: "pid",
                    code_challenge: CODE_CHALLENGE,
                    code_challenge_method: "S256",
                } as InteractiveAuthorizationRequestDto),
            ).resolves.toEqual({
                error: "server_error",
                error_description:
                    "The interactive authorization request failed",
            });
            expect(logged).toHaveBeenCalledExactlyOnceWith(
                "The interactive authorization request failed",
                failure,
            );
        } finally {
            logged.mockRestore();
        }
    });
});

describe("InteractiveAuthorizationService PKCE", () => {
    it("accepts an S256 challenge", async () => {
        const { handle, authSessionRepository } = interactiveAuthorization();

        const response = await handle({
            ...initialRequest,
            code_challenge: CODE_CHALLENGE,
            code_challenge_method: "S256",
        } as InteractiveAuthorizationRequestDto);

        expect(response).toMatchObject({
            status: "require_interaction",
            type: "redirect_to_web",
        });
        expect(authSessionRepository.create).toHaveBeenCalledWith(
            expect.objectContaining({
                codeChallenge: CODE_CHALLENGE,
                codeChallengeMethod: "S256",
            }),
        );
    });

    it("rejects plain and a challenge without method in the initial request", async () => {
        for (const method of ["plain", undefined]) {
            const { handle, authSessionRepository } =
                interactiveAuthorization();

            const response = await handle({
                ...initialRequest,
                code_challenge: CODE_CHALLENGE,
                code_challenge_method: method,
            } as InteractiveAuthorizationRequestDto);

            expect(response).toEqual({
                error: "invalid_request",
                error_description:
                    "Only code_challenge_method 'S256' is supported",
            });
            expect(authSessionRepository.create).not.toHaveBeenCalled();
        }
    });

    it("issues the code for a matching S256 verifier", async () => {
        const { handle } = interactiveAuthorization({
            codeChallenge: CODE_CHALLENGE,
            codeChallengeMethod: "S256",
        });

        await expect(
            handle({
                auth_session: "auth-session",
                code_verifier: CODE_VERIFIER,
            } as InteractiveAuthorizationRequestDto),
        ).resolves.toMatchObject({ status: "ok" });
    });

    it("rejects verifiers for sessions without an S256 challenge", async () => {
        for (const codeChallengeMethod of ["plain", undefined]) {
            const { handle } = interactiveAuthorization({
                codeChallenge: CODE_VERIFIER,
                codeChallengeMethod,
            });

            await expect(
                handle({
                    auth_session: "auth-session",
                    code_verifier: CODE_VERIFIER,
                } as InteractiveAuthorizationRequestDto),
            ).resolves.toEqual({
                error: "invalid_grant",
                error_description: "Invalid code_verifier",
            });
        }
    });

    it("rejects an initial request without code_challenge", async () => {
        const { handle, authSessionRepository } = interactiveAuthorization();

        await expect(
            handle({
                ...initialRequest,
                interaction_types_supported: "openid4vp_presentation",
            } as InteractiveAuthorizationRequestDto),
        ).resolves.toEqual({
            error: "invalid_request",
            error_description: "Missing required parameter: code_challenge",
        });
        expect(authSessionRepository.create).not.toHaveBeenCalled();
    });

    it("binds the issued code to the PKCE challenge and expires it like PAR codes", async () => {
        const authorizationDetails = [
            { type: "openid_credential", credential_configuration_id: "pid" },
        ];
        const { handle, sessionStore } = interactiveAuthorization({
            codeChallenge: CODE_CHALLENGE,
            codeChallengeMethod: "S256",
            issuerState: "offer-1",
            authorizationDetails: JSON.stringify(authorizationDetails),
        });

        await handle({
            auth_session: "auth-session",
            code_verifier: CODE_VERIFIER,
        } as InteractiveAuthorizationRequestDto);

        expect(sessionStore.updateIfUnconsumed).toHaveBeenCalledWith(
            "tenant-1",
            "offer-1",
            {
                authorization_code: expect.any(String),
                authorization_code_expires_at: expect.any(Date),
                auth_queries: {
                    code_challenge: CODE_CHALLENGE,
                    code_challenge_method: "S256",
                    authorization_details: authorizationDetails,
                },
                // Not those another authorization of the offer left.
                credentials: null,
                completedPresentationConfigIds: null,
            },
        );
        const [, , update] = sessionStore.updateIfUnconsumed.mock.calls[0];
        expect(
            update.authorization_code_expires_at.getTime() - Date.now(),
        ).toBeLessThanOrEqual(60_000);
    });
});

describe("InteractiveAuthorizationService openid4vp_presentation step", () => {
    const presentationStep = {
        interactionTypesSupported: "openid4vp_presentation,redirect_to_web",
        status: "pending",
        codeChallenge: CODE_CHALLENGE,
        codeChallengeMethod: "S256",
        issuerState: "offer-1",
        presentationSessionId: "presentation-1",
    };
    const presentationResponse = (openid4vp_response: string) =>
        ({
            auth_session: "auth-session",
            openid4vp_response,
        }) as InteractiveAuthorizationRequestDto;

    /** Verifier session states returned one after another. */
    function presentation(...states: Array<Record<string, unknown> | Error>) {
        const getForTenant = vi.fn();
        for (const state of states) {
            if (state instanceof Error)
                getForTenant.mockRejectedValueOnce(state);
            else
                getForTenant.mockResolvedValueOnce({
                    id: "presentation-1",
                    walletNonce: "wallet-nonce",
                    ...state,
                });
        }
        return getForTenant;
    }

    it("is not completed by a code_verifier", async () => {
        const { handle } = interactiveAuthorization(presentationStep);

        await expect(
            handle({
                auth_session: "auth-session",
                code_verifier: CODE_VERIFIER,
            } as InteractiveAuthorizationRequestDto),
        ).resolves.toMatchObject({ error: "invalid_request" });
    });

    it("does not let an openid4vp_response complete a redirect_to_web step", async () => {
        const getResponse = vi.fn();
        const { handle } = interactiveAuthorization(
            { status: "pending" },
            { oid4vpService: { getResponse } },
        );

        await expect(
            handle(presentationResponse('{"response":"jwe"}')),
        ).resolves.toMatchObject({ error: "invalid_request" });
        expect(getResponse).not.toHaveBeenCalled();
    });

    it.each(["not-json", '["response"]', '{"response":1}'])(
        "rejects the malformed openid4vp_response %s",
        async (value) => {
            const { handle } = interactiveAuthorization(presentationStep);

            await expect(handle(presentationResponse(value))).resolves.toEqual({
                error: "invalid_request",
                error_description: "Invalid openid4vp_response format",
            });
        },
    );

    it("creates the presentation request under its own session ID, not the auth_session", async () => {
        const execute = vi.fn().mockResolvedValue(undefined);
        const createRequest = vi.fn().mockResolvedValue({ uri: "request" });
        const { handle, authSessionRepository } = interactiveAuthorization(
            undefined,
            {
                createSession: { execute },
                oid4vpService: { createRequest },
                presentationConfigService: {
                    getPresentationConfigs: vi
                        .fn()
                        .mockResolvedValue([{ id: "pid" }]),
                },
            },
        );

        const response = await handle({
            ...initialRequest,
            interaction_types_supported: "openid4vp_presentation",
            code_challenge: CODE_CHALLENGE,
            code_challenge_method: "S256",
        } as InteractiveAuthorizationRequestDto);

        expect(response).toMatchObject({
            status: "require_interaction",
            type: "openid4vp_presentation",
        });
        const authSession = (response as { auth_session: string }).auth_session;
        const [{ id: presentationSessionId }] = execute.mock.calls[0];
        expect(presentationSessionId).not.toBe(authSession);
        expect(authSessionRepository.updateForTenant).toHaveBeenCalledWith(
            "tenant-1",
            authSession,
            { presentationSessionId },
        );
        expect(createRequest).toHaveBeenCalledWith(
            "pid",
            { session: presentationSessionId },
            "tenant-1",
            false,
            "https://issuer.example",
        );
    });

    it("shows a presentation request that failed in the log of the issuance session", async () => {
        const failure = new Error("no access key chain");
        const logged = vi
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => undefined);
        onTestFinished(() => logged.mockRestore());
        const { handle, sessionLog, authSessionRepository } =
            interactiveAuthorization(presentationStep, {
                createSession: { execute: vi.fn() },
                oid4vpService: {
                    createRequest: vi.fn().mockRejectedValue(failure),
                },
                presentationConfigService: {
                    getPresentationConfigs: vi
                        .fn()
                        .mockResolvedValue([{ id: "pid" }]),
                },
            });

        await expect(
            handle({
                ...initialRequest,
                interaction_types_supported: "openid4vp_presentation",
                code_challenge: CODE_CHALLENGE,
                code_challenge_method: "S256",
            } as InteractiveAuthorizationRequestDto),
        ).resolves.toEqual({
            error: "server_error",
            // The reason is for the logs only.
            error_description: "Failed to create presentation request",
        });

        expect(logged).toHaveBeenCalledWith(
            "Failed to create presentation request",
            failure,
        );
        expect(authSessionRepository.findForTenant).toHaveBeenCalled();
        expect(
            sessionLog.logFailedAuthorization,
        ).toHaveBeenCalledExactlyOnceWith(
            { sessionId: "offer-1", tenantId: "tenant-1" },
            "The presentation for the authorization could not be requested: no access key chain",
        );
    });

    it("does not tell the wallet why the presentation configurations cannot be read", async () => {
        const failure = new Error("connect ECONNREFUSED 10.0.0.5:5432");
        const logged = vi
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => undefined);
        try {
            const { handle } = interactiveAuthorization(presentationStep, {
                presentationConfigService: {
                    getPresentationConfigs: vi.fn().mockRejectedValue(failure),
                },
            });

            await expect(
                handle({
                    ...initialRequest,
                    interaction_types_supported: "openid4vp_presentation",
                    code_challenge: CODE_CHALLENGE,
                    code_challenge_method: "S256",
                } as InteractiveAuthorizationRequestDto),
            ).resolves.toEqual({
                error: "server_error",
                error_description: "Failed to create presentation request",
            });
            expect(logged).toHaveBeenCalledWith(
                "Failed to create presentation request",
                failure,
            );
        } finally {
            logged.mockRestore();
        }
    });

    it("creates no presentation request for an auth session that is gone", async () => {
        const execute = vi.fn();
        const createRequest = vi.fn();
        const { handle, authSessionRepository } = interactiveAuthorization(
            undefined,
            {
                createSession: { execute },
                oid4vpService: { createRequest },
                presentationConfigService: {
                    getPresentationConfigs: vi
                        .fn()
                        .mockResolvedValue([{ id: "pid" }]),
                },
            },
        );
        authSessionRepository.updateForTenant.mockResolvedValue(false);

        await expect(
            handle({
                ...initialRequest,
                interaction_types_supported: "openid4vp_presentation",
                code_challenge: CODE_CHALLENGE,
                code_challenge_method: "S256",
            } as InteractiveAuthorizationRequestDto),
        ).resolves.toEqual({
            error: "invalid_request",
            error_description: "Invalid or expired auth_session",
        });
        expect(execute).not.toHaveBeenCalled();
        expect(createRequest).not.toHaveBeenCalled();
    });

    it("looks up the step's verifier session by its own ID", async () => {
        const getForTenant = presentation(
            { status: "completed" },
            { status: "completed" },
        );
        const { handle } = interactiveAuthorization(presentationStep, {
            sessionStore: { getForTenant },
            oid4vpService: { getResponse: vi.fn() },
        });

        await handle(presentationResponse('{"response":"jwe"}'));

        expect(getForTenant).toHaveBeenCalledWith("tenant-1", "presentation-1");
        expect(getForTenant).not.toHaveBeenCalledWith(
            "tenant-1",
            "auth-session",
        );
    });

    it("does not let a verified presentation count for a later step", async () => {
        const { handle, authSessionRepository } = interactiveAuthorization(
            presentationStep,
            {
                sessionStore: {
                    getForTenant: presentation(
                        { status: "completed" },
                        { status: "completed" },
                    ),
                },
                oid4vpService: { getResponse: vi.fn() },
            },
        );

        await handle(presentationResponse('{"response":"jwe"}'));

        expect(authSessionRepository.update).toHaveBeenCalledWith(
            "id-1",
            expect.objectContaining({ presentationSessionId: null }),
        );
    });

    it("gives a second presentation step a new verifier session", async () => {
        const updateIfUnconsumed = vi.fn().mockResolvedValue(true);
        const execute = vi.fn().mockResolvedValue(undefined);
        const createRequest = vi.fn().mockResolvedValue({ uri: "request" });
        const { handle, authSessionRepository } = interactiveAuthorization(
            {
                ...presentationStep,
                iaeActions: JSON.stringify([
                    {
                        type: "openid4vp_presentation",
                        presentationConfigId: "pid",
                    },
                    {
                        type: "openid4vp_presentation",
                        presentationConfigId: "address",
                    },
                ]),
            },
            {
                sessionStore: {
                    getForTenant: presentation(
                        { status: "completed" },
                        { status: "completed" },
                    ),
                    updateIfUnconsumed,
                },
                oid4vpService: { getResponse: vi.fn(), createRequest },
                createSession: { execute },
            },
        );

        await expect(
            handle(presentationResponse('{"response":"jwe"}')),
        ).resolves.toMatchObject({
            status: "require_interaction",
            type: "openid4vp_presentation",
        });
        // Another person can run an authorization for the same offer, so
        // the step stays with this one until its code is issued.
        expect(updateIfUnconsumed).not.toHaveBeenCalled();
        const [, { completedStepsData }] =
            authSessionRepository.update.mock.calls.find(
                ([, update]: any[]) => update.completedStepsData,
            )!;
        expect(JSON.parse(completedStepsData)).toMatchObject([
            {
                presentationSessionId: "presentation-1",
                presentationConfigId: "pid",
            },
        ]);
        const [{ id: nextPresentationSessionId }] = execute.mock.calls[0];
        expect(nextPresentationSessionId).not.toBe("presentation-1");
        expect(nextPresentationSessionId).not.toBe("auth-session");
        expect(authSessionRepository.updateForTenant).toHaveBeenCalledWith(
            "tenant-1",
            "auth-session",
            { presentationSessionId: nextPresentationSessionId },
        );
        expect(createRequest).toHaveBeenCalledWith(
            "address",
            { session: nextPresentationSessionId },
            "tenant-1",
            false,
            "https://issuer.example",
        );
    });

    it("rejects a step whose presentation request was never created", async () => {
        const getForTenant = vi.fn();
        const { handle } = interactiveAuthorization(
            { ...presentationStep, presentationSessionId: undefined },
            { sessionStore: { getForTenant } },
        );

        await expect(
            handle(presentationResponse('{"response":"jwe"}')),
        ).resolves.toMatchObject({ error: "invalid_request" });
        expect(getForTenant).not.toHaveBeenCalled();
    });

    it("rejects a step without a presentation request", async () => {
        const { handle } = interactiveAuthorization(presentationStep, {
            sessionStore: {
                getForTenant: presentation(new SessionNotFound()),
            },
        });

        await expect(
            handle(presentationResponse('{"response":"jwe"}')),
        ).resolves.toMatchObject({ error: "invalid_request" });
    });

    it("rejects a presentation that fails verification", async () => {
        const getResponse = vi
            .fn()
            .mockRejectedValue(new Error("Invalid nonce"));
        const { handle, authSessionRepository, sessionStore, events } =
            interactiveAuthorization(presentationStep, {
                sessionStore: {
                    getForTenant: presentation(
                        { status: "fetched" },
                        { status: "failed" },
                    ),
                },
                oid4vpService: { getResponse },
            });

        await expect(
            handle(presentationResponse('{"response":"jwe"}')),
        ).resolves.toEqual({
            error: "access_denied",
            error_description: "The presentation could not be verified",
        });
        expect(getResponse).toHaveBeenCalledWith(
            { response: "jwe" },
            "wallet-nonce",
        );
        expect(authSessionRepository.update).not.toHaveBeenCalled();
        expect(sessionStore.updateIfUnconsumed).not.toHaveBeenCalled();
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                type: "presentation.verified",
                outcome: "failure",
                reason: "The presentation could not be verified",
                diagnosis: "Invalid nonce",
            }),
        );
    });

    it("takes the diagnosis of a wallet's error response from the presentation session", async () => {
        const { handle, events } = interactiveAuthorization(presentationStep, {
            sessionStore: {
                getForTenant: presentation(
                    { status: "fetched" },
                    {
                        status: "failed",
                        errorReason: "access_denied: declined",
                    },
                ),
            },
            oid4vpService: { getResponse: vi.fn().mockResolvedValue({}) },
        });

        await expect(
            handle(presentationResponse('{"error":"access_denied"}')),
        ).resolves.toMatchObject({ error: "access_denied" });
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                type: "presentation.verified",
                outcome: "failure",
                reason: "The presentation could not be verified",
                diagnosis: "access_denied: declined",
            }),
        );
    });

    it("completes the step with a verified presentation and forwards its credentials", async () => {
        const credentials = [{ id: "pid", values: [{ given_name: "Erika" }] }];
        const getResponse = vi.fn().mockResolvedValue({});
        const { handle, sessionStore } = interactiveAuthorization(
            presentationStep,
            {
                sessionStore: {
                    getForTenant: presentation(
                        { status: "fetched" },
                        { status: "completed", credentials },
                        { status: "completed", credentials },
                    ),
                },
                oid4vpService: { getResponse },
            },
        );

        await expect(
            handle(presentationResponse('{"response":"jwe","extra":1}')),
        ).resolves.toMatchObject({ status: "ok", code: expect.any(String) });
        expect(getResponse).toHaveBeenCalledWith(
            { response: "jwe" },
            "wallet-nonce",
        );
        expect(sessionStore.updateIfUnconsumed).toHaveBeenCalledWith(
            "tenant-1",
            "offer-1",
            expect.objectContaining({
                credentials,
                authorization_code: expect.any(String),
            }),
        );
    });

    it("keeps the credentials of an offer that was redeemed during the step", async () => {
        const { handle, authSessionRepository } = interactiveAuthorization(
            presentationStep,
            {
                sessionStore: {
                    getForTenant: presentation(
                        { status: "completed" },
                        { status: "completed", credentials: [{ id: "pid" }] },
                        { status: "completed", credentials: [{ id: "pid" }] },
                        { status: "active", consumed: true },
                    ),
                    updateIfUnconsumed: vi.fn().mockResolvedValue(false),
                },
            },
        );

        await expect(
            handle(presentationResponse('{"response":"jwe"}')),
        ).resolves.toEqual({
            error: "invalid_request",
            error_description: "The credential offer has already been used",
        });
        expect(authSessionRepository.update).not.toHaveBeenCalledWith(
            "id-1",
            expect.objectContaining({ status: "code_issued" }),
        );
    });

    /** The second of two presentation steps, the first of which is done. */
    const lastStep = (secondConfigId: string) => ({
        ...presentationStep,
        currentStepIndex: 1,
        presentationSessionId: "presentation-2",
        iaeActions: JSON.stringify(
            ["pid", secondConfigId].map((presentationConfigId) => ({
                type: "openid4vp_presentation",
                presentationConfigId,
            })),
        ),
        completedStepsData: JSON.stringify([
            {
                stepIndex: 0,
                type: "openid4vp_presentation",
                presentationSessionId: "presentation-1",
                presentationConfigId: "pid",
            },
        ]),
    });

    it.each([
        ["address", ["pid", "address"]],
        ["pid", ["pid"]],
    ])(
        "stores all presentations and the credentials of the last one (%s) with the code",
        async (secondConfigId, completedPresentationConfigIds) => {
            const getForTenant = vi.fn(async (_tenant: string, id: string) => ({
                id,
                status: "completed",
                credentials: [{ id }],
            }));
            const { handle, sessionStore } = interactiveAuthorization(
                lastStep(secondConfigId),
                { sessionStore: { getForTenant } },
            );

            await expect(
                handle(presentationResponse('{"response":"jwe"}')),
            ).resolves.toMatchObject({ status: "ok" });
            expect(
                sessionStore.updateIfUnconsumed,
            ).toHaveBeenCalledExactlyOnceWith(
                "tenant-1",
                "offer-1",
                expect.objectContaining({
                    credentials: [{ id: "presentation-2" }],
                    completedPresentationConfigIds,
                }),
            );
        },
    );

    it("issues no code once the presentation was deleted", async () => {
        const { handle, sessionStore } = interactiveAuthorization(
            presentationStep,
            {
                sessionStore: {
                    getForTenant: presentation(
                        { status: "completed" },
                        { status: "completed" },
                        new SessionNotFound(),
                    ),
                },
            },
        );

        await expect(
            handle(presentationResponse('{"response":"jwe"}')),
        ).resolves.toMatchObject({ error: "invalid_request" });
        expect(sessionStore.updateIfUnconsumed).not.toHaveBeenCalled();
    });

    it("accepts a presentation the wallet already posted to the response_uri", async () => {
        const getResponse = vi.fn();
        const { handle } = interactiveAuthorization(presentationStep, {
            sessionStore: {
                getForTenant: presentation(
                    { status: "completed" },
                    { status: "completed" },
                    { status: "completed" },
                ),
            },
            oid4vpService: { getResponse },
        });

        await expect(
            handle(presentationResponse('{"response":"jwe"}')),
        ).resolves.toMatchObject({ status: "ok" });
        expect(getResponse).not.toHaveBeenCalled();
    });
});

describe("InteractiveAuthorizationService redirect_to_web step", () => {
    const pkceRequest = {
        ...initialRequest,
        code_challenge: CODE_CHALLENGE,
        code_challenge_method: "S256",
    } as InteractiveAuthorizationRequestDto;

    it("stores the request_uri before returning it", async () => {
        const { handle, authSessionRepository } = interactiveAuthorization();
        let storeRequestUri!: () => void;
        authSessionRepository.updateForTenant.mockReturnValue(
            new Promise((resolve) => {
                storeRequestUri = () => resolve(true);
            }),
        );

        let returned = false;
        const pending = handle(pkceRequest).then((response) => {
            returned = true;
            return response;
        });
        await vi.waitFor(() =>
            expect(authSessionRepository.updateForTenant).toHaveBeenCalled(),
        );
        expect(returned).toBe(false);

        storeRequestUri();
        const response = await pending;
        const [, , update] =
            authSessionRepository.updateForTenant.mock.calls[0];
        expect(response).toMatchObject({ request_uri: update.requestUri });
    });

    it("returns a server_error instead of a request_uri that was not stored", async () => {
        const { handle, authSessionRepository } = interactiveAuthorization();
        const failure = new Error("connect ECONNREFUSED 10.0.0.5:5432");
        authSessionRepository.updateForTenant.mockRejectedValue(failure);
        const logged = vi
            .spyOn(Logger.prototype, "error")
            .mockImplementation(() => undefined);

        try {
            // The reason is for the log only.
            await expect(handle(pkceRequest)).resolves.toEqual({
                error: "server_error",
                error_description:
                    "The interactive authorization request failed",
            });
            expect(logged).toHaveBeenCalledWith(
                "The interactive authorization request failed",
                failure,
            );
        } finally {
            logged.mockRestore();
        }
    });

    it("fails a configured redirect_to_web action whose request_uri cannot be stored", async () => {
        const getCredentialConfig = vi.fn().mockResolvedValue({
            iaeActions: [
                { type: "redirect_to_web", url: "https://login.example" },
            ],
        });
        const { handle, authSessionRepository } = interactiveAuthorization(
            undefined,
            { credentialsService: { getCredentialConfig } },
        );
        authSessionRepository.updateForTenant.mockRejectedValue(
            new Error("database unavailable"),
        );

        const response = await handle({
            ...pkceRequest,
            authorization_details: [
                {
                    type: "openid_credential",
                    credential_configuration_id: "pid",
                },
            ],
        } as InteractiveAuthorizationRequestDto);

        expect(getCredentialConfig).toHaveBeenCalledWith("pid", "tenant-1");
        expect(response).toMatchObject({ error: "server_error" });
        expect(response).not.toHaveProperty("request_uri");
    });

    it("returns no request_uri when the auth session is gone", async () => {
        const { handle, authSessionRepository } = interactiveAuthorization();
        authSessionRepository.updateForTenant.mockResolvedValue(false);

        const response = await handle(pkceRequest);

        expect(response).toEqual({
            error: "invalid_request",
            error_description: "Invalid or expired auth_session",
        });
    });
});

describe("InteractiveAuthorizationService completeWebAuthorization", () => {
    it("completes the redirect_to_web step of an unexpired auth session", async () => {
        const { service, authSessionRepository } = interactiveAuthorization({
            status: "pending",
        });

        await expect(
            service.completeWebAuthorization("auth-session", "tenant-1", null),
        ).resolves.toBe(true);
        expect(authSessionRepository.updateForTenant).toHaveBeenCalledWith(
            "tenant-1",
            "auth-session",
            { status: "web_auth_completed" },
        );
    });

    it.each([
        [
            "an openid4vp_presentation step",
            { interactionTypesSupported: "openid4vp_presentation" },
        ],
        ["an expired auth session", { expiresAt: new Date(Date.now() - 1) }],
    ])("does not complete %s", async (_, storedSession) => {
        const { service, authSessionRepository } = interactiveAuthorization({
            status: "pending",
            ...storedSession,
        });

        await expect(
            service.completeWebAuthorization("auth-session", "tenant-1", null),
        ).resolves.toBe(false);
        expect(authSessionRepository.updateForTenant).not.toHaveBeenCalled();
    });

    const granting = (...ids: string[]) =>
        JSON.stringify(
            ids.map((id) => ({
                type: "openid_credential",
                credential_configuration_id: id,
                granted_by: "scope",
            })),
        );

    it.each([
        [
            "every granted configuration is allowed",
            ["a", "b"],
            ["a", "b"],
            true,
        ],
        ["one granted configuration is not allowed", ["a", "b"], ["a"], false],
        ["no configuration is allowed", ["a"], [], false],
        ["the auth session grants none", [], ["a"], false],
        ["the caller has no limit", ["a"], undefined, true],
    ])("when %s", async (_, granted, allowed, completed) => {
        const { service, authSessionRepository } = interactiveAuthorization({
            status: "pending",
            authorizationDetails: granted.length
                ? granting(...granted)
                : undefined,
        });

        await expect(
            service.completeWebAuthorization(
                "auth-session",
                "tenant-1",
                allowed,
            ),
        ).resolves.toBe(completed);
        expect(authSessionRepository.updateForTenant).toHaveBeenCalledTimes(
            completed ? 1 : 0,
        );
    });

    it("does not complete an unknown auth session", async () => {
        const { service } = interactiveAuthorization();

        await expect(
            service.completeWebAuthorization("auth-session", "tenant-1", null),
        ).resolves.toBe(false);
    });
});

describe("InteractiveAuthorizationService steps of several configurations", () => {
    const presentationAction = {
        type: "openid4vp_presentation",
        presentationConfigId: "kyc",
        label: "KYC",
    };
    /** Offer with A (no actions) and B (a presentation action). */
    const configs: Record<
        string,
        { iaeActions?: unknown[]; disabled?: boolean }
    > = {
        A: {},
        B: { iaeActions: [presentationAction] },
        Z: {},
        off: { disabled: true },
    };

    function withOffer(offerIds = ["A", "B"]) {
        const createRequest = vi.fn().mockResolvedValue({ uri: "request" });
        const getPresentationConfigs = vi
            .fn()
            .mockResolvedValue([{ id: "default-presentation" }]);
        const context = interactiveAuthorization(undefined, {
            sessionStore: {
                getIssuanceForWalletReference: vi.fn().mockResolvedValue({
                    id: "offer-1",
                    status: "active",
                    expiresAt: new Date(Date.now() + 60_000),
                    credentialPayload: {
                        flow: "authorization_code",
                        credentialConfigurationIds: offerIds,
                    },
                }),
            },
            credentialsService: {
                getCredentialConfig: vi.fn((id: string) =>
                    Promise.resolve(configs[id] ?? null),
                ),
            },
            unknownConfigurations: {
                boundAmong: vi.fn(async () => []),
                unknownAmong: vi.fn(async (_tenant: string, ids: string[]) =>
                    ids.filter((id) => !configs[id] || configs[id].disabled),
                ),
                scopes: vi.fn(async () =>
                    ["A", "B", "Z"].map((id) => ({
                        id,
                        scope: id.toLowerCase(),
                    })),
                ),
            },
            createSession: { execute: vi.fn().mockResolvedValue(undefined) },
            oid4vpService: { createRequest },
            presentationConfigService: { getPresentationConfigs },
        });
        return { ...context, createRequest, getPresentationConfigs };
    }

    const start = (
        handle: ReturnType<typeof withOffer>["handle"],
        authorizationDetails: string[] | undefined,
        interactionTypes = "redirect_to_web",
        scope?: string,
    ) =>
        handle({
            scope,
            ...initialRequest,
            interaction_types_supported: interactionTypes,
            issuer_state: "wallet-reference",
            code_challenge: CODE_CHALLENGE,
            code_challenge_method: "S256",
            ...(authorizationDetails && {
                authorization_details: JSON.stringify(
                    authorizationDetails.map((id) => ({
                        type: "openid_credential",
                        credential_configuration_id: id,
                    })),
                ),
            }),
        } as InteractiveAuthorizationRequestDto);

    it.each([[["A", "B"]], [["B", "A"]], [undefined]])(
        "requires the steps of B for authorization_details %j",
        async (authorizationDetails) => {
            const { handle, authSessionRepository, createRequest } =
                withOffer();

            // The generic web step of A does not count for B.
            await expect(
                start(handle, authorizationDetails),
            ).resolves.toMatchObject({
                error: "invalid_request",
                error_description:
                    "Wallet does not support openid4vp_presentation interaction type",
            });

            await expect(
                start(
                    handle,
                    authorizationDetails,
                    "openid4vp_presentation,redirect_to_web",
                ),
            ).resolves.toMatchObject({
                status: "require_interaction",
                type: "openid4vp_presentation",
            });
            expect(createRequest).toHaveBeenCalledWith(
                "kyc",
                expect.anything(),
                "tenant-1",
                false,
                "https://issuer.example",
            );
            expect(authSessionRepository.create).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    iaeActions: JSON.stringify([presentationAction]),
                }),
            );
        },
    );

    it("limits the steps and the grant to the requested scope", async () => {
        const { handle, authSessionRepository } = withOffer();
        const byScope = (scope: string) =>
            start(handle, undefined, "redirect_to_web", scope);

        // A has no actions, so the step of B is not required.
        await expect(byScope("openid a")).resolves.toMatchObject({
            type: "redirect_to_web",
        });
        const session = authSessionRepository.create.mock.calls.at(-1)?.[0];
        expect(session.scope).toBe("a");
        expect(JSON.parse(session.authorizationDetails)).toEqual([
            {
                type: "openid_credential",
                credential_configuration_id: "A",
                granted_by: "scope",
            },
        ]);

        await expect(byScope("b")).resolves.toMatchObject({
            error: "invalid_request",
        });
        authSessionRepository.create.mockClear();
        // Z exists, but the offer does not contain it.
        await expect(byScope("z")).resolves.toMatchObject({
            error: "invalid_scope",
        });
        expect(authSessionRepository.create).not.toHaveBeenCalled();
    });

    it.each([[["Z"]], [["A", "Z"]]])(
        "refuses authorization_details %j naming a configuration outside the offer",
        async (authorizationDetails) => {
            const { handle, authSessionRepository } = withOffer();

            await expect(start(handle, authorizationDetails)).resolves.toEqual({
                error: "invalid_authorization_details",
                error_description:
                    "authorization_details names a credential configuration that is not in the credential offer: Z",
            });
            expect(authSessionRepository.create).not.toHaveBeenCalled();
        },
    );

    it("lets a request for A alone take the generic step and binds only A", async () => {
        const { handle, authSessionRepository } = withOffer();

        await expect(start(handle, ["A"])).resolves.toMatchObject({
            status: "require_interaction",
            type: "redirect_to_web",
        });
        expect(authSessionRepository.create).toHaveBeenCalledWith(
            expect.objectContaining({
                iaeActions: undefined,
                authorizationDetails: JSON.stringify([
                    {
                        type: "openid_credential",
                        credential_configuration_id: "A",
                    },
                ]),
            }),
        );
    });

    it("refuses an unknown credential configuration the wallet names", async () => {
        const { handle, authSessionRepository } = withOffer(["A", "gone"]);

        await expect(start(handle, ["gone"])).resolves.toEqual({
            error: "invalid_authorization_details",
            error_description: "Unknown credential configuration: gone",
        });
        expect(authSessionRepository.create).not.toHaveBeenCalled();
    });

    it("refuses a disabled credential configuration the wallet names", async () => {
        const { handle, authSessionRepository } = withOffer(["A", "off"]);

        await expect(start(handle, ["off"])).resolves.toEqual({
            error: "invalid_authorization_details",
            error_description: "Unknown credential configuration: off",
        });
        expect(authSessionRepository.create).not.toHaveBeenCalled();
    });

    it("refuses authorization_details that are not JSON", async () => {
        const { handle, authSessionRepository } = withOffer();

        await expect(
            handle({
                ...initialRequest,
                issuer_state: "wallet-reference",
                code_challenge: CODE_CHALLENGE,
                code_challenge_method: "S256",
                authorization_details: "not json",
            } as InteractiveAuthorizationRequestDto),
        ).resolves.toEqual({
            error: "invalid_authorization_details",
            error_description: "authorization_details must be a JSON array",
        });
        expect(authSessionRepository.create).not.toHaveBeenCalled();
    });

    it("gives a deleted configuration of the offer no steps", async () => {
        const { handle } = withOffer(["A", "gone"]);

        await expect(start(handle, undefined)).resolves.toMatchObject({
            status: "require_interaction",
            type: "redirect_to_web",
        });
    });

    it("refuses authorization_details entries of another type", async () => {
        const { handle, authSessionRepository } = withOffer();

        await expect(
            handle({
                ...initialRequest,
                issuer_state: "wallet-reference",
                code_challenge: CODE_CHALLENGE,
                code_challenge_method: "S256",
                authorization_details: JSON.stringify([{ type: "other" }]),
            } as InteractiveAuthorizationRequestDto),
        ).resolves.toMatchObject({ error: "invalid_authorization_details" });
        expect(authSessionRepository.create).not.toHaveBeenCalled();
    });

    it("binds entries without the further members the wallet sent", async () => {
        const { handle, authSessionRepository } = withOffer();

        await handle({
            ...initialRequest,
            interaction_types_supported: "openid4vp_presentation",
            code_challenge: CODE_CHALLENGE,
            code_challenge_method: "S256",
            authorization_details: [
                {
                    type: "openid_credential",
                    credential_configuration_id: "B",
                    claims: [{ path: ["given_name"] }],
                },
            ],
        } as InteractiveAuthorizationRequestDto);

        expect(authSessionRepository.create).toHaveBeenCalledWith(
            expect.objectContaining({
                authorizationDetails: JSON.stringify([
                    {
                        type: "openid_credential",
                        credential_configuration_id: "B",
                    },
                ]),
            }),
        );
    });

    it("combines the steps of the requested configurations without an offer", async () => {
        const { handle, authSessionRepository } = withOffer();

        await expect(
            handle({
                ...initialRequest,
                interaction_types_supported: "openid4vp_presentation",
                code_challenge: CODE_CHALLENGE,
                code_challenge_method: "S256",
                authorization_details: JSON.stringify([
                    {
                        type: "openid_credential",
                        credential_configuration_id: "A",
                    },
                    {
                        type: "openid_credential",
                        credential_configuration_id: "B",
                    },
                ]),
            } as InteractiveAuthorizationRequestDto),
        ).resolves.toMatchObject({ type: "openid4vp_presentation" });
        expect(authSessionRepository.create).toHaveBeenCalledWith(
            expect.objectContaining({
                iaeActions: JSON.stringify([presentationAction]),
            }),
        );
    });

    it("hands the granted scope and configurations to the token endpoint", async () => {
        const bound = [
            { type: "openid_credential", credential_configuration_id: "A" },
        ];
        const { handle, sessionStore } = interactiveAuthorization({
            codeChallenge: CODE_CHALLENGE,
            codeChallengeMethod: "S256",
            issuerState: "offer-1",
            scope: "a",
            authorizationDetails: JSON.stringify(bound),
        });

        await handle({
            auth_session: "auth-session",
            code_verifier: CODE_VERIFIER,
        } as InteractiveAuthorizationRequestDto);

        expect(sessionStore.updateIfUnconsumed).toHaveBeenCalledWith(
            "tenant-1",
            "offer-1",
            expect.objectContaining({
                auth_queries: {
                    scope: "a",
                    code_challenge: CODE_CHALLENGE,
                    code_challenge_method: "S256",
                    authorization_details: bound,
                },
            }),
        );
    });
});

describe("InteractiveAuthorizationService combined steps", () => {
    const presentationAction = {
        type: "openid4vp_presentation",
        presentationConfigId: "kyc",
    };
    const webAction = {
        type: "redirect_to_web",
        url: "https://issuer.example/register",
    };

    it("runs the step of the next configuration before issuing a code", async () => {
        const { handle, authSessionRepository, service } =
            interactiveAuthorization({
                interactionTypesSupported:
                    "openid4vp_presentation,redirect_to_web",
                status: "pending",
                codeChallenge: CODE_CHALLENGE,
                codeChallengeMethod: "S256",
                issuerState: "offer-1",
                presentationSessionId: "presentation-1",
                iaeActions: JSON.stringify([presentationAction, webAction]),
            });
        // The presentation itself is verified elsewhere; this test is about
        // what comes after it.
        const internals = service as unknown as Record<string, unknown>;
        internals.handleOpenid4vpResponse = vi
            .fn()
            .mockResolvedValue({ success: true });

        const response = await handle({
            auth_session: "auth-session",
            openid4vp_response: JSON.stringify({ response: "jwe" }),
        } as InteractiveAuthorizationRequestDto);

        expect(response).toMatchObject({
            status: "require_interaction",
            type: "redirect_to_web",
        });
        expect(response).not.toHaveProperty("code");
        expect(authSessionRepository.update).toHaveBeenCalledWith(
            "id-1",
            expect.objectContaining({ currentStepIndex: 1 }),
        );
    });
});
