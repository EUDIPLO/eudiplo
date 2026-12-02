import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { ResourceIdTaken } from "../../../shared/domain/conflict-error.js";
import type {
    IssuancePolicyData,
    IssuancePolicyVersionData,
} from "./domain/issuance-policy.js";
import {
    IssuancePolicyInUse,
    IssuancePolicyNotFound,
} from "./domain/issuance-policy-errors.js";
import { IssuancePolicyService } from "./issuance-policy.service.js";
import type { IssuancePolicyRepository } from "./ports/issuance-policy.repository.js";
import type {
    IssuancePolicySubjects,
    PolicySubjectCredentialConfig,
} from "./ports/issuance-policy-subjects.js";

/** An in-memory repository that keeps versions after a delete. */
function memoryRepository(): IssuancePolicyRepository & {
    versions: IssuancePolicyVersionData[];
} {
    const policies = new Map<string, IssuancePolicyData>();
    const versions: IssuancePolicyVersionData[] = [];
    const addVersion = (policy: IssuancePolicyData) =>
        versions.push({
            tenantId: policy.tenantId,
            policyId: policy.id,
            version: policy.version,
            oid: policy.oid,
            description: policy.description,
            rules: policy.rules,
            createdAt: new Date(),
        });
    return {
        versions,
        listForTenant: async () => [...policies.values()],
        findForTenant: async (_tenantId, id) => policies.get(id) ?? null,
        existsForTenant: async (_tenantId, id) => policies.has(id),
        latestVersion: async (_tenantId, id) =>
            Math.max(
                0,
                ...versions
                    .filter((version) => version.policyId === id)
                    .map((version) => version.version),
            ),
        create: async (policy) => {
            if (policies.has(policy.id))
                throw new ResourceIdTaken("Issuance policy", policy.id);
            addVersion(policy);
            policies.set(policy.id, policy);
            return policy;
        },
        save: async (policy, newVersion) => {
            if (newVersion) addVersion(policy);
            policies.set(policy.id, policy);
            return policy;
        },
        deleteForTenant: async (_tenantId, id) => {
            policies.delete(id);
        },
        listVersions: async (_tenantId, id) =>
            versions.filter((version) => version.policyId === id),
        findVersion: async (_tenantId, id, version) =>
            versions.find(
                (entry) => entry.policyId === id && entry.version === version,
            ) ?? null,
    };
}

function setup(
    configs: PolicySubjectCredentialConfig[] = [],
    issuance: Record<string, unknown> | null = null,
) {
    const repo = memoryRepository();
    const subjects: IssuancePolicySubjects = {
        credentialConfigs: vi.fn(async (_tenantId, policyId) =>
            configs.filter(
                (config) => !policyId || config.policyId === policyId,
            ),
        ),
        issuanceConfig: vi.fn(async () => issuance),
    };
    const record = vi.fn();
    const service = new IssuancePolicyService(repo, subjects, {
        record,
    } as never);
    return { service, repo, subjects, record };
}

const create = {
    id: "qeaa",
    oid: "1.3.6.1.4.1.99999.1",
    rules: { statusManagementRequired: true },
};

async function rejection(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error("expected a rejection");
}

describe("IssuancePolicyService", () => {
    it("creates version 1 and keeps it readable", async () => {
        const { service } = setup();
        const created = await service.create("t", create);
        expect(created.version).toBe(1);
        expect(await service.getVersion("t", "qeaa", 1)).toMatchObject({
            oid: create.oid,
            rules: create.rules,
        });
    });

    it("stores a new version for a rule or OID change, not for a description", async () => {
        const { service } = setup();
        await service.create("t", create);
        expect(
            (await service.update("t", "qeaa", { description: "Text" }))
                .version,
        ).toBe(1);
        expect(
            (
                await service.update("t", "qeaa", {
                    rules: { statusManagementRequired: true },
                })
            ).version,
        ).toBe(1);
        const changed = await service.update("t", "qeaa", {
            rules: { maxCredentialLifetimeSeconds: 60 },
        });
        expect(changed.version).toBe(2);
        expect(
            (await service.getVersions("t", "qeaa")).map(
                (version) => version.rules,
            ),
        ).toEqual([
            { statusManagementRequired: true },
            { maxCredentialLifetimeSeconds: 60 },
        ]);
    });

    it("refuses rules a referencing credential configuration contradicts, naming the rule", async () => {
        const { service } = setup([
            { id: "pid", policyId: "qeaa", statusManagement: true },
        ]);
        await service.create("t", create);
        const error = await rejection(
            service.update("t", "qeaa", {
                rules: { maxCredentialLifetimeSeconds: 60 },
            }),
        );
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as Error).message).toBe(
            'Credential configuration "pid" contradicts issuance policy "qeaa": maxCredentialLifetimeSeconds: lifeTime must be set to at most 60 seconds, but is not set.',
        );
        expect((await service.getById("t", "qeaa")).version).toBe(1);
    });

    it("checks the configurations already referencing a new ID, except for an import", async () => {
        const { service } = setup([
            { id: "pid", policyId: "qeaa", statusManagement: false },
        ]);
        expect(await rejection(service.create("t", create))).toBeInstanceOf(
            BadRequestException,
        );
        await expect(
            service.create("t", create, undefined, undefined, {
                checkReferences: false,
            }),
        ).resolves.toMatchObject({ version: 1 });
    });

    it("refuses to delete a policy still referenced, and keeps the versions of a deleted one", async () => {
        const configs: PolicySubjectCredentialConfig[] = [
            { id: "pid", policyId: "qeaa", statusManagement: true },
        ];
        const { service } = setup(configs);
        await service.create("t", create);
        expect(await rejection(service.delete("t", "qeaa"))).toBeInstanceOf(
            IssuancePolicyInUse,
        );
        configs.length = 0;
        await service.delete("t", "qeaa");
        expect(await rejection(service.getById("t", "qeaa"))).toBeInstanceOf(
            IssuancePolicyNotFound,
        );
        expect(await service.getVersions("t", "qeaa")).toHaveLength(1);
        // A policy created again under the ID continues its versions.
        expect((await service.create("t", create)).version).toBe(2);
    });

    it("records created, updated and deleted policies in the audit log", async () => {
        const { service, record } = setup();
        const token = { sub: "admin", roles: [] } as never;
        await service.create("t", create, token);
        await service.update("t", "qeaa", { oid: "1.2.3" }, token);
        await service.delete("t", "qeaa", token);
        expect(record.mock.calls.map(([entry]) => entry.actionType)).toEqual([
            "issuance_policy_created",
            "issuance_policy_updated",
            "issuance_policy_deleted",
        ]);
    });

    describe("assertCredentialConfigMeetsPolicy", () => {
        it("accepts a configuration without a policy", async () => {
            const { service } = setup();
            await expect(
                service.assertCredentialConfigMeetsPolicy("t", "pid", {}),
            ).resolves.toBeUndefined();
        });

        it("refuses a policy that does not exist", async () => {
            const { service } = setup();
            expect(
                (
                    (await rejection(
                        service.assertCredentialConfigMeetsPolicy("t", "pid", {
                            policyId: "missing",
                        }),
                    )) as Error
                ).message,
            ).toContain("Issuance policy 'missing' does not exist");
        });

        it("refuses a configuration that contradicts its policy", async () => {
            const { service } = setup();
            await service.create("t", create);
            expect(
                await rejection(
                    service.assertCredentialConfigMeetsPolicy("t", "pid", {
                        policyId: "qeaa",
                        statusManagement: false,
                    }),
                ),
            ).toBeInstanceOf(BadRequestException);
        });
    });

    it("refuses an issuance configuration that contradicts a policy in use", async () => {
        const { service } = setup([{ id: "pid", policyId: "qeaa" }], {
            walletAttestationRequired: true,
        });
        await service.create("t", {
            ...create,
            rules: { walletAttestationRequired: true },
        });
        expect(
            (
                (await rejection(
                    service.assertIssuanceConfigMeetsPolicies("t", {
                        walletAttestationRequired: false,
                    }),
                )) as Error
            ).message,
        ).toBe(
            'The issuance configuration contradicts issuance policy "qeaa": walletAttestationRequired: the issuance configuration must set walletAttestationRequired to true.',
        );
    });
});
