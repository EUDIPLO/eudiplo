import type { SessionIssuancePolicy } from "../../../../session/domain/session-data.js";
import type { CredentialConfigurationRepository } from "../../../configuration/credentials/ports/credential-configuration.repository.js";
import type {
    AppliedIssuancePolicyVersion,
    IssuancePolicyLookup,
} from "../../../configuration/credentials/ports/issuance-policy-lookup.js";
import { PresentationRequiredByPolicy } from "../domain/credential-offer-errors.js";

/**
 * Resolves the issuance policy (ID, current version, OID) of credential
 * configurations, as sessions record it.
 */
export class ResolveSessionIssuancePolicies {
    constructor(
        private readonly configurations: Pick<
            CredentialConfigurationRepository,
            "findForTenant"
        >,
        private readonly policies: IssuancePolicyLookup,
    ) {}

    /**
     * The policy of one configuration, with its rules for issuance; undefined
     * when the configuration references none. A referenced policy that does
     * not exist is undefined too: `IssueCredential` then refuses to issue
     * (`MissingIssuancePolicy`).
     */
    async forConfiguration(
        tenantId: string,
        credentialConfigurationId: string,
    ): Promise<AppliedIssuancePolicyVersion | undefined> {
        const configuration = await this.configurations.findForTenant(
            tenantId,
            credentialConfigurationId,
        );
        if (!configuration?.policyId) return undefined;
        return (
            (await this.policies.current(tenantId, configuration.policyId)) ??
            undefined
        );
    }

    /**
     * The policies of the configurations that reference one.
     * @param preAuthorized - The offer uses the pre-authorized code flow.
     * @throws PresentationRequiredByPolicy for a pre-authorized offer of a
     * configuration whose policy requires a presentation
     */
    async execute(
        tenantId: string,
        credentialConfigurationIds: readonly string[],
        preAuthorized = false,
    ): Promise<SessionIssuancePolicy[]> {
        const ids = [...new Set(credentialConfigurationIds)];
        const policies = await Promise.all(
            ids.map((id) => this.forConfiguration(tenantId, id)),
        );
        const applied: SessionIssuancePolicy[] = [];
        for (const [index, policy] of policies.entries()) {
            if (!policy) continue;
            const credentialConfigurationId = ids[index];
            if (policy.requiredPresentationConfigId && preAuthorized) {
                throw new PresentationRequiredByPolicy(
                    credentialConfigurationId,
                    policy.id,
                );
            }
            applied.push(toSessionPolicy(credentialConfigurationId, policy));
        }
        return applied;
    }
}

export function toSessionPolicy(
    credentialConfigurationId: string,
    policy: AppliedIssuancePolicyVersion,
): SessionIssuancePolicy {
    return {
        credentialConfigurationId,
        policyId: policy.id,
        version: policy.version,
        oid: policy.oid,
    };
}

/**
 * The session's policies with `applied` replacing the entry of its
 * credential configuration.
 */
export function withSessionPolicy(
    recorded: readonly SessionIssuancePolicy[] | null | undefined,
    applied: SessionIssuancePolicy,
): SessionIssuancePolicy[] {
    return [
        ...(recorded ?? []).filter(
            (entry) =>
                entry.credentialConfigurationId !==
                applied.credentialConfigurationId,
        ),
        applied,
    ];
}
