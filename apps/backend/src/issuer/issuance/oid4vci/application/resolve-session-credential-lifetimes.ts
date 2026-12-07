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
        const longest = await Promise.all(
            entries.map(([credentialConfigurationId]) =>
                this.longest(tenantId, credentialConfigurationId),
            ),
        );
        for (const [
            index,
            [credentialConfigurationId, seconds],
        ] of entries.entries()) {
            const limit = longest[index];
            if (limit !== undefined && seconds > limit) {
                throw new CredentialLifetimeTooLong(
                    credentialConfigurationId,
                    seconds,
                    limit,
                );
            }
        }
        return Object.fromEntries(entries);
    }

    /**
     * The longest lifetime an offer may set for the configuration; undefined
     * when nothing limits it or the configuration does not exist (an unknown
     * configuration is refused with the offer itself).
     */
    private async longest(
        tenantId: string,
        credentialConfigurationId: string,
    ): Promise<number | undefined> {
        const configuration = await this.configurations.findForTenant(
            tenantId,
            credentialConfigurationId,
        );
        if (!configuration) return undefined;
        const policy = configuration.policyId
            ? await this.policies.current(tenantId, configuration.policyId)
            : null;
        return longestOfferCredentialLifetime(
            configuration,
            policy?.maxCredentialLifetimeSeconds,
        );
    }
}
