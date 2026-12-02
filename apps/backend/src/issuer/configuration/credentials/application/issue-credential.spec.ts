import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../../session/domain/session-data.js";
import { InvalidCredentialClaims } from "../domain/credential-claims-validation.js";
import { CredentialIssuerFormatRegistry } from "./credential-issuer-format-registry.js";
import { IssueCredential, MissingIssuancePolicy } from "./issue-credential.js";

function fixture(source?: unknown) {
    const session = {
        id: "session",
        tenantId: "tenant",
        credentialPayload: {
            credentialClaims: source ? { pid: source } : undefined,
        },
    } as SessionData;
    const configuration = {
        id: "pid",
        tenantId: "tenant",
        config: { format: "test", display: [] },
        fields: [{ path: ["name"], type: "string", defaultValue: "static" }],
        attributeProviderId: "provider",
        version: 4,
    };
    const configs = {
        getForTenant: vi.fn().mockResolvedValue(configuration),
    };
    const federation = {
        entityIdForTenant: vi
            .fn()
            .mockResolvedValue("https://federation.example"),
        trustChainForTenant: vi.fn().mockResolvedValue(["ec", "ta"]),
    };
    const issue = vi.fn().mockResolvedValue("signed");
    const versions = { record: vi.fn() };
    const useCase = new IssueCredential(
        configs,
        federation,
        new CredentialIssuerFormatRegistry([{ format: "test", issue }]),
        { current: vi.fn().mockResolvedValue(null) },
        versions,
    );
    const command = {
        credentialConfigurationId: "pid",
        holderKey: { kty: "EC" },
        session,
        issuanceSetId: "set",
    };
    return {
        session,
        configuration,
        configs,
        federation,
        issue,
        versions,
        useCase,
        command,
    };
}

describe("IssueCredential", () => {
    it("records the version of the configuration it issued under on the session", async () => {
        const f = fixture();
        await f.useCase.execute({ ...f.command, preloadedClaims: {} });
        expect(f.versions.record).toHaveBeenCalledWith(f.session, "pid", 4);
    });

    it("issues a disabled configuration: existing sessions and deferred transactions complete", async () => {
        const f = fixture();
        f.configs.getForTenant.mockResolvedValue({
            ...f.configuration,
            disabled: true,
        });
        await expect(
            f.useCase.execute({ ...f.command, preloadedClaims: {} }),
        ).resolves.toBe("signed");
    });

    it("records no version when signing fails", async () => {
        const f = fixture();
        f.issue.mockRejectedValue(new Error("kms down"));
        await expect(
            f.useCase.execute({ ...f.command, preloadedClaims: {} }),
        ).rejects.toThrow("kms down");
        expect(f.versions.record).not.toHaveBeenCalled();
    });

    it("issues the resolved claims and dispatches a third format without HTTP", async () => {
        const f = fixture({ type: "inline", claims: { name: "inline" } });
        await expect(
            f.useCase.execute({
                ...f.command,
                preloadedClaims: { name: "resolved" },
            }),
        ).resolves.toBe("signed");
        expect(f.configs.getForTenant).toHaveBeenCalledWith("tenant", "pid");
        expect(f.issue).toHaveBeenCalledWith({
            credentialConfiguration: f.configuration,
            holderKey: f.command.holderKey,
            session: f.session,
            claims: { name: "resolved" },
            federationEntityId: "https://federation.example",
            federationTrustChain: expect.any(Function),
            issuanceSetId: "set",
        });
        await expect(
            f.issue.mock.calls[0][0].federationTrustChain(),
        ).resolves.toEqual(["ec", "ta"]);
        expect(f.federation.trustChainForTenant).toHaveBeenCalledWith("tenant");
    });

    // Claim sources are resolved before issuance (CredentialClaimsProvider);
    // without resolved claims no dynamic source applies.
    it("issues the static defaults without resolved claims", async () => {
        const f = fixture();
        f.federation.entityIdForTenant.mockRejectedValue(
            new Error("missing settings"),
        );
        await f.useCase.execute(f.command);
        expect(f.issue).toHaveBeenCalledWith(
            expect.objectContaining({
                claims: { name: "static" },
                federationEntityId: undefined,
            }),
        );
    });

    it("hands the offer's credential lifetime of the configuration to the format", async () => {
        const f = fixture();
        f.session.credentialLifetimes = { pid: 600, other: 60 };
        await f.useCase.execute(f.command);
        expect(f.issue).toHaveBeenCalledWith(
            expect.objectContaining({ offerLifetimeSeconds: 600 }),
        );
    });

    it("reads only an own credential lifetime of the configuration", async () => {
        const f = fixture();
        f.configuration.id = "constructor";
        f.session.credentialLifetimes = { other: 60 };
        await f.useCase.execute({
            ...f.command,
            credentialConfigurationId: "constructor",
        });
        expect(f.issue.mock.calls[0][0]).not.toHaveProperty(
            "offerLifetimeSeconds",
        );
    });

    it("propagates configuration failures without issuing", async () => {
        const f = fixture();
        const failure = new Error("storage failed");
        f.configs.getForTenant.mockRejectedValueOnce(failure);
        await expect(f.useCase.execute(f.command)).rejects.toBe(failure);
        expect(f.issue).not.toHaveBeenCalled();
    });

    it("rejects resolved claims that do not match the configuration before signing", async () => {
        const f = fixture();

        await expect(
            f.useCase.execute({
                ...f.command,
                preloadedClaims: { name: "remote", nickname: "x" },
            }),
        ).rejects.toBeInstanceOf(InvalidCredentialClaims);
        expect(f.issue).not.toHaveBeenCalled();
    });

    describe("issuance policy", () => {
        function withPolicy(policy: { oid: string } | null) {
            const f = fixture();
            Object.assign(f.configuration, { policyId: "qeaa" });
            const policies = {
                current: vi
                    .fn()
                    .mockResolvedValue(
                        policy && { id: "qeaa", version: 3, ...policy },
                    ),
            };
            const useCase = new IssueCredential(
                f.configs,
                f.federation,
                new CredentialIssuerFormatRegistry([
                    { format: "test", issue: f.issue },
                ]),
                policies,
            );
            return { ...f, useCase, policies };
        }

        it("hands the policy OID to the format after the claims were validated", async () => {
            const f = withPolicy({ oid: "1.2.3.4" });
            await f.useCase.execute({
                ...f.command,
                preloadedClaims: { name: "resolved" },
            });
            expect(f.policies.current).toHaveBeenCalledWith("tenant", "qeaa");
            // The claims stay as validated; the format adds the OID.
            expect(f.issue.mock.calls[0][0].claims).toEqual({
                name: "resolved",
            });
            expect(f.issue.mock.calls[0][0].issuancePolicy).toEqual({
                id: "qeaa",
                version: 3,
                oid: "1.2.3.4",
            });
        });

        it("uses the version the session recorded, also when the policy changed since", async () => {
            const f = withPolicy({ oid: "9.9.9" });
            f.session.issuancePolicies = [
                {
                    credentialConfigurationId: "pid",
                    policyId: "qeaa",
                    version: 2,
                    oid: "1.2.3.4",
                },
            ];
            await f.useCase.execute(f.command);
            expect(f.issue.mock.calls[0][0].issuancePolicy).toEqual({
                id: "qeaa",
                version: 2,
                oid: "1.2.3.4",
            });
        });

        it("refuses to issue when the referenced policy is gone, also when the session recorded it", async () => {
            const f = withPolicy(null);
            f.session.issuancePolicies = [
                {
                    credentialConfigurationId: "pid",
                    policyId: "qeaa",
                    version: 1,
                    oid: "1.2.3.4",
                },
            ];
            await expect(f.useCase.execute(f.command)).rejects.toBeInstanceOf(
                MissingIssuancePolicy,
            );
            expect(f.issue).not.toHaveBeenCalled();
        });

        it("adds no claim to a configuration without a policy", async () => {
            const f = fixture();
            await f.useCase.execute({
                ...f.command,
                preloadedClaims: { name: "resolved" },
            });
            expect(f.issue.mock.calls[0][0].claims).toEqual({
                name: "resolved",
            });
        });
    });
});
