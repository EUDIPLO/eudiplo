import type { Repository } from "typeorm";
import type { PresentationConfigReference } from "../../../../verifier/presentations/domain/presentation-config-reference.js";
import type { PresentationConfigReferenceSource } from "../../../../verifier/presentations/ports/presentation-config-reference-source.js";
import type { CredentialConfig } from "../entities/credential.entity.js";
import { IaeActionType } from "../entities/iae-action.dto.js";

/**
 * Credential configs of the tenant with an `openid4vp_presentation` step in
 * `iaeActions` that names the presentation config.
 */
export class TypeOrmCredentialConfigPresentationConfigReferences
    implements PresentationConfigReferenceSource
{
    readonly kind = "CredentialConfig";

    constructor(private readonly repository: Repository<CredentialConfig>) {}

    namesPresentationConfig(
        config: unknown,
        presentationConfigId: string,
    ): boolean {
        const actions: unknown = (config as Partial<CredentialConfig> | null)
            ?.iaeActions;
        return (
            Array.isArray(actions) &&
            actions.some(
                (action) =>
                    action?.type === IaeActionType.OPENID4VP_PRESENTATION &&
                    action.presentationConfigId === presentationConfigId,
            )
        );
    }

    async findReferences(
        tenantId: string,
        presentationConfigId: string,
    ): Promise<PresentationConfigReference[]> {
        const configs = await this.repository.find({
            where: { tenantId },
            select: { id: true, description: true, iaeActions: true },
        });
        return configs
            .filter((config) =>
                this.namesPresentationConfig(config, presentationConfigId),
            )
            .map(({ id, description }) => ({
                kind: "CredentialConfig",
                id,
                description: description ?? undefined,
            }));
    }
}
