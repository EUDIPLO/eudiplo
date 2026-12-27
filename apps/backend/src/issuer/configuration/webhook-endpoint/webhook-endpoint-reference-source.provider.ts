import type { Provider } from "@nestjs/common";
import { getRepositoryToken } from "@nestjs/typeorm";
import type { ObjectLiteral, Repository } from "typeorm";
import { WebhookEndpointReferences } from "./application/webhook-endpoint-references.js";
import type { WebhookEndpointReferenceSource } from "./ports/webhook-endpoint-reference-source.js";

/**
 * Provider that builds a reference source on the repository of `entity` and
 * registers it with {@link WebhookEndpointReferences}. The module that lists
 * it must import `WebhookEndpointModule` and
 * `TypeOrmModule.forFeature([entity])`.
 */
export function provideWebhookEndpointReferenceSource<
    Entity extends ObjectLiteral,
>(
    entity: new () => Entity,
    source: (repository: Repository<Entity>) => WebhookEndpointReferenceSource,
): Provider {
    return {
        provide: `${entity.name}WebhookEndpointReferenceSource`,
        inject: [getRepositoryToken(entity), WebhookEndpointReferences],
        useFactory: (
            repository: Repository<Entity>,
            references: WebhookEndpointReferences,
        ) => {
            const instance = source(repository);
            references.register(instance);
            return instance;
        },
    };
}
