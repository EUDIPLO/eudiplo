import { describe, expect, it } from "vitest";
import { KeyChainSignedLifetimes } from "./key-chain-signed-lifetimes.js";

const keyChain = { tenantId: "acme", id: "signing", isTenantDefault: false };

describe("KeyChainSignedLifetimes", () => {
    it("returns the longest lifetime over all sources", async () => {
        const lifetimes = new KeyChainSignedLifetimes();
        lifetimes.register({ longestLifetimeSeconds: async () => 3600 });
        lifetimes.register({ longestLifetimeSeconds: async () => undefined });
        lifetimes.register({ longestLifetimeSeconds: async () => 86_400 });

        await expect(lifetimes.longestLifetimeSeconds(keyChain)).resolves.toBe(
            86_400,
        );
    });

    it("returns undefined without a source that configures a lifetime", async () => {
        const lifetimes = new KeyChainSignedLifetimes();
        lifetimes.register({ longestLifetimeSeconds: async () => undefined });

        await expect(
            lifetimes.longestLifetimeSeconds(keyChain),
        ).resolves.toBeUndefined();
    });
});
