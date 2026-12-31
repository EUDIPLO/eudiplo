import type { Provider } from "@nestjs/common";
import { getRepositoryToken } from "@nestjs/typeorm";
import type { ObjectLiteral, Repository } from "typeorm";
import { PresentationConfigReferences } from "../application/presentation-config-references.js";
import type { PresentationConfigReferenceSource } from "../ports/presentation-config-reference-source.js";

/**
 * Provider that builds a reference source on the repository of `entity` and
 * registers it with {@link PresentationConfigReferences}. The module that
 * lists it must import `PresentationsModule` and
 * `TypeOrmModule.forFeature([entity])`.
 */
export function providePresentationConfigReferenceSource<
    Entity extends ObjectLiteral,
>(
    source: new (
        repository: Repository<Entity>,
    ) => PresentationConfigReferenceSource,
    entity: new () => Entity,
): Provider {
    return {
        provide: source,
        inject: [getRepositoryToken(entity), PresentationConfigReferences],
        useFactory: (
            repository: Repository<Entity>,
            references: PresentationConfigReferences,
        ) => {
            const instance = new source(repository);
            references.register(instance);
            return instance;
        },
    };
}
