import type {
    PolicyCredentialSettings,
    PolicyIssuanceSettings,
} from "../domain/issuance-policy.js";

export const ISSUANCE_POLICY_SUBJECTS = Symbol("ISSUANCE_POLICY_SUBJECTS");

/** A stored credential configuration that references an issuance policy. */
export interface PolicySubjectCredentialConfig
    extends PolicyCredentialSettings {
    id: string;
    policyId: string;
}

/**
 * Reads the stored configurations that issuance policies restrict: the
 * credential configurations that reference a policy and the tenant's
 * issuance configuration.
 */
export interface IssuancePolicySubjects {
    /** Credential configurations that reference `policyId`, or any policy. */
    credentialConfigs(
        tenantId: string,
        policyId?: string,
    ): Promise<PolicySubjectCredentialConfig[]>;
    /** The tenant's issuance configuration, null when it has none. */
    issuanceConfig(tenantId: string): Promise<PolicyIssuanceSettings | null>;
}
