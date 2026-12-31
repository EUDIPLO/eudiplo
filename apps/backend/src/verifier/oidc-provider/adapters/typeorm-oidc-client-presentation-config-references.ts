import type { Repository } from "typeorm";
import type { PresentationConfigReference } from "../../presentations/domain/presentation-config-reference.js";
import type { PresentationConfigReferenceSource } from "../../presentations/ports/presentation-config-reference-source.js";
import type { OidcClientEntity } from "../entities/oidc-client.entity.js";

/** OpenID Connect clients of the tenant with a scope that names the presentation config. */
export class TypeOrmOidcClientPresentationConfigReferences
    implements PresentationConfigReferenceSource
{
    readonly kind = "OidcClient";

    constructor(private readonly repository: Repository<OidcClientEntity>) {}

    namesPresentationConfig(
        config: unknown,
        presentationConfigId: string,
    ): boolean {
        const scopes: unknown = (config as Partial<OidcClientEntity> | null)
            ?.scopes;
        return (
            Array.isArray(scopes) &&
            scopes.some(
                (scope) => scope?.presentationConfigId === presentationConfigId,
            )
        );
    }

    async findReferences(
        tenantId: string,
        presentationConfigId: string,
    ): Promise<PresentationConfigReference[]> {
        const clients = await this.repository.find({
            where: { tenantId },
            select: { id: true, name: true, scopes: true },
        });
        return clients
            .filter((client) =>
                this.namesPresentationConfig(client, presentationConfigId),
            )
            .map(({ id, name }) => ({
                kind: "OidcClient",
                id,
                description: name,
            }));
    }
}
