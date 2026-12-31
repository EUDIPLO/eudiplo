import type { Repository } from "typeorm";
import type { PresentationConfigReference } from "../../../../verifier/presentations/domain/presentation-config-reference.js";
import type { PresentationConfigReferenceSource } from "../../../../verifier/presentations/ports/presentation-config-reference-source.js";
import type { IssuanceConfig } from "../entities/issuance-config.entity.js";

/**
 * The tenant's issuance configuration, when an `oid4vp` authorization server,
 * also a disabled one, names the presentation config.
 */
export class TypeOrmIssuanceConfigPresentationConfigReferences
    implements PresentationConfigReferenceSource
{
    readonly kind = "IssuanceConfig";

    constructor(private readonly repository: Repository<IssuanceConfig>) {}

    namesPresentationConfig(
        config: unknown,
        presentationConfigId: string,
    ): boolean {
        const servers: unknown = (config as Partial<IssuanceConfig> | null)
            ?.authorizationServers;
        return (
            Array.isArray(servers) &&
            servers.some(
                (server) =>
                    server?.type === "oid4vp" &&
                    server.presentationConfigId === presentationConfigId,
            )
        );
    }

    async findReferences(
        tenantId: string,
        presentationConfigId: string,
    ): Promise<PresentationConfigReference[]> {
        const config = await this.repository.findOne({
            where: { tenantId },
            select: { tenantId: true, authorizationServers: true },
        });
        return this.namesPresentationConfig(config, presentationConfigId)
            ? [{ kind: "IssuanceConfig" }]
            : [];
    }
}
