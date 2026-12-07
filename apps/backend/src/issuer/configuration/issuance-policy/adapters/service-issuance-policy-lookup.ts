import type {
    AppliedIssuancePolicyVersion,
    IssuancePolicyLookup,
} from "../../credentials/ports/issuance-policy-lookup.js";
import type { IssuancePolicyService } from "../issuance-policy.service.js";

/** Reads the current version of a policy for issuance. */
export class ServiceIssuancePolicyLookup implements IssuancePolicyLookup {
    constructor(
        private readonly policies: Pick<IssuancePolicyService, "find">,
    ) {}

    async current(
        tenantId: string,
        policyId: string,
    ): Promise<AppliedIssuancePolicyVersion | null> {
        const policy = await this.policies.find(tenantId, policyId);
        return policy
            ? {
                  id: policy.id,
                  version: policy.version,
                  oid: policy.oid,
                  issuanceMode: policy.rules.issuanceMode,
                  requiredPresentationConfigId:
                      policy.rules.requiredPresentationConfigId,
                  maxCredentialLifetimeSeconds:
                      policy.rules.maxCredentialLifetimeSeconds,
              }
            : null;
    }
}
