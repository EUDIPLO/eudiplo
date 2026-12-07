import { tenantVariablePrefix } from "@eudiplo/config-format/tenant-placeholders.js";
import { Logger } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import {
    envSource,
    secretSourceOwners,
    stubSecretReferences,
} from "../../../../../test/secrets/secret-test-sources.js";
import { memorySecretStore } from "../../../../../test/secrets/tenant-secret-test-store.js";
import { SecretPolicy } from "../../../../platform/secrets/application/secret-policy.js";
import { SecretReferences } from "../../../../platform/secrets/application/secret-references.js";
import {
    DEFAULT_SECRET_RESOLVER_OPTIONS,
    SecretResolver,
} from "../../../../platform/secrets/application/secret-resolver.js";
import {
    SecretReferenceInvalidError,
    SecretUnavailableError,
} from "../../../../platform/secrets/domain/secret-errors.js";
import { SecretFieldValues } from "../../../../platform/secrets/tenant-secrets/application/secret-field-values.js";
import type { KmsProviderConfig } from "../../schemas/kms-config.schema.js";
import type { KmsAdapter } from "../kms-adapter.js";
import { KmsCredentialError } from "../kms-credential-error.js";
import { kmsCredentialUse } from "../kms-credential-references.js";
import { ReferencedKmsAdapter } from "./referenced-kms-adapter.js";

const reference = "${env:EUDIPLO_ACME__VAULT_TOKEN}";
const provider = {
    id: "acme-vault",
    type: "vault",
    vaultUrl: "https://vault.example",
    vaultToken: reference,
} as unknown as KmsProviderConfig;

/**
 * @param ownVariables whether the tenant has its prefix: without it, as for
 * two tenants whose IDs map to the same prefix, the reference is refused.
 */
function setup(ownVariables = true, hideReasons = false, failBuild = false) {
    const environment: Record<string, string> = {
        EUDIPLO_ACME__VAULT_TOKEN: "first",
    };
    let now = 0;
    const secrets = new SecretReferences(
        new SecretResolver(
            SecretPolicy.create({}, [envSource(environment)], {
                prefix: (tenantId) =>
                    ownVariables ? tenantVariablePrefix(tenantId) : undefined,
            }),
            {
                ...DEFAULT_SECRET_RESOLVER_OPTIONS,
                ttlMs: 1_000,
                now: () => now,
            },
        ),
    );
    const built: { token: string; adapter: KmsAdapter }[] = [];
    const build = (config: KmsProviderConfig): KmsAdapter => {
        if (failBuild && built.length > 0)
            throw new Error("the adapter does not start");
        const token = (config as unknown as { vaultToken: string }).vaultToken;
        const adapter = {
            providerId: config.id,
            type: config.type,
            capabilities: {
                canCreate: true,
                canImport: false,
                canDelete: true,
                supportedAlgs: ["ES256"],
                defaultAlg: "ES256",
            },
            generateKey: vi.fn(),
            importKey: vi.fn(),
            sign: vi.fn(async () => new TextEncoder().encode(token)),
            deleteKey: vi.fn(),
            health: vi.fn(async () => ({ ok: true })),
            dispose: vi.fn(),
        } as unknown as KmsAdapter;
        built.push({ token, adapter });
        return adapter;
    };
    const retired: KmsAdapter[] = [];
    const adapter = new ReferencedKmsAdapter(
        provider,
        [{ path: ["vaultToken"], value: reference }],
        (path) =>
            kmsCredentialUse(
                { type: "tenant", tenantId: "acme" },
                provider,
                path,
            ),
        secrets,
        build,
        (old) => retired.push(old),
        hideReasons,
    );
    const sign = async () =>
        new TextDecoder().decode(
            await adapter.sign(
                { publicJwk: {}, alg: "ES256" },
                new Uint8Array(),
            ),
        );
    return {
        adapter,
        secrets,
        built,
        retired,
        sign,
        environment,
        advance: (ms: number) => {
            now += ms;
        },
    };
}

describe("ReferencedKmsAdapter", () => {
    it("takes what needs no credential from the unresolved provider", () => {
        const { adapter, built } = setup();
        expect(adapter.providerId).toBe("acme-vault");
        expect(adapter.capabilities.defaultAlg).toBe("ES256");
        // The probe got the reference, never a value.
        expect(built.map((entry) => entry.token)).toEqual([reference]);
    });

    it("builds the adapter from the value when used, and reuses it", async () => {
        const { sign, built } = setup();
        expect(await sign()).toBe("first");
        expect(await sign()).toBe("first");
        expect(built.map((entry) => entry.token)).toEqual([reference, "first"]);
    });

    it("builds one adapter for concurrent operations", async () => {
        const { sign, built, retired } = setup();
        expect(await Promise.all([sign(), sign(), sign()])).toEqual([
            "first",
            "first",
            "first",
        ]);
        expect(built.map((entry) => entry.token)).toEqual([reference, "first"]);
        expect(retired).toEqual([]);
    });

    it("rebuilds the adapter when the value rotates and retires the old one", async () => {
        const { sign, built, retired, environment, advance } = setup();
        await sign();
        environment.EUDIPLO_ACME__VAULT_TOKEN = "second";
        // Within the resolver's cache time, the old value is still used.
        expect(await sign()).toBe("first");
        advance(1_000);
        expect(await sign()).toBe("second");
        expect(built.map((entry) => entry.token)).toEqual([
            reference,
            "first",
            "second",
        ]);
        expect(retired).toEqual([built[1].adapter]);
    });

    it("fails the operation, not the provider, for a refused reference", async () => {
        const { adapter, sign, built } = setup(false);
        const error = await sign().catch((e: unknown) => e);
        // The error names the provider only; its cause has the reason.
        expect(error).toBeInstanceOf(KmsCredentialError);
        expect(error).toMatchObject({
            providerId: "acme-vault",
            kind: "refused",
        });
        expect((error as Error).message).not.toContain(reference);
        expect(((error as Error).cause as Error).message).toMatch(/refused/);
        // The health says the same: read-only roles may call it.
        const health = await adapter.health();
        expect(health).toEqual({ ok: false, error: (error as Error).message });
        expect(health.error).toMatch(/'acme-vault' cannot be used/);
        expect(health.error).not.toContain("EUDIPLO_ACME__VAULT_TOKEN");
        expect(health.error).not.toMatch(/no grant|tenant 'acme'/);
        expect(built).toHaveLength(1);
    });

    it("fails closed once a secret of the tenant reads the credential's source, logging no value", async () => {
        const warn = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);
        try {
            const { sign, secrets } = setup();
            // Stored before the tenant defined the secret.
            expect(await sign()).toBe("first");
            secrets.trackSources(
                secretSourceOwners({ acme: { "vault-token": reference } }),
            );

            const error = await sign().catch((e: unknown) => e);
            expect(error).toBeInstanceOf(KmsCredentialError);
            expect(error).toMatchObject({ kind: "refused" });
            expect(((error as Error).cause as Error).message).toMatch(
                /\{ "secretRef": "vault-token" \}/,
            );
            const logged = warn.mock.calls.map((call) => String(call[0]));
            expect(logged.join("\n")).toMatch(/"secretRef": "vault-token"/);
            expect(logged.join("\n")).not.toContain("first");
        } finally {
            warn.mockRestore();
        }
    });

    it("logs the reference and the reason of a refused reference once per health check", async () => {
        const warn = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);
        try {
            const { adapter } = setup(false);
            await adapter.health();
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn).toHaveBeenCalledWith(
                expect.stringMatching(/EUDIPLO_ACME__VAULT_TOKEN.* is refused/),
            );
        } finally {
            warn.mockRestore();
        }
    });

    it("names neither the reference nor the source in health while the source does not answer", async () => {
        const { adapter } = setup();
        vi.spyOn(
            (adapter as unknown as { secrets: { valueOf: () => unknown } })
                .secrets,
            "valueOf",
        ).mockRejectedValue(new SecretUnavailableError(reference));
        const health = await adapter.health();
        expect(health.ok).toBe(false);
        expect(health.error).toMatch(/'acme-vault' cannot be read: .*later/);
        expect(health.error).not.toContain("EUDIPLO_ACME__VAULT_TOKEN");
    });

    it("reports a missing value as refused and a silent source as unavailable", async () => {
        const missing = setup();
        delete missing.environment.EUDIPLO_ACME__VAULT_TOKEN;
        await expect(missing.sign()).rejects.toMatchObject({ kind: "refused" });

        const { adapter } = setup();
        vi.spyOn(
            (adapter as unknown as { secrets: { valueOf: () => unknown } })
                .secrets,
            "valueOf",
        ).mockRejectedValue(new SecretUnavailableError(reference));
        await expect(
            adapter.sign({ publicJwk: {}, alg: "ES256" }, new Uint8Array()),
        ).rejects.toMatchObject({ kind: "unavailable" });
    });

    it("reports a malformed reference as refused and passes other errors on", async () => {
        const { adapter } = setup();
        const valueOf = vi.spyOn(
            (adapter as unknown as { secrets: { valueOf: () => unknown } })
                .secrets,
            "valueOf",
        );
        const sign = () =>
            adapter.sign({ publicJwk: {}, alg: "ES256" }, new Uint8Array());
        valueOf.mockRejectedValueOnce(
            new SecretReferenceInvalidError("the source is no source"),
        );
        await expect(sign()).rejects.toMatchObject({ kind: "refused" });
        const other = new Error("not a secret error");
        valueOf.mockRejectedValueOnce(other);
        await expect(sign()).rejects.toBe(other);
    });

    it("reports a failure that is no credential error in health with a fixed text, and logs it", async () => {
        const warn = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);
        try {
            const own = setup(undefined, false, true);
            await expect(own.adapter.health()).resolves.toEqual({
                ok: false,
                error: "this provider cannot be used; the backend's log names the reason",
            });
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn).toHaveBeenLastCalledWith(
                expect.stringContaining("the adapter does not start"),
            );
            // Also for an error while the credentials are read.
            vi.spyOn(
                (
                    own.adapter as unknown as {
                        secrets: { valueOf: () => unknown };
                    }
                ).secrets,
                "valueOf",
            ).mockRejectedValue(new Error("not a secret error"));
            await expect(own.adapter.health()).resolves.toEqual({
                ok: false,
                error: "this provider cannot be used; the backend's log names the reason",
            });
            expect(warn).toHaveBeenLastCalledWith(
                expect.stringContaining("not a secret error"),
            );
            warn.mockClear();
            const global = setup(undefined, true, true);
            await expect(global.adapter.health()).resolves.toEqual({
                ok: false,
                error: "the credentials of this provider cannot be read",
            });
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn).toHaveBeenLastCalledWith(
                expect.stringContaining("the adapter does not start"),
            );
        } finally {
            warn.mockRestore();
        }
    });

    it("tells only that the credentials cannot be read for a global provider", async () => {
        const { adapter, sign } = setup(false, true);
        // Neither the kind of failure nor its reason, also in the error.
        await expect(sign()).rejects.toMatchObject({
            kind: "unavailable",
            message: expect.stringMatching(
                /cannot be read\. The operator's log/,
            ),
        });
        const health = await adapter.health();
        expect(health).toEqual({
            ok: false,
            error: "the credentials of this provider cannot be read",
        });
    });

    it("disposes the current adapter", async () => {
        const { adapter, sign, built } = setup();
        await sign();
        await adapter.dispose();
        expect(built[1].adapter.dispose).toHaveBeenCalled();
    });
});

describe("ReferencedKmsAdapter with a credential that names a secret", () => {
    const namedProvider = {
        id: "acme-vault",
        type: "vault",
        vaultUrl: "https://vault.acme.example",
        vaultToken: { secretRef: "vault-token" },
    } as unknown as KmsProviderConfig;

    function namedSetup() {
        const store = memorySecretStore();
        const { secrets } = stubSecretReferences();
        const putSecret = (value: string, destinations: string[]) =>
            store.put(
                "acme",
                "vault-token",
                {
                    source: { type: "stored" },
                    uses: ["KmsConfig:providers.*.vaultToken"],
                    destinations,
                },
                value,
            );
        const tokens: string[] = [];
        const retired: KmsAdapter[] = [];
        const adapter = new ReferencedKmsAdapter(
            namedProvider,
            [{ path: ["vaultToken"], value: { secretRef: "vault-token" } }],
            (path) =>
                kmsCredentialUse(
                    { type: "tenant", tenantId: "acme" },
                    namedProvider,
                    path,
                ),
            new SecretFieldValues(store.repo, secrets),
            (config) => {
                const token = (config as unknown as { vaultToken: string })
                    .vaultToken;
                tokens.push(token);
                return {
                    providerId: config.id,
                    type: config.type,
                    capabilities: { supportedAlgs: ["ES256"] },
                    sign: vi.fn(async () => new TextEncoder().encode(token)),
                    health: vi.fn(async () => ({ ok: true })),
                    dispose: vi.fn(),
                } as unknown as KmsAdapter;
            },
            (old) => retired.push(old),
        );
        const sign = async () =>
            new TextDecoder().decode(
                await adapter.sign(
                    { publicJwk: {}, alg: "ES256" },
                    new Uint8Array(),
                ),
            );
        const deleteSecret = () =>
            store.repo.deleteForTenant("acme", "vault-token");
        return { putSecret, deleteSecret, tokens, retired, sign };
    }

    it("probes with a text that names the secret, never its value", () => {
        const { tokens } = namedSetup();
        expect(tokens).toEqual(["secret 'vault-token'"]);
    });

    it("sends the secret's value and rebuilds the adapter when it is replaced", async () => {
        const { putSecret, tokens, retired, sign } = namedSetup();
        putSecret("s.first", ["https://vault.acme.example"]);
        expect(await sign()).toBe("s.first");
        expect(await sign()).toBe("s.first");

        putSecret("s.second", ["https://vault.acme.example"]);

        expect(await sign()).toBe("s.second");
        expect(tokens.slice(1)).toEqual(["s.first", "s.second"]);
        expect(retired).toHaveLength(1);
    });

    it.each([
        [
            "is deleted",
            (setup: ReturnType<typeof namedSetup>) => setup.deleteSecret(),
        ],
        [
            "no longer allows the address",
            (setup: ReturnType<typeof namedSetup>) =>
                setup.putSecret("s.first", ["https://other.example"]),
        ],
    ])(
        "fails the key operation with a credential error when the secret %s, logging its ID and no value",
        async (_, change) => {
            const warn = vi
                .spyOn(Logger.prototype, "warn")
                .mockImplementation(() => undefined);
            try {
                const setup = namedSetup();
                // In use first: the adapter built from the value is not reused.
                setup.putSecret("s.first", ["https://vault.acme.example"]);
                expect(await setup.sign()).toBe("s.first");
                await change(setup);

                const error = await setup.sign().catch((e: unknown) => e);

                expect(error).toBeInstanceOf(KmsCredentialError);
                expect(error).toMatchObject({
                    providerId: "acme-vault",
                    kind: "refused",
                });
                const logged = warn.mock.calls.map((call) => String(call[0]));
                expect(logged.join("\n")).toMatch(/'vault-token'/);
                expect(logged.join("\n")).not.toContain("s.first");
            } finally {
                warn.mockRestore();
            }
        },
    );
});
