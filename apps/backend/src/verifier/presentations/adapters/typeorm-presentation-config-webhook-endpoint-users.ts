import type { Repository } from "typeorm";
import type { ConfigurationSide } from "../../../auth/domain/configuration-side.js";
import type { WebhookEndpointUserSource } from "../../../issuer/configuration/webhook-endpoint/ports/webhook-endpoint-user-source.js";
import type { PresentationConfig } from "../entities/presentation-config.entity.js";

/** The presentation side, when a presentation config of the tenant names the endpoint. */
export class TypeOrmPresentationConfigWebhookEndpointUsers
    implements WebhookEndpointUserSource
{
    constructor(private readonly repository: Repository<PresentationConfig>) {}

    async sidesUsing(
        tenantId: string,
        endpointId: string,
    ): Promise<ConfigurationSide[]> {
        return (await this.repository.existsBy({
            tenantId,
            webhookEndpointId: endpointId,
        }))
            ? ["presentation"]
            : [];
    }
}
