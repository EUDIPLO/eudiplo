import { inspect } from "node:util";
import { beforeEach, describe, expect, it } from "vitest";
import {
    envSource,
    StubVaultSource,
} from "../../../../test/secrets/secret-test-sources.js";
import {
    SecretMissingError,
    SecretReferenceInvalidError,
    SecretReferenceRefusedError,
    SecretUnavailableError,
} from "../domain/secret-errors.js";
import type { SecretUse } from "../domain/secret-use.js";
import { SecretPolicy } from "./secret-policy.js";
import {
    DEFAULT_SECRET_RESOLVER_OPTIONS,
    SecretResolver,
} from "./secret-resolver.js";

const SHOP = "${vault:kv/eudiplo/acme/shop#token}";
const ref = (name: string) => `\${vault:kv/eudiplo/acme/${name}#token}`;
const use: SecretUse = {
    scope: { type: "tenant", tenantId: "acme" },
    field: "WebhookEndpoint:auth.config.value",
    destination: "https://shop.example/hook",
};

describe("SecretResolver", () => {
    let vaultSource: StubVaultSource;
    let now: number;
    let stale: string[];
    let resolver: SecretResolver;

    const create = (
        options: { maxEntries?: number; timeoutMs?: number } = {},
    ) => {
        const sources = [
            envSource({ EUDIPLO_ACME__TOKEN: "env-value" }),
            vaultSource,
        ];
        resolver = new SecretResolver(
            // Each tenant owns kv/eudiplo/<tenant>/ without a policy file.
            SecretPolicy.empty(sources),
            {
                ...DEFAULT_SECRET_RESOLVER_OPTIONS,
                ttlMs: 1_000,
                maxStaleMs: 10_000,
                cooldownMs: 500,
                ...options,
                now: () => now,
                onStale: (reference, cause) =>
                    stale.push(`${reference}: ${String(cause)}`),
            },
        );
    };

    beforeEach(() => {
        vaultSource = new StubVaultSource();
        vaultSource.values.set("kv/eudiplo/acme/shop#token", "v1");
        for (const name of ["a", "b", "c"])
            vaultSource.values.set(`kv/eudiplo/acme/${name}#token`, name);
        now = 0;
        stale = [];
        create();
    });

    it("resolves env and vault references", async () => {
        expect(
            (
                await resolver.resolve("${env:EUDIPLO_ACME__TOKEN}", use)
            ).reveal(),
        ).toBe("env-value");
        expect((await resolver.resolve(SHOP, use)).reveal()).toBe("v1");
    });

    it("refuses what the policy refuses, also once a value is cached", async () => {
        await resolver.resolve(SHOP, use);
        const other: SecretUse = {
            ...use,
            scope: { type: "tenant", tenantId: "other" },
        };
        await expect(resolver.resolve(SHOP, other)).rejects.toBeInstanceOf(
            SecretReferenceRefusedError,
        );
        await expect(resolver.resolve(SHOP, other)).rejects.toThrow(
            /^\$\{vault:kv\/eudiplo\/acme\/shop#token\} is refused: no grant of tenant 'other'/,
        );
        expect(vaultSource.reads).toBe(1);
    });

    it("refuses a reserved reference, also once its value is cached", async () => {
        await resolver.resolve(SHOP, use);
        resolver.reserve({ reservedFor: () => undefined });
        resolver.reserve({
            reservedFor: (reference) =>
                reference.source === "vault" && reference.path.endsWith("shop")
                    ? "KmsConfig"
                    : undefined,
        });

        await expect(resolver.resolve(SHOP, use)).rejects.toThrow(
            /keeps it to the fields of KmsConfig, not WebhookEndpoint:auth\.config\.value/,
        );
        expect(
            (
                await resolver.resolve(SHOP, {
                    ...use,
                    field: "KmsConfig:providers.*.vaultToken",
                })
            ).reveal(),
        ).toBe("v1");
        expect((await resolver.resolve(ref("a"), use)).reveal()).toBe("a");
        expect(vaultSource.reads).toBe(2);
    });

    it("refuses values that are no valid reference", async () => {
        await expect(resolver.resolve("plain", use)).rejects.toBeInstanceOf(
            SecretReferenceInvalidError,
        );
        await expect(
            resolver.resolve("${vault:kv/app}", use),
        ).rejects.toBeInstanceOf(SecretReferenceInvalidError);
        await expect(
            resolver.resolve("${required:x}", use),
        ).rejects.toBeInstanceOf(SecretReferenceRefusedError);
        await expect(
            resolver.check("${env:EUDIPLO_ACME__TOKEN}", use),
        ).resolves.toMatchObject({
            source: "env",
            variable: "EUDIPLO_ACME__TOKEN",
        });
    });

    it("reads again after the TTL and picks up a rotated value", async () => {
        await resolver.resolve(SHOP, use);
        vaultSource.values.set("kv/eudiplo/acme/shop#token", "v2");
        now = 999;
        expect((await resolver.resolve(SHOP, use)).reveal()).toBe("v1");
        now = 1_000;
        expect((await resolver.resolve(SHOP, use)).reveal()).toBe("v2");
        expect(vaultSource.reads).toBe(2);
    });

    it("asks the source once for concurrent uses", async () => {
        const values = await Promise.all([
            resolver.resolve(SHOP, use),
            resolver.resolve(SHOP, use),
            resolver.resolve(SHOP, use),
        ]);
        expect(values.map((value) => value.reveal())).toEqual([
            "v1",
            "v1",
            "v1",
        ]);
        expect(vaultSource.reads).toBe(1);
    });

    it("serves the last value while the source is down, within the stale window", async () => {
        await resolver.resolve(SHOP, use);
        vaultSource.failing = "all";
        now = 1_500;
        expect((await resolver.resolve(SHOP, use)).reveal()).toBe("v1");
        // During the cooldown the source is not asked; the value still serves.
        now = 1_800;
        expect((await resolver.resolve(SHOP, use)).reveal()).toBe("v1");
        expect(vaultSource.reads).toBe(2);
        expect(stale).toEqual([
            "${vault:kv/eudiplo/acme/shop#token}: Error: vault is down",
            "${vault:kv/eudiplo/acme/shop#token}: undefined",
        ]);
        // After TTL and stale window the use fails.
        now = 11_000;
        const failure = resolver.resolve(SHOP, use);
        await expect(failure).rejects.toBeInstanceOf(SecretUnavailableError);
        await expect(failure).rejects.toThrow(
            "${vault:kv/eudiplo/acme/shop#token} cannot be read: its source is unavailable",
        );
    });

    it("fails without a cached value while the source is down", async () => {
        vaultSource.failing = "all";
        await expect(resolver.resolve(SHOP, use)).rejects.toBeInstanceOf(
            SecretUnavailableError,
        );
        // Not asked again during the cooldown.
        await expect(resolver.resolve(SHOP, use)).rejects.toBeInstanceOf(
            SecretUnavailableError,
        );
        expect(vaultSource.reads).toBe(1);
        vaultSource.failing = false;
        now = 500;
        expect((await resolver.resolve(SHOP, use)).reveal()).toBe("v1");
    });

    it("holds back only the reference whose read failed", async () => {
        await resolver.resolve(ref("b"), use);
        vaultSource.failing = new Set(["kv/eudiplo/acme/a#token"]);
        await expect(resolver.resolve(ref("a"), use)).rejects.toBeInstanceOf(
            SecretUnavailableError,
        );
        // Other references are still read, cached or not.
        now = 1_000;
        expect((await resolver.resolve(ref("b"), use)).reveal()).toBe("b");
        expect((await resolver.resolve(ref("c"), use)).reveal()).toBe("c");
        expect(vaultSource.reads).toBe(4);
        expect(stale).toEqual([]);
    });

    it("gives up a read after the timeout, also when the source ignores it", async () => {
        create({ timeoutMs: 20 });
        await resolver.resolve(SHOP, use);
        vaultSource.hanging = true;
        now = 1_000;
        // Within the stale window: the last value, reported as stale.
        expect((await resolver.resolve(SHOP, use)).reveal()).toBe("v1");
        expect(stale).toEqual([
            "${vault:kv/eudiplo/acme/shop#token}: ReadTimeoutError: the source did not answer within 20 ms",
        ]);
        // The read was told to stop.
        expect(vaultSource.lastSignal?.aborted).toBe(true);
        expect(String(vaultSource.lastSignal?.reason)).toMatch(
            /ReadTimeoutError/,
        );
        // Nothing cached: the use fails instead of waiting.
        await expect(resolver.resolve(ref("a"), use)).rejects.toBeInstanceOf(
            SecretUnavailableError,
        );
        // During the cooldown the source is not asked again.
        await expect(resolver.resolve(ref("a"), use)).rejects.toBeInstanceOf(
            SecretUnavailableError,
        );
        expect(vaultSource.reads).toBe(3);
    });

    it("treats a read that throws instead of rejecting as a failed read", async () => {
        create({ timeoutMs: 20 });
        vaultSource.read = () => {
            throw new Error("thrown, not rejected");
        };
        await expect(resolver.resolve(SHOP, use)).rejects.toBeInstanceOf(
            SecretUnavailableError,
        );
        // The timer was cleared: nothing rejects after the timeout.
        await new Promise((resolve) => setTimeout(resolve, 40));
    });

    it("does not serve a value the source no longer holds", async () => {
        await resolver.resolve(SHOP, use);
        vaultSource.values.delete("kv/eudiplo/acme/shop#token");
        now = 1_000;
        await expect(resolver.resolve(SHOP, use)).rejects.toBeInstanceOf(
            SecretMissingError,
        );
        vaultSource.failing = "all";
        now = 2_000;
        await expect(resolver.resolve(SHOP, use)).rejects.toBeInstanceOf(
            SecretUnavailableError,
        );
    });

    it("keeps at most maxEntries values, dropping the least recently used", async () => {
        create({ maxEntries: 2 });
        await resolver.resolve(ref("a"), use);
        await resolver.resolve(ref("b"), use);
        await resolver.resolve(ref("a"), use);
        await resolver.resolve(ref("c"), use);
        expect(vaultSource.reads).toBe(3);
        await resolver.resolve(ref("a"), use);
        expect(vaultSource.reads).toBe(3);
        await resolver.resolve(ref("b"), use);
        expect(vaultSource.reads).toBe(4);
    });

    it("never puts a value into an error or the stale report", async () => {
        await resolver.resolve(SHOP, use);
        vaultSource.failing = "all";
        now = 1_500;
        await resolver.resolve(SHOP, use);
        now = 20_000;
        const error = await resolver.resolve(SHOP, use).catch((e) => e);
        expect(error).toBeInstanceOf(SecretUnavailableError);
        expect(inspect(error, { depth: 10 })).not.toContain("v1");
        expect(stale).toHaveLength(1);
        expect(stale.join()).not.toContain("v1");
    });

    describe("checkOwn", () => {
        const scope = "acme";
        const own = "${vault:kv/eudiplo/acme/kms#token}";
        const ownResolver = () =>
            new SecretResolver(
                SecretPolicy.empty([new StubVaultSource()]),
                DEFAULT_SECRET_RESOLVER_OPTIONS,
            );

        it("asks the registered reservations for every field", async () => {
            const resolver = ownResolver();
            resolver.reserve({ reservedFor: () => "KmsConfig" });

            await expect(
                resolver.checkOwn(own, scope, [
                    "KmsConfig:providers.*.vaultToken",
                    "WebhookEndpoint:auth.config.value",
                ]),
            ).rejects.toThrow(SecretReferenceRefusedError);
            await expect(
                resolver.checkOwn(own, scope, [
                    "KmsConfig:providers.*.vaultToken",
                ]),
            ).resolves.toBeUndefined();
        });

        it("has the reservations load the tenant's state before they answer", async () => {
            const resolver = ownResolver();
            const loaded: string[] = [];
            let kept = false;
            resolver.reserve({
                prepare: async (tenantId) => {
                    loaded.push(tenantId);
                    kept = true;
                },
                reservedFor: () => (kept ? "KmsConfig" : undefined),
            });

            await expect(
                resolver.checkOwn(own, scope, [
                    "WebhookEndpoint:auth.config.value",
                ]),
            ).rejects.toThrow(SecretReferenceRefusedError);
            expect(loaded).toEqual([scope]);
        });

        it("has the reservations load the tenant's state before check and resolveOwn too", async () => {
            const resolver = ownResolver();
            const loaded: string[] = [];
            let kept = false;
            resolver.reserve({
                prepare: async (tenantId) => {
                    loaded.push(tenantId);
                    kept = true;
                },
                reservedFor: () => (kept ? "KmsConfig" : undefined),
            });
            const use = {
                scope: { type: "tenant", tenantId: scope },
                field: "WebhookEndpoint:auth.config.value",
            } as const;

            await expect(resolver.check(own, use)).rejects.toThrow(
                SecretReferenceRefusedError,
            );
            await expect(resolver.resolveOwn(own, use)).rejects.toThrow(
                SecretReferenceRefusedError,
            );
            expect(loaded).toEqual([scope, scope]);
        });

        it("refuses a malformed reference as invalid", async () => {
            const resolver = ownResolver();

            await expect(
                resolver.checkOwn("${vault:kv}", scope, []),
            ).rejects.toThrow(SecretReferenceInvalidError);
            await expect(resolver.checkOwn("plain", scope, [])).rejects.toThrow(
                SecretReferenceInvalidError,
            );
        });
    });
});
