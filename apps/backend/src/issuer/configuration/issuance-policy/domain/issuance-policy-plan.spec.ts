import { describe, expect, it } from "vitest";
import {
    type IssuancePolicyImportChange,
    issuancePolicyImportConflicts,
} from "./issuance-policy-plan.js";

const stored = () => ({
    policies: new Map([["qeaa", { statusManagementRequired: true }]]),
    credentialConfigs: new Map([
        ["pid", { policyId: "qeaa", statusManagement: true }],
    ]),
    issuance: null,
});

const noChange = (): IssuancePolicyImportChange => ({
    policies: new Map(),
    credentialConfigs: new Map(),
    deletedPolicies: new Set(),
    deletedCredentialConfigs: new Set(),
    issuanceDeleted: false,
});

describe("issuancePolicyImportConflicts", () => {
    it("reports nothing when the import touches no policy", () => {
        expect(issuancePolicyImportConflicts(stored(), noChange())).toEqual([]);
    });

    it("blocks a written credential configuration that contradicts its policy", () => {
        const change = noChange();
        change.credentialConfigs.set("pid", {
            policyId: "qeaa",
            statusManagement: false,
        });
        expect(issuancePolicyImportConflicts(stored(), change)).toEqual([
            {
                kind: "CredentialConfig",
                id: "pid",
                path: "/spec/policyId",
                message:
                    'Credential configuration "pid" contradicts issuance policy "qeaa": statusManagementRequired: statusManagement must be true.',
            },
        ]);
    });

    it("blocks a policy whose new rules a kept configuration contradicts", () => {
        const change = noChange();
        change.policies.set("qeaa", { maxCredentialLifetimeSeconds: 60 });
        expect(issuancePolicyImportConflicts(stored(), change)).toMatchObject([
            { kind: "IssuancePolicy", id: "qeaa", path: "/spec/rules" },
        ]);
    });

    it("accepts a policy and a configuration tightened together", () => {
        const change = noChange();
        change.policies.set("qeaa", { maxCredentialLifetimeSeconds: 60 });
        change.credentialConfigs.set("pid", {
            policyId: "qeaa",
            lifeTime: 60,
        });
        expect(issuancePolicyImportConflicts(stored(), change)).toEqual([]);
    });

    it("blocks deleting a policy a kept configuration references", () => {
        const change = noChange();
        change.deletedPolicies.add("qeaa");
        expect(issuancePolicyImportConflicts(stored(), change)).toMatchObject([
            { kind: "IssuancePolicy", id: "qeaa", path: "/metadata/id" },
        ]);
    });

    it("accepts deleting a policy together with its configurations", () => {
        const change = noChange();
        change.deletedPolicies.add("qeaa");
        change.deletedCredentialConfigs.add("pid");
        expect(issuancePolicyImportConflicts(stored(), change)).toEqual([]);
    });

    it("blocks an issuance configuration that drops a required wallet attestation", () => {
        const change = noChange();
        change.issuance = { walletAttestationRequired: false };
        expect(
            issuancePolicyImportConflicts(
                {
                    ...stored(),
                    policies: new Map([
                        ["qeaa", { walletAttestationRequired: true }],
                    ]),
                    issuance: { walletAttestationRequired: true },
                },
                change,
            ),
        ).toMatchObject([{ kind: "IssuanceConfig", id: "issuance" }]);
    });
});
