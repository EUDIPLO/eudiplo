import { Injectable } from "@nestjs/common";
import type {
    SignedLifetimeSource,
    SigningKeyChain,
} from "../ports/signed-lifetime-source.js";

/**
 * Collects the longest lifetime of what a key chain signs. A signing
 * certificate must outlive everything its key signs, so key rotation starts
 * before the active certificate has less validity left than this lifetime.
 * The features that own the signing configurations register a source.
 */
@Injectable()
export class KeyChainSignedLifetimes {
    private readonly sources: SignedLifetimeSource[] = [];

    register(source: SignedLifetimeSource): void {
        this.sources.push(source);
    }

    /** The longest lifetime in seconds over all sources, undefined without one. */
    async longestLifetimeSeconds(
        keyChain: SigningKeyChain,
    ): Promise<number | undefined> {
        const lifetimes = await Promise.all(
            this.sources.map((source) =>
                source.longestLifetimeSeconds(keyChain),
            ),
        );
        return lifetimes.reduce<number | undefined>(
            (longest, lifetime) =>
                lifetime !== undefined &&
                (longest === undefined || lifetime > longest)
                    ? lifetime
                    : longest,
            undefined,
        );
    }
}
