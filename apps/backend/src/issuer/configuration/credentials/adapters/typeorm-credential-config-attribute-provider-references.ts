import { IsNull, Not, type Repository } from "typeorm";
import type { AttributeProviderReference } from "../../attribute-provider/domain/attribute-provider-reference.js";
import type { AttributeProviderReferenceSource } from "../../attribute-provider/ports/attribute-provider-reference-source.js";
import type { CredentialConfig } from "../entities/credential.entity.js";

/**
 * Credential configs of the tenant that name the provider: as
 * `attributeProviderId` or as a source of their claim source rules.
 */
export class TypeOrmCredentialConfigAttributeProviderReferences
    implements AttributeProviderReferenceSource
{
    constructor(private readonly repository: Repository<CredentialConfig>) {}

    async findReferences(
        tenantId: string,
        providerId: string,
    ): Promise<AttributeProviderReference[]> {
        const named = await this.repository.find({
            where: { tenantId, attributeProviderId: providerId },
            select: { id: true, description: true },
            order: { id: "ASC" },
        });
        // The rules are JSON; they are read and matched here, which works
        // the same on SQLite and PostgreSQL.
        const withRules = await this.repository.find({
            where: { tenantId, claimSources: Not(IsNull()) },
            select: { id: true, description: true, claimSources: true },
            order: { id: "ASC" },
        });
        const sourcing = withRules.filter((config) =>
            config.claimSources?.claims.some((rule) =>
                rule.sources.some(
                    (source) =>
                        source.type === "attributeProvider" &&
                        source.id === providerId,
                ),
            ),
        );
        const byId = new Map(
            [...named, ...sourcing].map((config) => [config.id, config]),
        );
        return [...byId.values()]
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((config) => ({
                kind: "CredentialConfig",
                id: config.id,
                description: config.description ?? undefined,
            }));
    }
}
