import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionOfferRequest } from "../../../../session/domain/session-data.js";
import { CredentialConfigurationDisabled } from "../../../configuration/credentials/domain/credential-configuration.js";
import { hashAuthorizationCode } from "../authorization/domain/token-grant-rules.js";
import { CreateCredentialOffer } from "./create-credential-offer.js";

function fixture(offerLifetimeSeconds?: number | null) {
    const events: string[] = [];
    const execute = vi.fn().mockImplementation(async (input) => {
        events.push("create");
        return input;
    });
    const update = vi.fn().mockImplementation(async () => {
        events.push("update");
    });
    const selectAuthorizationServer = {
        execute: vi.fn().mockResolvedValue({
            issuer: "https://as.example",
            sessionServerId: "selected",
            nameInOffer: true,
        }),
    };
    const protocol = {
        validateClaims: vi.fn().mockImplementation(async () => {
            events.push("validate");
        }),
        encode: vi.fn().mockImplementation(async () => {
            events.push("encode");
            return {
                object: {
                    credential_issuer: "https://issuer.example",
                    credential_configuration_ids: ["pid"],
                },
                uri: "openid-credential-offer://offer",
            };
        }),
    };
    const issuanceConfigs = {
        getForTenant: vi.fn().mockResolvedValue({ offerLifetimeSeconds }),
    };
    const credentialLifetimes = {
        execute: vi
            .fn()
            .mockImplementation(
                async (_tenantId: string, lifetimes?: Record<string, number>) =>
                    lifetimes,
            ),
    };
    const credentialConfigVersions = {
        execute: vi
            .fn()
            .mockResolvedValue([
                { credentialConfigurationId: "pid", version: 3 },
            ]),
    };
    const ids = vi
        .fn()
        .mockReturnValueOnce("session")
        .mockReturnValueOnce("wallet-nonce")
        .mockReturnValueOnce("code");
    const mark = vi.fn(async () => {
        events.push("mark");
    });
    return {
        events,
        mark,
        execute,
        update,
        protocol,
        ids,
        issuanceConfigs,
        credentialLifetimes,
        credentialConfigVersions,
        selectAuthorizationServer,
        useCase: new CreateCredentialOffer(
            { execute },
            { updateForTenant: update },
            selectAuthorizationServer,
            protocol,
            ids,
            issuanceConfigs,
            { execute: vi.fn().mockResolvedValue([]) },
            credentialLifetimes,
            credentialConfigVersions,
            { claimForOffer: mark },
        ),
    };
}

describe("CreateCredentialOffer", () => {
    afterEach(() => {
        vi.useRealTimers();
    });
    const request: SessionOfferRequest = {
        response_type: "uri",
        flow: "pre_authorized_code",
        credentialConfigurationIds: ["pid"],
        credentialClaims: {
            pid: { type: "inline", claims: { name: "Alice" } },
        },
        tx_code: "1234",
    };
    const creator = {
        manages: [],
        actor: { type: "client" as const, id: "shop-backend" },
        requestId: "request-1",
    };
    it("keeps the webhook endpoint of the offer for issuance, for its creator, before the session is stored", async () => {
        const f = fixture();
        await f.useCase.execute(
            "tenant",
            { ...request, webhookEndpointId: "shop" },
            creator,
        );
        expect(f.mark).toHaveBeenCalledExactlyOnceWith(
            "tenant",
            "shop",
            creator,
        );
        expect(f.mark.mock.invocationCallOrder[0]).toBeLessThan(
            f.execute.mock.invocationCallOrder[0],
        );
        // The session names its creator for the four-eyes rule.
        expect(f.execute.mock.calls[0][0]).toMatchObject({
            createdBy: "client:shop-backend",
        });
    });
    it("stores no session for an offer that may not name its webhook endpoint", async () => {
        const f = fixture();
        f.mark.mockRejectedValue(new Error("kept for presentations"));
        await expect(
            f.useCase.execute(
                "tenant",
                { ...request, webhookEndpointId: "shop" },
                creator,
            ),
        ).rejects.toThrow("kept for presentations");
        expect(f.execute).not.toHaveBeenCalled();
    });
    it("keeps nothing without a webhook endpoint or for a refused offer", async () => {
        const f = fixture();
        await f.useCase.execute("tenant", request, creator);
        const refused = fixture();
        refused.credentialConfigVersions.execute.mockRejectedValue(
            new Error("disabled"),
        );
        await expect(
            refused.useCase.execute(
                "tenant",
                {
                    ...request,
                    webhookEndpointId: "shop",
                },
                creator,
            ),
        ).rejects.toThrow("disabled");
        expect(f.mark).not.toHaveBeenCalled();
        expect(refused.mark).not.toHaveBeenCalled();
    });
    it("validates before persistence and persists the encoded offer afterward", async () => {
        const f = fixture();
        await expect(
            f.useCase.execute("tenant", request, creator),
        ).resolves.toEqual({
            session: "session",
            uri: "openid-credential-offer://offer",
        });
        expect(f.events).toEqual(["validate", "create", "encode", "update"]);
        expect(f.execute).toHaveBeenCalledWith(
            expect.objectContaining({
                tenantId: "tenant",
                id: "session",
                walletNonce: "wallet-nonce",
                // The offer carries the code; the session only its hash.
                authorization_code: hashAuthorizationCode("code"),
                authorizationServerId: "selected",
            }),
        );
        expect(f.protocol.encode.mock.calls[0][2]).toMatchObject({
            "urn:ietf:params:oauth:grant-type:pre-authorized_code": {
                "pre-authorized_code": "code",
                tx_code: { length: 4, input_mode: "numeric" },
            },
        });
    });
    it("stores the offered configuration ids and the reference in plaintext", async () => {
        const f = fixture();
        await f.useCase.execute(
            "tenant",
            {
                ...request,
                credentialConfigurationIds: ["pid", "mdl"],
                credentialClaims: undefined,
                reference: "order-4711",
            },
            creator,
        );
        expect(f.execute).toHaveBeenCalledWith(
            expect.objectContaining({
                credentialConfigurationIds: ["pid", "mdl"],
                reference: "order-4711",
            }),
        );
    });
    it("records the checked credential lifetimes on the session", async () => {
        const f = fixture();
        await f.useCase.execute(
            "tenant",
            {
                ...request,
                credentialLifetimeSeconds: { pid: 3600 },
            },
            creator,
        );
        expect(f.credentialLifetimes.execute).toHaveBeenCalledWith("tenant", {
            pid: 3600,
        });
        expect(f.execute).toHaveBeenCalledWith(
            expect.objectContaining({ credentialLifetimes: { pid: 3600 } }),
        );
    });
    it("records no credential lifetimes when the offer sets none", async () => {
        const f = fixture();
        await f.useCase.execute("tenant", request, creator);
        expect(f.execute.mock.calls[0][0]).not.toHaveProperty(
            "credentialLifetimes",
        );
    });
    it("creates no session when a credential lifetime is refused", async () => {
        const f = fixture();
        f.credentialLifetimes.execute.mockRejectedValueOnce(
            new Error("too long"),
        );
        await expect(
            f.useCase.execute(
                "tenant",
                {
                    ...request,
                    credentialLifetimeSeconds: { pid: 10 },
                },
                creator,
            ),
        ).rejects.toThrow("too long");
        expect(f.execute).not.toHaveBeenCalled();
    });
    it("builds authorization-code offers without a pre-authorized code", async () => {
        const f = fixture();
        await f.useCase.execute(
            "tenant",
            {
                ...request,
                flow: "authorization_code",
                credentialClaims: {
                    pid: {
                        type: "attributeProvider",
                        attributeProviderId: "provider",
                    },
                },
            },
            creator,
        );
        expect(f.ids).toHaveBeenCalledTimes(2);
        expect(f.protocol.validateClaims).not.toHaveBeenCalled();
        expect(f.protocol.encode.mock.calls[0][2]).toEqual({
            authorization_code: {
                // The wallet reference, never the session ID.
                issuer_state: "wallet-nonce",
                authorization_server: "https://as.example",
            },
        });
    });
    it("leaves authorization_server out when the metadata lists one server", async () => {
        const f = fixture();
        f.selectAuthorizationServer.execute.mockResolvedValueOnce({
            issuer: "https://as.example",
            sessionServerId: "selected",
            nameInOffer: false,
        });
        await f.useCase.execute(
            "tenant",
            {
                ...request,
                flow: "authorization_code",
            },
            creator,
        );
        expect(f.protocol.encode.mock.calls[0][2]).toEqual({
            authorization_code: { issuer_state: "wallet-nonce" },
        });
        expect(f.execute).toHaveBeenCalledWith(
            expect.objectContaining({ authorizationServerId: "selected" }),
        );
    });
    it("does not persist after claim validation fails", async () => {
        const f = fixture();
        f.protocol.validateClaims.mockRejectedValue(
            new Error("invalid claims"),
        );
        await expect(
            f.useCase.execute("tenant", request, creator),
        ).rejects.toThrow("invalid claims");
        expect(f.execute).not.toHaveBeenCalled();
        expect(f.protocol.encode).not.toHaveBeenCalled();
    });
    it("preserves the created session after encoding fails without saving an offer", async () => {
        const f = fixture();
        f.protocol.encode.mockRejectedValue(new Error("invalid configuration"));
        await expect(
            f.useCase.execute("tenant", request, creator),
        ).rejects.toThrow("invalid configuration");
        expect(f.execute).toHaveBeenCalledOnce();
        expect(f.update).not.toHaveBeenCalled();
    });

    it("keeps offers without a configured or requested lifetime unbounded", async () => {
        const f = fixture();
        await f.useCase.execute("tenant", request, creator);
        expect(f.execute.mock.calls[0][0]).not.toHaveProperty("expiresAt");
    });
    it("expires the offer after the configured lifetime", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
        const f = fixture(600);
        await f.useCase.execute("tenant", request, creator);
        expect(f.issuanceConfigs.getForTenant).toHaveBeenCalledWith("tenant");
        expect(f.execute).toHaveBeenCalledWith(
            expect.objectContaining({
                expiresAt: new Date("2026-01-01T12:10:00Z"),
            }),
        );
    });
    it("lets the offer request override the configured lifetime", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
        const f = fixture(600);
        await f.useCase.execute(
            "tenant",
            {
                ...request,
                offerLifetimeSeconds: 30,
            },
            creator,
        );
        expect(f.issuanceConfigs.getForTenant).not.toHaveBeenCalled();
        expect(f.execute).toHaveBeenCalledWith(
            expect.objectContaining({
                expiresAt: new Date("2026-01-01T12:00:30Z"),
            }),
        );
    });
    it("records the issuance policies of the offered configurations on the session", async () => {
        const f = fixture();
        const policies = [
            {
                credentialConfigurationId: "pid",
                policyId: "qeaa",
                version: 1,
                oid: "1.2.3",
            },
        ];
        const execute = vi.fn().mockResolvedValue(policies);
        const record = vi.fn();
        const useCase = new CreateCredentialOffer(
            { execute: f.execute },
            { updateForTenant: f.update },
            {
                execute: vi.fn().mockResolvedValue({
                    issuer: "https://as.example",
                    sessionServerId: "selected",
                    nameInOffer: true,
                }),
            },
            f.protocol,
            f.ids,
            f.issuanceConfigs,
            { execute },
            { execute: vi.fn().mockResolvedValue(undefined) },
            f.credentialConfigVersions,
            { claimForOffer: vi.fn() },
            {
                record,
                recordQuietly: vi.fn(),
                keyedDigest: vi.fn(),
            } as never,
        );
        await useCase.execute("tenant", request, creator);
        expect(execute).toHaveBeenCalledWith("tenant", ["pid"], true);
        expect(f.execute).toHaveBeenCalledWith(
            expect.objectContaining({ issuancePolicies: policies }),
        );
        // The event register names policy and version per configuration.
        expect(record).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "offer.created",
                details: expect.objectContaining({
                    issuancePolicies: [
                        {
                            credentialConfigurationId: "pid",
                            policyId: "qeaa",
                            version: 1,
                        },
                    ],
                }),
            }),
        );
    });
    it("names the offer's credential lifetimes in the offer.created event", async () => {
        const f = fixture();
        const record = vi.fn();
        const useCase = new CreateCredentialOffer(
            { execute: f.execute },
            { updateForTenant: f.update },
            {
                execute: vi.fn().mockResolvedValue({
                    issuer: "https://as.example",
                    sessionServerId: "selected",
                    nameInOffer: true,
                }),
            },
            f.protocol,
            f.ids,
            f.issuanceConfigs,
            { execute: vi.fn().mockResolvedValue([]) },
            f.credentialLifetimes,
            f.credentialConfigVersions,
            { claimForOffer: vi.fn() },
            { record, recordQuietly: vi.fn(), keyedDigest: vi.fn() } as never,
        );
        await useCase.execute(
            "tenant",
            {
                ...request,
                credentialLifetimeSeconds: { pid: 3600 },
            },
            creator,
        );
        expect(record.mock.calls[0][0].details).toMatchObject({
            credentialLifetimeSeconds: { pid: 3600 },
        });

        const without = fixture();
        const plain = vi.fn();
        await new CreateCredentialOffer(
            { execute: without.execute },
            { updateForTenant: without.update },
            {
                execute: vi.fn().mockResolvedValue({
                    issuer: "https://as.example",
                    sessionServerId: "selected",
                    nameInOffer: true,
                }),
            },
            without.protocol,
            without.ids,
            without.issuanceConfigs,
            { execute: vi.fn().mockResolvedValue([]) },
            without.credentialLifetimes,
            without.credentialConfigVersions,
            { claimForOffer: vi.fn() },
            {
                record: plain,
                recordQuietly: vi.fn(),
                keyedDigest: vi.fn(),
            } as never,
        ).execute("tenant", request, creator);
        expect(plain.mock.calls[0][0].details).not.toHaveProperty(
            "credentialLifetimeSeconds",
        );
    });

    it("records the version of each offered configuration on the session and in offer.created", async () => {
        const f = fixture();
        const record = vi.fn();
        const useCase = new CreateCredentialOffer(
            { execute: f.execute },
            { updateForTenant: f.update },
            {
                execute: vi.fn().mockResolvedValue({
                    issuer: "https://as.example",
                    sessionServerId: "selected",
                    nameInOffer: true,
                }),
            },
            f.protocol,
            f.ids,
            f.issuanceConfigs,
            { execute: vi.fn().mockResolvedValue([]) },
            f.credentialLifetimes,
            f.credentialConfigVersions,
            { claimForOffer: vi.fn() },
            {
                record,
                recordQuietly: vi.fn(),
                keyedDigest: vi.fn(),
            } as never,
        );
        await useCase.execute("tenant", request, creator);
        expect(f.credentialConfigVersions.execute).toHaveBeenCalledWith(
            "tenant",
            ["pid"],
        );
        expect(f.execute).toHaveBeenCalledWith(
            expect.objectContaining({
                credentialConfigVersions: [
                    { credentialConfigurationId: "pid", version: 3 },
                ],
            }),
        );
        expect(record).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "offer.created",
                details: expect.objectContaining({
                    credentialConfigVersions: [
                        { credentialConfigurationId: "pid", version: 3 },
                    ],
                }),
            }),
        );
    });

    it("refuses an offer of a disabled configuration before storing anything", async () => {
        const f = fixture();
        f.credentialConfigVersions.execute.mockRejectedValue(
            new CredentialConfigurationDisabled(["pid"]),
        );
        await expect(
            f.useCase.execute("tenant", request, creator),
        ).rejects.toThrow(
            "Credential configuration 'pid' is disabled and cannot be offered",
        );
        expect(f.execute).not.toHaveBeenCalled();
        expect(f.update).not.toHaveBeenCalled();
        expect(f.protocol.encode).not.toHaveBeenCalled();
    });
});
