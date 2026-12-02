import { longestOfferCredentialLifetime } from "../../../configuration/credentials/domain/credential-lifetime.js";
import type { CredentialConfigurationRepository } from "../../../configuration/credentials/ports/credential-configuration.repository.js";
import type { IssuancePolicyLookup } from "../../../configuration/credentials/ports/issuance-policy-lookup.js";
import { CredentialLifetimeTooLong } from "../domain/credential-offer-errors.js";

/**
 * Checks the credential lifetimes an offer sets (`credentialLifetimeSeconds`)
 * against its credential configurations: each may only shorten the
 * configuration's lifetime and its issuance policy's maximum.
 */
export class ResolveSessionCredentialLifetimes {
    constructor(
        private readonly configurations: Pick<
            CredentialConfigurationRepository,
            "findForTenant"
        >,
        private readonly policies: IssuancePolicyLookup,
    ) {}

    /**
     * @returns the lifetimes to record on the session, or undefined when the
     * offer sets none
     * @throws CredentialLifetimeTooLong for a lifetime longer than allowed
     */
    async execute(
        tenantId: string,
        lifetimes: Readonly<Record<string, number>> | undefined,
    ): Promise<Record<string, number> | undefined> {
        const entries = Object.entries(lifetimes ?? {});
        if (entries.length === 0) return undefined;
        for (const [credentialConfigurationId, seconds] of entries) {
            const configuration = await this.configurations.findForTenant(
                tenantId,
                credentialConfigurationId,
            );
            // An unknown configuration is refused with the offer itself.
            if (!configuration) continue;
            const policy = configuration.policyId
                ? await this.policies.current(tenantId, configuration.policyId)
                : null;
            const longest = longestOfferCredentialLifetime(
                configuration,
                policy?.maxCredentialLifetimeSeconds,
            );
            if (longest !== undefined && seconds > longest) {
                throw new CredentialLifetimeTooLong(
                    credentialConfigurationId,
                    seconds,
                    longest,
                );
            }
        }
        return Object.fromEntries(entries);
    }
}
