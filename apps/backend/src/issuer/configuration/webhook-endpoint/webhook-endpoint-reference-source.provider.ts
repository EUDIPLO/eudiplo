import type { Provider } from "@nestjs/common";
import { getRepositoryToken } from "@nestjs/typeorm";
import type { ObjectLiteral, Repository } from "typeorm";
import { WebhookEndpointReferences } from "./application/webhook-endpoint-references.js";
import type {
    WebhookEndpointConfigurationSource,
    WebhookEndpointReferenceSource,
} from "./ports/webhook-endpoint-reference-source.js";

/**
 * Provider that builds a source on the repository of `entity` and registers
 * it with {@link WebhookEndpointReferences}. The module that lists it must
 * import `WebhookEndpointModule` and `TypeOrmModule.forFeature([entity])`.
 * `token` differs per kind of source: with one token, a module that lists
 * both kinds for an entity would build and register only the second.
 */
function provideSource<Entity extends ObjectLiteral, Source>(
    entity: new () => Entity,
    token: string,
    source: (repository: Repository<Entity>) => Source,
    register: (references: WebhookEndpointReferences, source: Source) => void,
): Provider {
    return {
        provide: `${entity.name}${token}`,
        inject: [getRepositoryToken(entity), WebhookEndpointReferences],
        useFactory: (
            repository: Repository<Entity>,
            references: WebhookEndpointReferences,
        ) => {
            const instance = source(repository);
            register(references, instance);
            return instance;
        },
    };
}

/** For references that only say which side uses the endpoint, such as sessions. */
export function provideWebhookEndpointReferenceSource<
    Entity extends ObjectLiteral,
>(
    entity: new () => Entity,
    source: (repository: Repository<Entity>) => WebhookEndpointReferenceSource,
): Provider {
    return provideSource(
        entity,
        "WebhookEndpointReferenceSource",
        source,
        (references, instance) => references.register(instance),
    );
}

/** For configurations that name the endpoint, which also refuse deleting it. */
export function provideWebhookEndpointConfigurationSource<
    Entity extends ObjectLiteral,
>(
    entity: new () => Entity,
    source: (
        repository: Repository<Entity>,
    ) => WebhookEndpointConfigurationSource,
): Provider {
    return provideSource(
        entity,
        "WebhookEndpointConfigurationSource",
        source,
        (references, instance) => references.registerConfigurations(instance),
    );
}
