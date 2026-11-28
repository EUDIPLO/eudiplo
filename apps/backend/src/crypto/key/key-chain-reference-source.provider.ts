import type { Provider } from "@nestjs/common";
import { getRepositoryToken } from "@nestjs/typeorm";
import type { ObjectLiteral, Repository } from "typeorm";
import { KeyChainReferences } from "./application/key-chain-references.js";
import { KeyChainSignedLifetimes } from "./application/key-chain-signed-lifetimes.js";
import type { KeyChainReferenceSource } from "./ports/key-chain-reference-source.js";
import type { SignedLifetimeSource } from "./ports/signed-lifetime-source.js";

/**
 * Provider that builds a reference source on the repository of `entity` and
 * registers it with {@link KeyChainReferences}, which the global `KeyModule`
 * provides. The module that lists it must import
 * `TypeOrmModule.forFeature([entity])`.
 */
export function provideKeyChainReferenceSource<Entity extends ObjectLiteral>(
    source: new (repository: Repository<Entity>) => KeyChainReferenceSource,
    entity: new () => Entity,
): Provider {
    return {
        provide: source,
        inject: [getRepositoryToken(entity), KeyChainReferences],
        useFactory: (
            repository: Repository<Entity>,
            references: KeyChainReferences,
        ) => {
            const instance = new source(repository);
            references.register(instance);
            return instance;
        },
    };
}

/**
 * Provider that builds a signed lifetime source on the repository of
 * `entity` and registers it with {@link KeyChainSignedLifetimes}, which the
 * global `KeyModule` provides. The module that lists it must import
 * `TypeOrmModule.forFeature([entity])`.
 */
export function provideSignedLifetimeSource<Entity extends ObjectLiteral>(
    source: new (repository: Repository<Entity>) => SignedLifetimeSource,
    entity: new () => Entity,
): Provider {
    return {
        provide: source,
        inject: [getRepositoryToken(entity), KeyChainSignedLifetimes],
        useFactory: (
            repository: Repository<Entity>,
            lifetimes: KeyChainSignedLifetimes,
        ) => {
            const instance = new source(repository);
            lifetimes.register(instance);
            return instance;
        },
    };
}
