import {
    credentialConfigViolations,
    type IssuancePolicyRules,
    issuanceConfigViolations,
    issuancePolicyViolationMessage,
    type PolicyCredentialSettings,
    type PolicyIssuanceSettings,
} from "./issuance-policy.js";

type PolicyBoundCredentialConfig = PolicyCredentialSettings & {
    policyId?: string | null;
};

/** One side of a configuration import: stored, or as the import writes it. */
interface ConfigurationsState {
    policies: Map<string, IssuancePolicyRules>;
    credentialConfigs: Map<string, PolicyBoundCredentialConfig>;
    issuance: PolicyIssuanceSettings | null;
}

/** What an import changes, besides what it leaves as stored. */
export interface IssuancePolicyImportChange {
    /** Policies the import writes, by ID. */
    policies: Map<string, IssuancePolicyRules>;
    /** Credential configurations the import writes whole, by ID. */
    credentialConfigs: Map<string, PolicyBoundCredentialConfig>;
    /** The issuance configuration fields the import writes over the stored. */
    issuance?: Record<string, unknown>;
    deletedPolicies: Set<string>;
    deletedCredentialConfigs: Set<string>;
    issuanceDeleted: boolean;
}

/** A resource whose change the import must refuse, and why. */
export interface IssuancePolicyImportConflict {
    kind: "IssuancePolicy" | "CredentialConfig" | "IssuanceConfig";
    id: string;
    path: string;
    message: string;
}

/**
 * The contradictions between issuance policies and the configurations that
 * reference them once an import is applied, each on the resource whose
 * change causes it: a credential configuration the import writes, else the
 * policy, else the issuance configuration. Contradictions the import does
 * not touch are left alone.
 */
export function issuancePolicyImportConflicts(
    stored: ConfigurationsState,
    change: IssuancePolicyImportChange,
): IssuancePolicyImportConflict[] {
    const policies = new Map([...stored.policies, ...change.policies]);
    for (const id of change.deletedPolicies) policies.delete(id);
    const configs = new Map([
        ...stored.credentialConfigs,
        ...change.credentialConfigs,
    ]);
    for (const id of change.deletedCredentialConfigs) configs.delete(id);
    const issuance = change.issuanceDeleted
        ? null
        : change.issuance
          ? ({
                ...(stored.issuance ?? {}),
                ...Object.fromEntries(
                    Object.entries(change.issuance).filter(
                        ([, value]) => value !== undefined,
                    ),
                ),
            } as PolicyIssuanceSettings)
          : stored.issuance;
    const issuanceChanged = !!change.issuance || change.issuanceDeleted;

    const conflicts: IssuancePolicyImportConflict[] = [];
    for (const [configId, config] of [...configs].sort(([left], [right]) =>
        left.localeCompare(right),
    )) {
        const policyId = config.policyId;
        if (!policyId) continue;
        const configChanged = change.credentialConfigs.has(configId);
        const rules = policies.get(policyId);
        if (!rules) {
            // A document naming a missing policy is reported by the generic
            // reference check; a stored one loses its policy by a delete.
            if (!configChanged && change.deletedPolicies.has(policyId)) {
                conflicts.push({
                    kind: "IssuancePolicy",
                    id: policyId,
                    path: "/metadata/id",
                    message: `Issuance policy "${policyId}" is left out of this import, so replace mode deletes it, but credential configuration "${configId}" still references it. Keep the policy in the bundle or folder, or remove the reference.`,
                });
            }
            continue;
        }
        const policyChanged = change.policies.has(policyId);
        if (!configChanged && !policyChanged && !issuanceChanged) continue;
        const violations = [
            ...credentialConfigViolations(rules, config),
            ...issuanceConfigViolations(rules, issuance),
        ];
        if (violations.length === 0) continue;
        const message = issuancePolicyViolationMessage(
            `Credential configuration "${configId}"`,
            policyId,
            violations,
        );
        if (configChanged) {
            conflicts.push({
                kind: "CredentialConfig",
                id: configId,
                path: "/spec/policyId",
                message,
            });
        } else if (policyChanged) {
            conflicts.push({
                kind: "IssuancePolicy",
                id: policyId,
                path: "/spec/rules",
                message,
            });
        } else {
            conflicts.push({
                kind: "IssuanceConfig",
                id: "issuance",
                path: "/spec",
                message,
            });
        }
    }
    return conflicts;
}
