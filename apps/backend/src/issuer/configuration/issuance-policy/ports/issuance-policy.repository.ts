import type {
    IssuancePolicyData,
    IssuancePolicyVersionData,
} from "../domain/issuance-policy.js";

export const ISSUANCE_POLICY_REPOSITORY = Symbol("ISSUANCE_POLICY_REPOSITORY");

/**
 * Tenant-scoped persistence of issuance policies and their versions. The
 * versions of a policy outlive it, so that the rules a session was issued
 * under stay readable after the policy was deleted.
 */
export interface IssuancePolicyRepository {
    listForTenant(tenantId: string): Promise<IssuancePolicyData[]>;
    findForTenant(
        tenantId: string,
        id: string,
    ): Promise<IssuancePolicyData | null>;
    existsForTenant(tenantId: string, id: string): Promise<boolean>;
    /** Highest stored version of the policy ID, 0 when it has none. */
    latestVersion(tenantId: string, id: string): Promise<number>;
    /**
     * Stores a new policy and its version; never replaces a stored policy.
     * @throws ResourceIdTaken when the tenant has a policy with this ID.
     */
    create(policy: IssuancePolicyData): Promise<IssuancePolicyData>;
    /**
     * Stores the policy, with a new version entry when `newVersion` is set.
     * @throws IssuancePolicyVersionTaken when a concurrent change stored this
     * version first.
     */
    save(
        policy: IssuancePolicyData,
        newVersion: boolean,
    ): Promise<IssuancePolicyData>;
    /** Deletes the policy; its versions are kept. */
    deleteForTenant(tenantId: string, id: string): Promise<void>;
    listVersions(
        tenantId: string,
        id: string,
    ): Promise<IssuancePolicyVersionData[]>;
    findVersion(
        tenantId: string,
        id: string,
        version: number,
    ): Promise<IssuancePolicyVersionData | null>;
}
