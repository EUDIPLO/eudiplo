import type { Repository } from "typeorm";
import { DEFAULT_BUILT_IN_AUTHORIZATION_SERVER_ID } from "../../issuance/domain/issuance-configuration.js";
import type { IssuanceConfig } from "../../issuance/entities/issuance-config.entity.js";
import type { AuthorizationServerIds } from "../ports/authorization-server-ids.js";

/**
 * Reads the issuance configuration directly, so that the module that owns
 * it can depend on the credential configurations.
 */
export class TypeOrmAuthorizationServerIds implements AuthorizationServerIds {
    constructor(private readonly issuanceConfigs: Repository<IssuanceConfig>) {}

    async forTenant(tenantId: string): Promise<string[]> {
        const stored = await this.issuanceConfigs.findOneBy({ tenantId });
        return stored
            ? (stored.authorizationServers ?? []).map(({ id }) => id)
            : [DEFAULT_BUILT_IN_AUTHORIZATION_SERVER_ID];
    }
}
