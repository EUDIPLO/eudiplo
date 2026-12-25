import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../../session/domain/session-data.js";
import { ConfiguredCredentialClaimsProvider } from "./configured-credential-claims.provider.js";

describe("ConfiguredCredentialClaimsProvider", () => {
    const session = (credentialClaims?: Record<string, unknown>) =>
        ({
            id: "session-1",
            tenantId: "tenant-1",
            credentialPayload: { credentialClaims },
        }) as SessionData;

    it("returns inline claims without loading configuration or calling a webhook", async () => {
        const credentialConfigs = { findForTenant: vi.fn() };
        const attributeProviders = { findForTenant: vi.fn() };
        const fetchClaims = vi.fn();
        const provider = new ConfiguredCredentialClaimsProvider(
            credentialConfigs,
            attributeProviders,
            { fetchClaims },
        );

        await expect(
            provider.resolveClaims({
                credentialConfigurationId: "pid",
                session: session({
                    pid: { type: "inline", claims: { town: "Turin" } },
                }),
            }),
        ).resolves.toEqual({ deferred: false, claims: { town: "Turin" } });
        // Sealed claims keep the end of validity their source gave.
        await expect(
            provider.resolveClaims({
                credentialConfigurationId: "pid",
                session: session({
                    pid: {
                        type: "inline",
                        claims: { town: "Turin" },
                        validUntil: "2027-06-30T12:00:00.000Z",
                    },
                }),
            }),
        ).resolves.toMatchObject({
            validUntil: new Date("2027-06-30T12:00:00Z"),
        });
        expect(credentialConfigs.findForTenant).not.toHaveBeenCalled();
        expect(fetchClaims).not.toHaveBeenCalled();
    });

    it("uses the offer-time webhook and returns the remote result", async () => {
        const fetchClaims = vi
            .fn()
            .mockResolvedValue({ deferred: true, interval: 5 });
        const provider = new ConfiguredCredentialClaimsProvider(
            { findForTenant: vi.fn() },
            { findForTenant: vi.fn() },
            { fetchClaims },
        );
        const webhook = {
            url: "https://claims.example",
            auth: { type: "none" },
        };

        await expect(
            provider.resolveClaims({
                credentialConfigurationId: "pid",
                session: session({ pid: { type: "webhook", webhook } }),
            }),
        ).resolves.toEqual({ deferred: true, interval: 5 });
        expect(fetchClaims).toHaveBeenCalledWith(
            expect.objectContaining({ webhook, session: "session-1" }),
        );
    });

    it("requires a provider only when requested and preserves the existing error", async () => {
        const provider = new ConfiguredCredentialClaimsProvider(
            { findForTenant: vi.fn().mockResolvedValue({}) },
            { findForTenant: vi.fn() },
            { fetchClaims: vi.fn() },
        );

        await expect(
            provider.resolveClaims({
                credentialConfigurationId: "pid",
                session: session(),
                requireProvider: true,
            }),
        ).rejects.toMatchObject({
            name: "CredentialClaimsResolutionError",
            code: "provider_required",
        });
    });

    it("resolves the credential's configured attribute provider with tenant scope", async () => {
        const credentialConfigs = {
            findForTenant: vi
                .fn()
                .mockResolvedValue({ attributeProviderId: "claims-1" }),
        };
        const attributeProviders = {
            findForTenant: vi.fn().mockResolvedValue({
                tenantId: "tenant-1",
                url: "https://claims.example",
                auth: { type: "none" },
            }),
        };
        const fetchClaims = vi
            .fn()
            .mockResolvedValue({ deferred: false, claims: { town: "Turin" } });
        const provider = new ConfiguredCredentialClaimsProvider(
            credentialConfigs,
            attributeProviders,
            { fetchClaims },
        );
        const identity = {
            iss: "https://as.example",
            sub: "wallet-1",
            token_claims: { scope: "credential" },
        };

        await expect(
            provider.resolveClaims({
                credentialConfigurationId: "pid",
                session: session(),
                identity,
                credentials: [{ id: "presented" }],
            }),
        ).resolves.toEqual({ deferred: false, claims: { town: "Turin" } });
        expect(credentialConfigs.findForTenant).toHaveBeenCalledWith(
            "tenant-1",
            "pid",
        );
        expect(attributeProviders.findForTenant).toHaveBeenCalledWith(
            "tenant-1",
            "claims-1",
        );
        expect(fetchClaims).toHaveBeenCalledWith(
            expect.objectContaining({
                // Its API key may be a secret reference of this field.
                webhook: {
                    url: "https://claims.example",
                    auth: { type: "none" },
                    storedAs: {
                        kind: "AttributeProvider",
                        tenantId: "tenant-1",
                    },
                },
                identity,
                credentials: [{ id: "presented" }],
                credentialConfigurationId: "pid",
            }),
        );
    });

    it("reports missing credential configurations and attribute providers", async () => {
        const missingConfigProvider = new ConfiguredCredentialClaimsProvider(
            { findForTenant: vi.fn().mockResolvedValue(null) },
            { findForTenant: vi.fn() },
            { fetchClaims: vi.fn() },
        );
        await expect(
            missingConfigProvider.resolveClaims({
                credentialConfigurationId: "missing",
                session: session(),
            }),
        ).rejects.toMatchObject({
            name: "CredentialClaimsResolutionError",
            code: "credential_configuration_not_found",
            message: "Credential configuration 'missing' not found",
        });

        const missingProvider = new ConfiguredCredentialClaimsProvider(
            {
                findForTenant: vi.fn().mockResolvedValue({
                    attributeProviderId: "missing-provider",
                }),
            },
            { findForTenant: vi.fn().mockResolvedValue(null) },
            { fetchClaims: vi.fn() },
        );
        await expect(
            missingProvider.resolveClaims({
                credentialConfigurationId: "pid",
                session: session(),
            }),
        ).rejects.toMatchObject({
            name: "CredentialClaimsResolutionError",
            code: "attribute_provider_not_found",
            message: "Attribute provider 'missing-provider' not found",
        });
    });
    it("prefers an offer-time provider and propagates remote failures", async () => {
        const credentialConfigs = { findForTenant: vi.fn() };
        const attributeProviders = {
            findForTenant: vi.fn().mockResolvedValue({
                url: "https://claims.example",
                auth: { type: "none" },
            }),
        };
        const error = new Error("remote failure");
        const remote = { fetchClaims: vi.fn().mockRejectedValue(error) };
        const provider = new ConfiguredCredentialClaimsProvider(
            credentialConfigs,
            attributeProviders,
            remote,
        );
        await expect(
            provider.resolveClaims({
                credentialConfigurationId: "pid",
                session: session({
                    pid: {
                        type: "attributeProvider",
                        attributeProviderId: "offer-provider",
                    },
                }),
            }),
        ).rejects.toBe(error);
        expect(credentialConfigs.findForTenant).not.toHaveBeenCalled();
        expect(attributeProviders.findForTenant).toHaveBeenCalledWith(
            "tenant-1",
            "offer-provider",
        );
    });

    it("allows absent optional providers without remote delivery", async () => {
        const remote = { fetchClaims: vi.fn() };
        const provider = new ConfiguredCredentialClaimsProvider(
            { findForTenant: vi.fn().mockResolvedValue({}) },
            { findForTenant: vi.fn() },
            remote,
        );
        await expect(
            provider.resolveClaims({
                credentialConfigurationId: "pid",
                session: session(),
            }),
        ).resolves.toBeUndefined();
        expect(remote.fetchClaims).not.toHaveBeenCalled();
    });

    describe("a dynamic source that answers without claims", () => {
        const webhook = {
            url: "https://claims.example",
            auth: { type: "none" },
        };
        const sources: Array<[string, Record<string, unknown> | undefined]> = [
            ["an offer webhook", { pid: { type: "webhook", webhook } }],
            [
                "an offer attribute provider",
                {
                    pid: {
                        type: "attributeProvider",
                        attributeProviderId: "offer-provider",
                    },
                },
            ],
            ["the configuration's attribute provider", undefined],
        ];

        function setup(answer: unknown) {
            const fetchClaims = vi.fn().mockResolvedValue(answer);
            const provider = new ConfiguredCredentialClaimsProvider(
                {
                    findForTenant: vi
                        .fn()
                        .mockResolvedValue({ attributeProviderId: "claims-1" }),
                },
                { findForTenant: vi.fn().mockResolvedValue(webhook) },
                { fetchClaims },
            );
            return { provider, fetchClaims };
        }

        it.each(sources)(
            "fails the request for %s instead of using the static defaults",
            async (_source, credentialClaims) => {
                const test = setup({ deferred: false, claims: undefined });
                await expect(
                    test.provider.resolveClaims({
                        credentialConfigurationId: "pid",
                        session: session(credentialClaims),
                    }),
                ).rejects.toMatchObject({
                    name: "CredentialClaimsResolutionError",
                    code: "claims_missing",
                    message:
                        "The claim source returned no claims for credential configuration 'pid'",
                });
                expect(test.fetchClaims).toHaveBeenCalledOnce();
            },
        );

        it.each([null, "Max", ["Max"]])(
            "treats %j under the configuration ID as no claims",
            async (claims) => {
                const test = setup({ deferred: false, claims });
                await expect(
                    test.provider.resolveClaims({
                        credentialConfigurationId: "pid",
                        session: session(),
                    }),
                ).rejects.toMatchObject({ code: "claims_missing" });
            },
        );

        it("fails for tokens of an external authorization server too", async () => {
            const test = setup({ deferred: false, claims: undefined });
            await expect(
                test.provider.resolveClaims({
                    credentialConfigurationId: "pid",
                    session: session(),
                    requireProvider: true,
                }),
            ).rejects.toMatchObject({ code: "claims_missing" });
        });

        it.each([
            { deferred: false, claims: { name: "Max" } },
            { deferred: true, interval: 5 },
        ])("refuses an answer for another session (%j)", async (answer) => {
            const test = setup({ ...answer, remote: true, session: "other" });
            await expect(
                test.provider.resolveClaims({
                    credentialConfigurationId: "pid",
                    session: session(),
                }),
            ).rejects.toMatchObject({
                name: "SubjectBindingSessionMismatch",
                message: "The claim source answer is for another session",
            });
        });

        it("accepts an answer that names the session", async () => {
            const answer = {
                deferred: false,
                claims: { name: "Max" },
                remote: true,
                session: session().id,
            };
            const test = setup(answer);
            await expect(
                test.provider.resolveClaims({
                    credentialConfigurationId: "pid",
                    session: session(),
                }),
            ).resolves.toEqual(answer);
        });

        it("keeps a deferred answer deferred", async () => {
            const test = setup({ deferred: true, interval: 5 });
            await expect(
                test.provider.resolveClaims({
                    credentialConfigurationId: "pid",
                    session: session(),
                }),
            ).resolves.toEqual({ deferred: true, interval: 5 });
        });
    });

    describe("claim source rules", () => {
        const claimSources = {
            claims: [
                {
                    path: ["address"],
                    sources: [{ type: "attributeProvider", id: "cases" }],
                },
            ],
        };

        it("refuses rules it cannot resolve instead of falling back to one source", async () => {
            const fetchClaims = vi.fn();
            const provider = new ConfiguredCredentialClaimsProvider(
                {
                    findForTenant: vi
                        .fn()
                        .mockResolvedValue({ claimSources, fields: [] }),
                },
                { findForTenant: vi.fn() },
                { fetchClaims },
            );
            await expect(
                provider.resolveClaims({
                    credentialConfigurationId: "pid",
                    session: session(),
                    credentials: [{ id: "pid" }],
                }),
            ).rejects.toMatchObject({ code: "claims_unavailable" });
            expect(fetchClaims).not.toHaveBeenCalled();
        });

        it("resolves a configuration with rules through them, over the default values", async () => {
            const execute = vi
                .fn()
                .mockResolvedValue({ deferred: false, claims: {} });
            const fetchClaims = vi.fn();
            const provider = new ConfiguredCredentialClaimsProvider(
                {
                    findForTenant: vi.fn().mockResolvedValue({
                        claimSources,
                        fields: [
                            {
                                path: ["category"],
                                type: "string",
                                defaultValue: "qualified",
                            },
                        ],
                    }),
                },
                { findForTenant: vi.fn() },
                { fetchClaims },
                { execute },
            );
            await provider.resolveClaims({
                credentialConfigurationId: "pid",
                session: session(),
                credentials: [{ id: "pid" }],
            });
            expect(execute).toHaveBeenCalledWith(
                expect.objectContaining({
                    credentialConfigurationId: "pid",
                    rules: claimSources,
                    defaults: { category: "qualified" },
                    credentials: [{ id: "pid" }],
                }),
            );
            expect(fetchClaims).not.toHaveBeenCalled();
        });

        it("lets claims of the offer replace the rules", async () => {
            const execute = vi.fn();
            const provider = new ConfiguredCredentialClaimsProvider(
                { findForTenant: vi.fn() },
                { findForTenant: vi.fn() },
                { fetchClaims: vi.fn() },
                { execute },
            );
            await expect(
                provider.resolveClaims({
                    credentialConfigurationId: "pid",
                    session: session({
                        pid: { type: "inline", claims: { a: 1 } },
                    }),
                }),
            ).resolves.toEqual({ deferred: false, claims: { a: 1 } });
            expect(execute).not.toHaveBeenCalled();
        });
    });

    describe("evidence of the single source", () => {
        const events = () => ({
            record: vi.fn().mockResolvedValue(undefined),
            recordQuietly: vi.fn().mockResolvedValue(undefined),
            keyedDigest: vi.fn().mockResolvedValue("hmac-sha-256:x"),
        });
        const config = {
            findForTenant: vi
                .fn()
                .mockResolvedValue({ attributeProviderId: "cases" }),
        };
        const providers = {
            findForTenant: vi.fn().mockResolvedValue({
                id: "cases",
                url: "https://cases.example",
                auth: { type: "none" },
            }),
        };

        it("records the call without claim values and returns the answer without its raw form", async () => {
            const recorder = events();
            const provider = new ConfiguredCredentialClaimsProvider(
                config,
                providers,
                {
                    fetchClaims: vi.fn().mockResolvedValue({
                        deferred: false,
                        remote: true,
                        claims: { name: "Max" },
                        raw: { pid: { name: "Max" } },
                    }),
                },
                undefined,
                recorder,
            );
            await expect(
                provider.resolveClaims({
                    credentialConfigurationId: "pid",
                    session: session(),
                }),
            ).resolves.toEqual({
                deferred: false,
                remote: true,
                claims: { name: "Max" },
            });
            expect(recorder.keyedDigest).toHaveBeenCalledWith("tenant-1", {
                pid: { name: "Max" },
            });
            const event = recorder.record.mock.calls[0][0];
            expect(event).toMatchObject({
                type: "claim_source.called",
                sessionId: "session-1",
                details: {
                    sourceType: "attributeProvider",
                    sourceId: "cases",
                    interface: "claims",
                    status: "answered",
                    claims: ["name"],
                    answerDigest: "hmac-sha-256:x",
                },
            });
            expect(JSON.stringify(event)).not.toContain("Max");
        });

        it("records a failed call quietly and rethrows its error", async () => {
            const recorder = events();
            const logger = { warn: vi.fn() };
            const error = new Error("Request to https://cases.example failed");
            const provider = new ConfiguredCredentialClaimsProvider(
                config,
                providers,
                { fetchClaims: vi.fn().mockRejectedValue(error) },
                undefined,
                recorder,
                logger,
            );
            const issuance = session();
            await expect(
                provider.resolveClaims({
                    credentialConfigurationId: "pid",
                    session: issuance,
                }),
            ).rejects.toBe(error);
            expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
                expect.stringMatching(
                    new RegExp(`sessionId=${issuance.id}, .*cases.example`),
                ),
            );
            expect(recorder.recordQuietly).toHaveBeenCalledWith(
                expect.objectContaining({
                    outcome: "failure",
                    reason: "The claim source call failed",
                    diagnosis: error.message,
                }),
            );
        });
    });
});
