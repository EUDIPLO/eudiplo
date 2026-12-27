import type { FindOptionsWhere, Repository } from "typeorm";
import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";
import type { WebhookEndpointReferenceSource } from "../ports/webhook-endpoint-reference-source.js";

/** Configurations of `side` that name the endpoint in `webhookEndpointId`. */
export function configurationsOf<
    Entity extends { tenantId: string; webhookEndpointId?: string | null },
>(side: ConfigurationSide) {
    return (repository: Repository<Entity>): WebhookEndpointReferenceSource =>
        async (tenantId, webhookEndpointId) =>
            (await repository.existsBy({
                tenantId,
                webhookEndpointId,
            } as FindOptionsWhere<Entity>))
                ? [side]
                : [];
}
