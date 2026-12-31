import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { describe, expect, test, vi } from "vitest";
import { WalletUnitSourceService } from "../../wallet-unit-source/wallet-unit-source.service.js";
import type { CredentialConfigCreate } from "../dto/credential-config-create.dto.js";
import { CredentialConfigService } from "./credential-config.service.js";

const credentialConfig = {
    id: "pid",
    config: { format: "dc+sd-jwt", display: [] },
    fields: [],
} as unknown as CredentialConfigCreate;

function setup(
    stored: Record<string, unknown> = {},
    builtInRequiresWalletAttestation = false,
) {
    const repository = {
        getForTenant: vi.fn().mockResolvedValue({
            ...credentialConfig,
            tenantId: "tenant",
            statusManagement: false,
            activeCredentials: null,
            ...stored,
        }),
        findForTenant: vi.fn().mockResolvedValue(null),
        listForTenant: vi.fn().mockResolvedValue([
            { id: "pid", authorizationServers: ["keycloak", "vp"] },
            { id: "diploma", authorizationServers: ["vp"] },
            { id: "open", authorizationServers: null },
        ]),
        save: vi.fn(async (config: unknown) => config),
        create: vi.fn(async (config: unknown) => config),
        existsForTenant: vi.fn().mockResolvedValue(false),
        ensureVersionStored: vi.fn(),
        latestVersion: vi.fn().mockResolvedValue(0),
        listVersions: vi.fn().mockResolvedValue([]),
        findVersion: vi.fn().mockResolvedValue(null),
    };
    const issuedCredentials = {
        revokeIssuedUnder: vi.fn().mockResolvedValue(0),
    };
    const auditLog = { record: vi.fn() };
    const authorizationServerIds = {
        forTenant: vi.fn().mockResolvedValue(["issuer-built-in", "keycloak"]),
    };
    const service = new CredentialConfigService(
        repository as never,
        { find: vi.fn() } as never,
        { replaceUriWithPublicUrl: vi.fn() } as never,
        {} as never,
        { register: vi.fn() } as never,
        { getPresentationConfig: vi.fn() } as never,
        auditLog as never,
        issuedCredentials,
        { assertCredentialConfigMeetsPolicy: vi.fn() } as never,
        new WalletUnitSourceService({
            issuanceConfig: async () => ({
                walletAttestationRequired: builtInRequiresWalletAttestation,
                authorizationServers: [{ type: "built-in" }],
            }),
            relyingOnWalletAttestation: async () => [],
        }),
        authorizationServerIds,
    );
    return {
        service,
        repository,
        issuedCredentials,
        auditLog,
        authorizationServerIds,
    };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error("expected a rejection");
}

function expectPolicyRejected(error: unknown) {
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getStatus()).toBe(400);
    expect((error as Error).message).toBe(
        "statusManagement must be enabled when activeCredentials is enabled.",
    );
}

describe("CredentialConfigService active credential policy", () => {
    test("rejects creating the policy without status management", async () => {
        const { service, repository } = setup();
        expectPolicyRejected(
            await rejection(
                service.store("tenant", {
                    ...credentialConfig,
                    activeCredentials: { enabled: true },
                }),
            ),
        );
        expect(repository.save).not.toHaveBeenCalled();
    });

    test("creates the policy together with status management", async () => {
        const { service, repository } = setup();
        await service.store("tenant", {
            ...credentialConfig,
            statusManagement: true,
            activeCredentials: { enabled: true },
        });
        expect(repository.save).toHaveBeenCalledOnce();
    });

    test("rejects enabling the policy on a configuration without status management", async () => {
        const { service, repository } = setup();
        expectPolicyRejected(
            await rejection(
                service.update("tenant", "pid", {
                    activeCredentials: { enabled: true },
                }),
            ),
        );
        expect(repository.save).not.toHaveBeenCalled();
    });

    test("rejects disabling status management while the policy is enabled", async () => {
        const { service, repository } = setup({
            statusManagement: true,
            activeCredentials: { enabled: true },
        });
        expectPolicyRejected(
            await rejection(
                service.update("tenant", "pid", { statusManagement: false }),
            ),
        );
        expect(repository.save).not.toHaveBeenCalled();
    });

    test("enables the policy and status management in one update", async () => {
        const { service, repository } = setup();
        await service.update("tenant", "pid", {
            statusManagement: true,
            activeCredentials: { enabled: true },
        });
        expect(repository.save).toHaveBeenCalledOnce();
    });

    test.each([
        ["an unrelated field", { description: "updated" }],
        ["a cleared policy", { activeCredentials: null }],
        ["enabled status management", { statusManagement: true }],
    ])(
        "keeps updating a stored configuration that violates the rule with %s",
        async (_case, update) => {
            const { service, repository } = setup({
                statusManagement: false,
                activeCredentials: { enabled: true },
            });
            await service.update("tenant", "pid", update);
            expect(repository.save).toHaveBeenCalledOnce();
        },
    );
});

describe("CredentialConfigService revokeWithWalletUnit", () => {
    const withKeyAttestations = {
        ...credentialConfig.config,
        keyAttestationsRequired: {},
    } as CredentialConfigCreate["config"];

    const enabled = { statusManagement: true, revokeWithWalletUnit: true };

    test("rejects it without status management", async () => {
        const { service, repository } = setup({}, true);
        const error = await rejection(
            service.create("tenant", {
                ...credentialConfig,
                revokeWithWalletUnit: true,
            }),
        );
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as Error).message).toBe(
            "statusManagement must be enabled when revokeWithWalletUnit is enabled.",
        );
        expect(repository.create).not.toHaveBeenCalled();
    });

    test("creates it without key attestations only when the built-in server requires a wallet attestation", async () => {
        const refused = setup();
        const error = await rejection(
            refused.service.create("tenant", {
                ...credentialConfig,
                ...enabled,
            }),
        );
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as Error).message).toContain(
            "revokeWithWalletUnit needs an attestation that names the wallet unit",
        );
        expect(refused.repository.create).not.toHaveBeenCalled();

        const accepted = setup({}, true);
        await accepted.service.create("tenant", {
            ...credentialConfig,
            ...enabled,
        });
        expect(accepted.repository.create).toHaveBeenCalledOnce();
    });

    test("stores it for an import, whose plan warns instead", async () => {
        const { service, repository } = setup();
        await service.store("tenant", { ...credentialConfig, ...enabled });
        expect(repository.save).toHaveBeenCalledOnce();
    });

    test("rejects removing the last attestation that names the wallet unit", async () => {
        const stored = { config: withKeyAttestations, ...enabled };
        const refused = setup(stored);
        const update = { config: credentialConfig.config };
        const error = await rejection(
            refused.service.update("tenant", "pid", update),
        );
        expect(error).toBeInstanceOf(BadRequestException);
        expect(refused.repository.save).not.toHaveBeenCalled();

        const accepted = setup(stored, true);
        await accepted.service.update("tenant", "pid", update);
        expect(accepted.repository.save).toHaveBeenCalledOnce();
    });

    test("enables it on a configuration with status management and key attestations", async () => {
        const { service, repository } = setup({
            config: withKeyAttestations,
            statusManagement: true,
        });
        await service.update("tenant", "pid", { revokeWithWalletUnit: true });
        expect(repository.save).toHaveBeenCalledOnce();
    });

    test("still changes other fields of a configuration imported without a source", async () => {
        const { service, repository } = setup(enabled);
        await service.update("tenant", "pid", { description: "Changed" });
        expect(repository.save).toHaveBeenCalledOnce();
    });
});

describe("CredentialConfigService authorizationServers", () => {
    const message =
        "authorizationServers names 'gone', 'typo', which the issuance configuration does not have as an authorization server";

    test("lists the configurations that name one of the authorization servers", async () => {
        const { service, repository } = setup();
        expect(
            await service.namingAuthorizationServers("tenant", [
                "keycloak",
                "gone",
            ]),
        ).toEqual([{ id: "pid", authorizationServers: ["keycloak", "vp"] }]);
        expect(repository.listForTenant).toHaveBeenCalledWith("tenant");

        repository.listForTenant.mockClear();
        expect(await service.namingAuthorizationServers("tenant", [])).toEqual(
            [],
        );
        expect(repository.listForTenant).not.toHaveBeenCalled();
    });

    test("creates a configuration that names authorization servers of the tenant", async () => {
        const { service, repository, authorizationServerIds } = setup();
        await service.create("tenant", {
            ...credentialConfig,
            authorizationServers: ["keycloak"],
        });
        expect(authorizationServerIds.forTenant).toHaveBeenCalledWith("tenant");
        expect(repository.create).toHaveBeenCalledWith(
            expect.objectContaining({ authorizationServers: ["keycloak"] }),
        );
    });

    test("refuses to create one that names an unknown authorization server", async () => {
        const { service, repository } = setup();
        const error = await rejection(
            service.create("tenant", {
                ...credentialConfig,
                authorizationServers: ["gone", "keycloak", "typo"],
            }),
        );
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as Error).message).toBe(message);
        expect(repository.create).not.toHaveBeenCalled();
    });

    test("stores an imported configuration without the check: the import may bring the server", async () => {
        const { service, repository, authorizationServerIds } = setup();
        await service.store("tenant", {
            ...credentialConfig,
            authorizationServers: ["gone"],
        });
        expect(authorizationServerIds.forTenant).not.toHaveBeenCalled();
        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({ authorizationServers: ["gone"] }),
            expect.anything(),
        );
    });

    test("refuses an update that repeats an ID", async () => {
        const { service, repository } = setup();
        const error = await rejection(
            service.update("tenant", "pid", {
                authorizationServers: ["keycloak", "keycloak"],
            }),
        );
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as Error).message).toBe(
            "authorizationServers must not repeat an ID",
        );
        expect(repository.save).not.toHaveBeenCalled();
    });

    test("does not read the issuance configuration without the field", async () => {
        const { service, authorizationServerIds } = setup();
        await service.create("tenant", credentialConfig);
        await service.update("tenant", "pid", { description: "x" });
        expect(authorizationServerIds.forTenant).not.toHaveBeenCalled();
    });

    test("refuses an update that adds an unknown authorization server", async () => {
        const { service, repository } = setup({
            authorizationServers: ["keycloak"],
        });
        const error = await rejection(
            service.update("tenant", "pid", {
                authorizationServers: ["keycloak", "gone", "typo"],
            }),
        );
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as Error).message).toBe(message);
        expect(repository.save).not.toHaveBeenCalled();
    });

    test("keeps a server that was removed since through an update, and clears the field with null", async () => {
        const { service, repository } = setup({
            authorizationServers: ["gone"],
        });
        await service.update("tenant", "pid", {
            description: "x",
            authorizationServers: ["gone", "keycloak"],
        });
        expect(repository.save).toHaveBeenLastCalledWith(
            expect.objectContaining({
                authorizationServers: ["gone", "keycloak"],
            }),
            true,
        );
        await service.update("tenant", "pid", { authorizationServers: null });
        expect(repository.save).toHaveBeenLastCalledWith(
            expect.objectContaining({ authorizationServers: null }),
            true,
        );
    });
});

describe("CredentialConfigService disclosure policy change revocation", () => {
    const oldPolicy = { policy: "allowList", values: ["https://rp-a.example"] };
    const newPolicy = { policy: "allowList", values: ["https://rp-b.example"] };
    const revokeOption = { revokeOnDisclosurePolicyChange: true };

    test("revokes nothing without the opt-in, even when the policy changes", async () => {
        const { service, repository, issuedCredentials } = setup({
            embeddedDisclosurePolicy: oldPolicy,
        });
        await service.update("tenant", "pid", {
            embeddedDisclosurePolicy: newPolicy,
        } as never);
        expect(repository.save).toHaveBeenCalledOnce();
        expect(issuedCredentials.revokeIssuedUnder).not.toHaveBeenCalled();
    });

    test.each([
        ["the update leaves the policy out", { description: "updated" }],
        [
            "the same policy is set again",
            { embeddedDisclosurePolicy: oldPolicy },
        ],
    ])("revokes nothing with the opt-in when %s", async (_case, update) => {
        const { service, repository, issuedCredentials } = setup({
            embeddedDisclosurePolicy: oldPolicy,
        });
        await service.update(
            "tenant",
            "pid",
            update as never,
            undefined,
            undefined,
            revokeOption,
        );
        expect(repository.save).toHaveBeenCalledOnce();
        expect(issuedCredentials.revokeIssuedUnder).not.toHaveBeenCalled();
    });

    test.each([
        ["added", null, newPolicy],
        ["changed", oldPolicy, newPolicy],
        ["deleted", oldPolicy, null],
    ])(
        "revokes the tenant's credentials of the configuration when the policy is %s",
        async (_case, stored, requested) => {
            const { service, repository, issuedCredentials } = setup({
                embeddedDisclosurePolicy: stored,
            });
            const order: string[] = [];
            issuedCredentials.revokeIssuedUnder.mockImplementation(async () => {
                order.push("revoke");
                return 1;
            });
            repository.save.mockImplementation(async (config: unknown) => {
                order.push("save");
                return config;
            });
            await service.update(
                "tenant",
                "pid",
                { embeddedDisclosurePolicy: requested } as never,
                undefined,
                undefined,
                revokeOption,
            );
            expect(issuedCredentials.revokeIssuedUnder).toHaveBeenCalledWith(
                "tenant",
                "pid",
            );
            // Before the new policy is stored, and once more for credentials
            // issued while it was stored.
            expect(order).toEqual(["revoke", "save", "revoke"]);
        },
    );

    test("keeps the old policy when revoking fails", async () => {
        const { service, repository, issuedCredentials } = setup({
            embeddedDisclosurePolicy: oldPolicy,
        });
        issuedCredentials.revokeIssuedUnder.mockRejectedValue(
            new Error("unavailable"),
        );
        await expect(
            service.update(
                "tenant",
                "pid",
                { embeddedDisclosurePolicy: newPolicy } as never,
                undefined,
                undefined,
                revokeOption,
            ),
        ).rejects.toThrow("unavailable");
        expect(repository.save).not.toHaveBeenCalled();
    });

    test("keeps the stored update and its audit record when the revocation after storing fails", async () => {
        const { service, repository, issuedCredentials, auditLog } = setup({
            embeddedDisclosurePolicy: oldPolicy,
        });
        issuedCredentials.revokeIssuedUnder
            .mockResolvedValueOnce(2)
            .mockRejectedValueOnce(new Error("unavailable"));
        await service.update(
            "tenant",
            "pid",
            { embeddedDisclosurePolicy: newPolicy } as never,
            { subject: "admin" } as never,
            undefined,
            revokeOption,
        );
        expect(repository.save).toHaveBeenCalledOnce();
        expect(auditLog.record).toHaveBeenCalledOnce();
    });

    test("refuses a client limited to other configurations, changing nothing", async () => {
        const { service, repository, issuedCredentials } = setup({
            embeddedDisclosurePolicy: oldPolicy,
        });
        await expect(
            service.update(
                "tenant",
                "pid",
                { embeddedDisclosurePolicy: newPolicy } as never,
                undefined,
                undefined,
                { ...revokeOption, allowedCredentialConfigurationIds: ["mdl"] },
            ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(repository.save).not.toHaveBeenCalled();
        expect(issuedCredentials.revokeIssuedUnder).not.toHaveBeenCalled();
    });

    test("lets a client limited to the configuration revoke", async () => {
        const { service, issuedCredentials } = setup({
            embeddedDisclosurePolicy: oldPolicy,
        });
        await service.update(
            "tenant",
            "pid",
            { embeddedDisclosurePolicy: newPolicy } as never,
            undefined,
            undefined,
            { ...revokeOption, allowedCredentialConfigurationIds: ["pid"] },
        );
        expect(issuedCredentials.revokeIssuedUnder).toHaveBeenCalledTimes(2);
    });
});

describe("CredentialConfigService versions", () => {
    test("creates version 1, or the next number of a deleted ID", async () => {
        const { service, repository } = setup();
        await service.create("tenant", { ...credentialConfig });
        expect(repository.create).toHaveBeenCalledWith(
            expect.objectContaining({ version: 1 }),
        );
        repository.latestVersion.mockResolvedValue(3);
        await service.create("tenant", { ...credentialConfig });
        expect(repository.create).toHaveBeenLastCalledWith(
            expect.objectContaining({ version: 4 }),
        );
    });

    test("stores a new version when an update changes issued content", async () => {
        const { service, repository } = setup({ version: 2 });
        repository.latestVersion.mockResolvedValue(2);
        await service.update("tenant", "pid", { lifeTime: 60 });
        expect(repository.ensureVersionStored).toHaveBeenCalledWith(
            expect.objectContaining({ version: 2 }),
        );
        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({ lifeTime: 60, version: 3 }),
            true,
        );
    });

    test.each([
        ["description", { description: "ops" }],
        ["disabled", { disabled: true }],
    ])("keeps the version when only %s changes", async (_name, change) => {
        const { service, repository } = setup({ version: 2 });
        await service.update("tenant", "pid", change);
        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({ ...change, version: 2 }),
            false,
        );
    });

    test("an import that changes nothing keeps the version, one that changes content stores a new one", async () => {
        const { service, repository } = setup();
        const stored = {
            ...credentialConfig,
            tenantId: "tenant",
            version: 5,
            keyBinding: false,
            sdJwtTrustFormat: "x5c",
        };
        repository.findForTenant.mockResolvedValue(stored);
        repository.latestVersion.mockResolvedValue(5);
        await service.store("tenant", { ...credentialConfig });
        expect(repository.save).toHaveBeenLastCalledWith(
            expect.objectContaining({ version: 5 }),
            false,
        );
        await service.store("tenant", { ...credentialConfig, lifeTime: 60 });
        expect(repository.save).toHaveBeenLastCalledWith(
            expect.objectContaining({ version: 6, lifeTime: 60 }),
            true,
        );
    });

    test("an imported document without disabled keeps the stored state; disabled: false enables", async () => {
        const { service, repository } = setup();
        repository.findForTenant.mockResolvedValue({
            ...credentialConfig,
            tenantId: "tenant",
            version: 1,
            disabled: true,
        });
        await service.store("tenant", { ...credentialConfig });
        expect(repository.save).toHaveBeenLastCalledWith(
            expect.objectContaining({ disabled: true, version: 1 }),
            false,
        );
        await service.store("tenant", {
            ...credentialConfig,
            disabled: false,
        } as never);
        expect(repository.save).toHaveBeenLastCalledWith(
            expect.objectContaining({ disabled: false, version: 1 }),
            false,
        );
    });

    test("an import of an ID that was deleted continues its version numbers", async () => {
        const { service, repository } = setup();
        repository.latestVersion.mockResolvedValue(3);
        await service.store("tenant", { ...credentialConfig });
        expect(repository.save).toHaveBeenLastCalledWith(
            expect.objectContaining({ version: 4 }),
            true,
        );
    });

    test("PATCH with disabled: null enables the configuration", async () => {
        const { service, repository } = setup({ version: 2, disabled: true });
        await service.update("tenant", "pid", { disabled: null } as never);
        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({ disabled: false, version: 2 }),
            false,
        );
    });

    test("stores the current version on demand when it is read, but not an earlier one", async () => {
        const { service, repository } = setup();
        const current = { ...credentialConfig, tenantId: "tenant", version: 2 };
        repository.findForTenant.mockResolvedValue(current);
        repository.findVersion.mockResolvedValue({ version: 2 });
        await service.getVersion("tenant", "pid", 2);
        expect(repository.ensureVersionStored).toHaveBeenCalledWith(current);
        repository.ensureVersionStored.mockClear();
        await service.getVersion("tenant", "pid", 1);
        expect(repository.ensureVersionStored).not.toHaveBeenCalled();
    });

    test("lists versions, storing the current one first for a configuration from before versions", async () => {
        const { service, repository } = setup();
        const current = { ...credentialConfig, tenantId: "tenant", version: 1 };
        repository.findForTenant.mockResolvedValue(current);
        repository.listVersions.mockResolvedValue([{ version: 1 }]);
        await expect(service.getVersions("tenant", "pid")).resolves.toEqual([
            { version: 1 },
        ]);
        expect(repository.ensureVersionStored).toHaveBeenCalledWith(current);
    });

    test("a configuration ID without versions and an unknown version are not found", async () => {
        const { service } = setup();
        await expect(service.getVersions("tenant", "x")).rejects.toMatchObject({
            name: "CredentialConfigVersionNotFound",
        });
        await expect(
            service.getVersion("tenant", "x", 2),
        ).rejects.toMatchObject({
            name: "CredentialConfigVersionNotFound",
            message: "Version 2 of credential configuration 'x' not found",
        });
    });

    test("records version and disabled in the audit log", async () => {
        const { service, auditLog } = setup({ version: 2 });
        await service.update("tenant", "pid", { disabled: true }, {
            sub: "admin",
        } as never);
        expect(auditLog.record).toHaveBeenCalledWith(
            expect.objectContaining({
                actionType: "credential_config_updated",
                changedFields: expect.arrayContaining(["disabled"]),
                after: expect.objectContaining({ disabled: true, version: 2 }),
            }),
        );
    });
});
