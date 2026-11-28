import { describe, expect, it } from "vitest";
import { KeyChainSignedLifetimes } from "./application/key-chain-signed-lifetimes.js";
import { provideSignedLifetimeSource } from "./key-chain-reference-source.provider.js";

class Entity {}

class Source {
    constructor(readonly repository: unknown) {}
    async longestLifetimeSeconds() {
        return 3600;
    }
}

describe("provideSignedLifetimeSource", () => {
    it("builds the source on the repository and registers it, so that rotation sees its lifetimes", async () => {
        const provider = provideSignedLifetimeSource(
            Source as never,
            Entity,
        ) as {
            provide: unknown;
            useFactory: (
                repository: unknown,
                lifetimes: KeyChainSignedLifetimes,
            ) => Source;
        };
        const lifetimes = new KeyChainSignedLifetimes();
        const repository = {};

        const source = provider.useFactory(repository, lifetimes);

        expect(provider.provide).toBe(Source);
        expect(source.repository).toBe(repository);
        await expect(
            lifetimes.longestLifetimeSeconds({
                tenantId: "acme",
                id: "signing",
                isTenantDefault: false,
            }),
        ).resolves.toBe(3600);
    });
});
