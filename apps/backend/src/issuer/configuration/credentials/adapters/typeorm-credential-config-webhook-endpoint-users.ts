import type { Repository } from "typeorm";
import type { ConfigurationSide } from "../../../../auth/domain/configuration-side.js";
import type { WebhookEndpointUserSource } from "../../webhook-endpoint/ports/webhook-endpoint-user-source.js";
import type { CredentialConfig } from "../entities/credential.entity.js";

/** The issuance side, when a credential config of the tenant names the endpoint. */
export class TypeOrmCredentialConfigWebhookEndpointUsers
    implements WebhookEndpointUserSource
{
    constructor(private readonly repository: Repository<CredentialConfig>) {}

    async sidesUsing(
        tenantId: string,
        endpointId: string,
    ): Promise<ConfigurationSide[]> {
        return (await this.repository.existsBy({
            tenantId,
            webhookEndpointId: endpointId,
        }))
            ? ["issuance"]
            : [];
    }
}
