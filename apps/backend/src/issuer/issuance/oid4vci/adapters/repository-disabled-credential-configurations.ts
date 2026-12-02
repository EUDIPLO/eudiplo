import type { CredentialConfigurationRepository } from "../../../configuration/credentials/ports/credential-configuration.repository.js";
import type { DisabledCredentialConfigurations } from "../ports/disabled-credential-configurations.js";

export class RepositoryDisabledCredentialConfigurations
    implements DisabledCredentialConfigurations
{
    constructor(
        private readonly configurations: Pick<
            CredentialConfigurationRepository,
            "listForTenant"
        >,
    ) {}

    async disabledAmong(
        tenantId: string,
        ids: readonly string[],
    ): Promise<string[]> {
        const unique = [...new Set(ids)];
        if (unique.length === 0) return [];
        return (await this.configurations.listForTenant(tenantId, unique))
            .filter((configuration) => configuration.disabled)
            .map((configuration) => configuration.id)
            .sort((left, right) => left.localeCompare(right));
    }
}
