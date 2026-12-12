import type { Repository } from "typeorm";
import type { IssuanceConfig } from "../../configuration/issuance/entities/issuance-config.entity.js";
import type { AuthenticSourceConfig } from "../../configuration/issuance/schemas/authentic-source.schema.js";
import type { AuthenticSourceConfigs } from "../ports/authentic-source-configs.js";

/** The authentic sources of the tenant's issuance configuration. */
export class IssuanceConfigAuthenticSourceConfigs
    implements AuthenticSourceConfigs
{
    constructor(private readonly configs: Repository<IssuanceConfig>) {}

    async find(
        tenantId: string,
        sourceId: string,
    ): Promise<AuthenticSourceConfig | undefined> {
        const config = await this.configs.findOne({
            where: { tenantId },
            select: { tenantId: true, authenticSources: true },
        });
        return (config?.authenticSources ?? []).find(
            (source) => source.id === sourceId,
        ) as AuthenticSourceConfig | undefined;
    }
}
