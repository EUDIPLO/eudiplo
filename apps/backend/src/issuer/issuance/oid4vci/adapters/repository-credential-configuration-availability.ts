import type { CredentialConfigurationRepository } from "../../../configuration/credentials/ports/credential-configuration.repository.js";
import type { CredentialConfigurationScope } from "../authorization/domain/requested-scope.js";
import type { BoundCredentialConfiguration } from "../domain/credential-authorization-servers.js";
import type { DisabledCredentialConfigurations } from "../ports/disabled-credential-configurations.js";
import type { UnknownCredentialConfigurations } from "../ports/unknown-credential-configurations.js";

/**
 * Which of a tenant's credential configurations are disabled, which IDs name
 * no enabled configuration, which scopes the enabled ones have, which need
 * interactive authorization, and which name their authorization servers.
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

    async scopes(tenantId: string): Promise<CredentialConfigurationScope[]> {
        const configurations =
            await this.configurations.listForTenant(tenantId);
        return configurations.flatMap(({ id, disabled, config }) =>
            !disabled && config.scope ? [{ id, scope: config.scope }] : [],
        );
    }

    async withInteractiveSteps(
        tenantId: string,
        ids: readonly string[],
    ): Promise<string[]> {
        return (await this.lookUp(tenantId, ids)).configurations
            .filter((configuration) => configuration.iaeActions?.length)
            .map((configuration) => configuration.id)
            .sort((left, right) => left.localeCompare(right));
    }

    async boundAmong(
        tenantId: string,
        ids: readonly string[],
    ): Promise<BoundCredentialConfiguration[]> {
        return (await this.lookUp(tenantId, ids)).configurations.flatMap(
            ({ id, authorizationServers }) =>
                authorizationServers
                    ? [{ id, authorizationServers: [...authorizationServers] }]
                    : [],
        );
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
