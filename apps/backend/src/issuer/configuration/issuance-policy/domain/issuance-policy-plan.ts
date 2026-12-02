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

/** The issuance configuration as the import leaves it. */
function issuanceAfter(
    stored: PolicyIssuanceSettings | null,
    change: IssuancePolicyImportChange,
): PolicyIssuanceSettings | null {
    if (change.issuanceDeleted) return null;
    if (!change.issuance) return stored;
    const written = Object.fromEntries(
        Object.entries(change.issuance).filter(
            ([, value]) => value !== undefined,
        ),
    );
    return { ...stored, ...written } as PolicyIssuanceSettings;
}

/** `stored` with the writes and deletes of the import applied. */
function after<T>(
    stored: Map<string, T>,
    written: Map<string, T>,
    deleted: Set<string>,
): Map<string, T> {
    const result = new Map([...stored, ...written]);
    for (const id of deleted) result.delete(id);
    return result;
}

/**
 * Where a contradiction is reported: on the credential configuration the
 * import writes, else on the policy, else on the issuance configuration.
 */
function conflictTarget(
    configId: string,
    policyId: string,
    change: IssuancePolicyImportChange,
): Omit<IssuancePolicyImportConflict, "message"> {
    if (change.credentialConfigs.has(configId)) {
        return {
            kind: "CredentialConfig",
            id: configId,
            path: "/spec/policyId",
        };
    }
    if (change.policies.has(policyId)) {
        return { kind: "IssuancePolicy", id: policyId, path: "/spec/rules" };
    }
    return { kind: "IssuanceConfig", id: "issuance", path: "/spec" };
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
    const policies = after(
        stored.policies,
        change.policies,
        change.deletedPolicies,
    );
    const configs = after(
        stored.credentialConfigs,
        change.credentialConfigs,
        change.deletedCredentialConfigs,
    );
    const issuance = issuanceAfter(stored.issuance, change);
    const issuanceChanged = !!change.issuance || change.issuanceDeleted;

    const conflicts: IssuancePolicyImportConflict[] = [];
    const sorted = [...configs].sort(([left], [right]) =>
        left.localeCompare(right),
    );
    for (const [configId, config] of sorted) {
        const policyId = config.policyId;
        if (!policyId) continue;
        const configChanged = change.credentialConfigs.has(configId);
        const rules = policies.get(policyId);
        // A document naming a missing policy is reported by the generic
        // reference check; a stored one loses its policy by a delete.
        if (!rules && !configChanged && change.deletedPolicies.has(policyId)) {
            conflicts.push({
                kind: "IssuancePolicy",
                id: policyId,
                path: "/metadata/id",
                message: `Issuance policy "${policyId}" is left out of this import, so replace mode deletes it, but credential configuration "${configId}" still references it. Keep the policy in the bundle or folder, or remove the reference.`,
            });
        }
        const touched =
            configChanged || change.policies.has(policyId) || issuanceChanged;
        if (!rules || !touched) continue;
        const violations = [
            ...credentialConfigViolations(rules, config),
            ...issuanceConfigViolations(rules, issuance),
        ];
        if (violations.length === 0) continue;
        conflicts.push({
            ...conflictTarget(configId, policyId, change),
            message: issuancePolicyViolationMessage(
                `Credential configuration "${configId}"`,
                policyId,
                violations,
            ),
        });
    }
    return conflicts;
}
