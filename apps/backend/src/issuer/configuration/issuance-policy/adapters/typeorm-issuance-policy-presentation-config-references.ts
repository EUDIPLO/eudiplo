import type { Repository } from "typeorm";
import type { PresentationConfigReference } from "../../../../verifier/presentations/domain/presentation-config-reference.js";
import type { PresentationConfigReferenceSource } from "../../../../verifier/presentations/ports/presentation-config-reference-source.js";
import type { IssuancePolicyEntity } from "../entities/issuance-policy.entity.js";

/**
 * Issuance policies of the tenant whose current version requires the
 * presentation config. Earlier versions do not count: they are kept for the
 * record and bind no configuration.
 */
export class TypeOrmIssuancePolicyPresentationConfigReferences
    implements PresentationConfigReferenceSource
{
    readonly kind = "IssuancePolicy";

    constructor(
        private readonly repository: Repository<IssuancePolicyEntity>,
    ) {}

    namesPresentationConfig(
        config: unknown,
        presentationConfigId: string,
    ): boolean {
        return (
            (config as Partial<IssuancePolicyEntity> | null)?.rules
                ?.requiredPresentationConfigId === presentationConfigId
        );
    }

    async findReferences(
        tenantId: string,
        presentationConfigId: string,
    ): Promise<PresentationConfigReference[]> {
        const policies = await this.repository.find({
            where: { tenantId },
            select: { id: true, description: true, rules: true },
        });
        return policies
            .filter((policy) =>
                this.namesPresentationConfig(policy, presentationConfigId),
            )
            .map(({ id, description }) => ({
                kind: "IssuancePolicy",
                id,
                description: description ?? undefined,
            }));
    }
}
