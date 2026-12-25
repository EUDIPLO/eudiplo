import type { Provider } from "@nestjs/common";
import { getRepositoryToken } from "@nestjs/typeorm";
import type { ObjectLiteral, Repository } from "typeorm";
import { WebhookEndpointUsers } from "./application/webhook-endpoint-users.js";
import type { WebhookEndpointUserSource } from "./ports/webhook-endpoint-user-source.js";

/**
 * Provider that builds a user source on the repository of `entity` and
 * registers it with {@link WebhookEndpointUsers}. The module that lists it
 * must import `WebhookEndpointModule` and
 * `TypeOrmModule.forFeature([entity])`.
 */
export function provideWebhookEndpointUserSource<Entity extends ObjectLiteral>(
    source: new (repository: Repository<Entity>) => WebhookEndpointUserSource,
    entity: new () => Entity,
): Provider {
    return {
        provide: source,
        inject: [getRepositoryToken(entity), WebhookEndpointUsers],
        useFactory: (
            repository: Repository<Entity>,
            users: WebhookEndpointUsers,
        ) => {
            const instance = new source(repository);
            users.register(instance);
            return instance;
        },
    };
}
