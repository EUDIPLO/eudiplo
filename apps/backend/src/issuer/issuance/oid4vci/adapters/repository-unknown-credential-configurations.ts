import type { CredentialConfigurationRepository } from "../../../configuration/credentials/ports/credential-configuration.repository.js";
import type { UnknownCredentialConfigurations } from "../ports/unknown-credential-configurations.js";

export class RepositoryUnknownCredentialConfigurations
    implements UnknownCredentialConfigurations
{
    constructor(
        private readonly configurations: Pick<
            CredentialConfigurationRepository,
            "listForTenant"
        >,
    ) {}

    async unknownAmong(
        tenantId: string,
        ids: readonly string[],
    ): Promise<string[]> {
        const unique = [...new Set(ids)];
        if (unique.length === 0) return [];
        const known = new Set(
            (await this.configurations.listForTenant(tenantId, unique))
                .filter((configuration) => !configuration.disabled)
                .map((configuration) => configuration.id),
        );
        return unique.filter((id) => !known.has(id));
    }
}
