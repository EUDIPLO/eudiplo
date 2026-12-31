import type { FindOptionsSelect, FindOptionsWhere, Repository } from "typeorm";
import type { WebhookEndpointReferenceKind } from "../domain/webhook-endpoint-reference.js";
import type { WebhookEndpointConfigurationSource } from "../ports/webhook-endpoint-reference-source.js";

/** Configurations of `kind` that name the endpoint in `webhookEndpointId`. */
export function configurationsOf<
    Entity extends {
        id: string;
        tenantId: string;
        description?: string | null;
        webhookEndpointId?: string | null;
    },
>(kind: WebhookEndpointReferenceKind) {
    return (
        repository: Repository<Entity>,
    ): WebhookEndpointConfigurationSource =>
        async (tenantId, webhookEndpointId) =>
            (
                await repository.find({
                    where: {
                        tenantId,
                        webhookEndpointId,
                    } as FindOptionsWhere<Entity>,
                    select: {
                        id: true,
                        description: true,
                    } as FindOptionsSelect<Entity>,
                })
            ).map(({ id, description }) => ({
                kind,
                id,
                description: description ?? undefined,
            }));
}
