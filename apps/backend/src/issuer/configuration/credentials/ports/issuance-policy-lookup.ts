import type {
    IssuanceMode,
    IssuancePolicyRules,
} from "../../issuance-policy/domain/issuance-policy.js";

export const ISSUANCE_POLICY_LOOKUP = Symbol("ISSUANCE_POLICY_LOOKUP");

/** The current version of an issuance policy, as issuance applies it. */
export interface AppliedIssuancePolicyVersion
    extends Pick<
        IssuancePolicyRules,
        "requiredPresentationConfigId" | "maxCredentialLifetimeSeconds"
    > {
    id: string;
    version: number;
    oid: string;
    issuanceMode?: IssuanceMode;
}

/** Looks up the issuance policy a credential configuration references. */
export interface IssuancePolicyLookup {
    /** The current version, or null when the tenant has no such policy. */
    current(
        tenantId: string,
        policyId: string,
    ): Promise<AppliedIssuancePolicyVersion | null>;
}
