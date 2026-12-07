import type { SessionCredentialConfigVersion } from "../../../../session/domain/session-data.js";
import { CredentialConfigurationDisabled } from "../../../configuration/credentials/domain/credential-configuration.js";
import type { CredentialConfigurationRepository } from "../../../configuration/credentials/ports/credential-configuration.repository.js";

/**
 * The current versions of the credential configurations of a new offer, as
 * the session records them. Refuses an offer of a disabled configuration.
 */
export class ResolveSessionCredentialConfigVersions {
    constructor(
        private readonly configurations: Pick<
            CredentialConfigurationRepository,
            "listForTenant"
        >,
    ) {}

    /**
     * Unknown IDs are left out: the offer refuses them when it is encoded.
     * @throws CredentialConfigurationDisabled naming every disabled one
     */
    async execute(
        tenantId: string,
        credentialConfigurationIds: readonly string[],
    ): Promise<SessionCredentialConfigVersion[]> {
        const ids = [...new Set(credentialConfigurationIds)];
        const configurations = new Map(
            (await this.configurations.listForTenant(tenantId, ids)).map(
                (configuration) => [configuration.id, configuration],
            ),
        );
        const disabled = ids.filter((id) => configurations.get(id)?.disabled);
        if (disabled.length > 0) {
            throw new CredentialConfigurationDisabled(disabled);
        }
        return ids.flatMap((id) => {
            const configuration = configurations.get(id);
            return configuration
                ? [
                      {
                          credentialConfigurationId: id,
                          version: configuration.version ?? 1,
                      },
                  ]
                : [];
        });
    }
}
