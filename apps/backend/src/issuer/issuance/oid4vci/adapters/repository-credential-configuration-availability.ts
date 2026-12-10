import type { CredentialConfigurationRepository } from "../../../configuration/credentials/ports/credential-configuration.repository.js";
import type { DisabledCredentialConfigurations } from "../ports/disabled-credential-configurations.js";
import type { UnknownCredentialConfigurations } from "../ports/unknown-credential-configurations.js";

/**
 * Which of a tenant's credential configurations are disabled, and which IDs
 * name no enabled configuration, from one lookup of the named IDs.
 */
export class RepositoryCredentialConfigurationAvailability
    implements DisabledCredentialConfigurations, UnknownCredentialConfigurations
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
        return (await this.lookUp(tenantId, ids)).configurations
            .filter((configuration) => configuration.disabled)
            .map((configuration) => configuration.id)
            .sort((left, right) => left.localeCompare(right));
    }

    async unknownAmong(
        tenantId: string,
        ids: readonly string[],
    ): Promise<string[]> {
        const { unique, configurations } = await this.lookUp(tenantId, ids);
        const known = new Set(
            configurations
                .filter((configuration) => !configuration.disabled)
                .map((configuration) => configuration.id),
        );
        return unique.filter((id) => !known.has(id));
    }

    private async lookUp(tenantId: string, ids: readonly string[]) {
        const unique = [...new Set(ids)];
        return {
            unique,
            configurations:
                unique.length === 0
                    ? []
                    : await this.configurations.listForTenant(tenantId, unique),
        };
    }
}
