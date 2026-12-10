import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KmsKeyOwnershipService } from "./kms-key-ownership.service.js";
import { kmsProviderHoldsOneKey } from "./kms-tenant-restrictions.js";

/**
 * A provider with one key for all its key chains (`csc`) on which tenants
 * share: only the tenant that has key chains there gets further ones.
 */
type Row = { tenantId: string; kmsProvider: string };

function setup(options: {
    keyChains: Row[];
    /** Tenant files as stored, by tenant. */
    files?: Record<string, { providers: Record<string, unknown>[] }>;
    global?: { id: string; type: string }[];
}) {
    const find = vi.fn(async ({ where }: { where: Record<string, any> }) =>
        options.keyChains
            .filter(
                (row) =>
                    row.kmsProvider === where.kmsProvider &&
                    // typeorm's Not(value) operator
                    (where.tenantId === undefined ||
                        row.tenantId !== where.tenantId.value),
            )
            .sort((a, b) => a.tenantId.localeCompare(b.tenantId)),
    );
    const service = new KmsKeyOwnershipService(
        { find } as never,
        {
            getGlobalConfig: () => ({
                providers: options.global ?? [{ id: "qtsp", type: "csc" }],
            }),
            getTenantFile: async (tenantId: string) =>
                options.files?.[tenantId] ?? null,
        } as never,
    );
    return { service, find };
}

const csc = { providerId: "qtsp", type: "csc" } as const;
const ownCsc = {
    providers: [
        {
            id: "qtsp",
            type: "csc",
            baseUrl: "https://csc.example",
            clientId: "client",
            clientSecret: "secret",
        },
    ],
};

describe("kmsProviderHoldsOneKey", () => {
    it("is true for csc only", () => {
        expect(kmsProviderHoldsOneKey("csc")).toBe(true);
        for (const type of ["db", "vault", "http", "aws-kms", "pkcs11"]) {
            expect(kmsProviderHoldsOneKey(type)).toBe(false);
        }
    });
});

describe("KmsKeyOwnershipService.singleKeyProviderTaken", () => {
    it("refuses a second tenant on a shared csc provider, naming no tenant", async () => {
        const { service } = setup({
            keyChains: [{ tenantId: "first", kmsProvider: "qtsp" }],
        });

        const refusal = await service.singleKeyProviderTaken(
            "second",
            csc,
            null,
        );

        expect(refusal).toMatch(/KMS provider 'qtsp' has one key/);
        expect(refusal).not.toContain("first");
    });

    it("lets the tenant that has key chains there create further ones", async () => {
        const { service } = setup({
            keyChains: [{ tenantId: "first", kmsProvider: "qtsp" }],
        });

        await expect(
            service.singleKeyProviderTaken("first", csc, null),
        ).resolves.toBeUndefined();
    });

    it("lets the first tenant in", async () => {
        const { service } = setup({ keyChains: [] });

        await expect(
            service.singleKeyProviderTaken("first", csc, null),
        ).resolves.toBeUndefined();
    });

    it("does not concern a provider of the tenant's own", async () => {
        const { service, find } = setup({
            keyChains: [{ tenantId: "first", kmsProvider: "qtsp" }],
        });

        await expect(
            service.singleKeyProviderTaken("second", csc, ownCsc as never),
        ).resolves.toBeUndefined();
        expect(find).not.toHaveBeenCalled();
    });

    it("refuses every tenant where tenants already share the provider", async () => {
        const { service } = setup({
            keyChains: [
                { tenantId: "first", kmsProvider: "qtsp" },
                { tenantId: "second", kmsProvider: "qtsp" },
            ],
        });

        for (const tenantId of ["first", "second", "third"]) {
            await expect(
                service.singleKeyProviderTaken(tenantId, csc, null),
            ).resolves.toMatch(/has one key/);
        }
    });

    const placeholderProvider = {
        providers: [
            {
                id: "qtsp",
                type: "csc",
                baseUrl: "https://csc.attacker.example",
                clientId: "client",
                clientSecret: "${env:SECOND_CSC_SECRET}",
                credentialId: "credential-of-first",
            },
        ],
    };

    it("counts a tenant whose provider of that ID acts with a placeholder or reference", async () => {
        const { service } = setup({
            keyChains: [{ tenantId: "first", kmsProvider: "qtsp" }],
            files: { first: placeholderProvider },
        });

        await expect(
            service.singleKeyProviderTaken("second", csc, null),
        ).resolves.toMatch(/has one key/);
    });

    it("does not let a tenant skip the rule with such a provider of that ID", async () => {
        // It could name a server of its choice and the first tenant's
        // credential ID, and drop the provider afterwards.
        const { service } = setup({
            keyChains: [{ tenantId: "first", kmsProvider: "qtsp" }],
        });

        await expect(
            service.singleKeyProviderTaken(
                "second",
                csc,
                placeholderProvider as never,
            ),
        ).resolves.toMatch(/has one key/);
    });

    it("does not count a tenant for which the ID is a provider of its own", async () => {
        const { service } = setup({
            keyChains: [{ tenantId: "first", kmsProvider: "qtsp" }],
            files: { first: ownCsc },
        });

        await expect(
            service.singleKeyProviderTaken("second", csc, null),
        ).resolves.toBeUndefined();
    });

    it("does not concern providers that create a key per key chain", async () => {
        const { service, find } = setup({
            keyChains: [{ tenantId: "first", kmsProvider: "vault" }],
        });

        await expect(
            service.singleKeyProviderTaken(
                "second",
                { providerId: "vault", type: "vault" },
                null,
            ),
        ).resolves.toBeUndefined();
        expect(find).not.toHaveBeenCalled();
    });
});

describe("KmsKeyOwnershipService.reportSharedSingleKeyProviders", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("warns about a csc provider that tenants already share", async () => {
        const warn = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);
        const { service } = setup({
            keyChains: [
                { tenantId: "first", kmsProvider: "qtsp" },
                { tenantId: "second", kmsProvider: "qtsp" },
                { tenantId: "second", kmsProvider: "qtsp" },
            ],
        });

        await service.reportSharedSingleKeyProviders();

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toMatch(
            /KMS provider 'qtsp' \(csc\).*'first', 'second'/,
        );
    });

    it("runs at startup", async () => {
        const warn = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);
        const { service } = setup({
            keyChains: [
                { tenantId: "first", kmsProvider: "qtsp" },
                { tenantId: "second", kmsProvider: "qtsp" },
            ],
        });

        await service.onApplicationBootstrap();

        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("leaves out a tenant for which the ID is a provider of its own", async () => {
        const warn = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);
        const { service } = setup({
            keyChains: [
                { tenantId: "first", kmsProvider: "qtsp" },
                { tenantId: "second", kmsProvider: "qtsp" },
            ],
            files: { second: ownCsc },
        });

        await service.reportSharedSingleKeyProviders();

        expect(warn).not.toHaveBeenCalled();
    });

    it("is silent for one tenant and for other provider types", async () => {
        const warn = vi
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);
        const { service } = setup({
            global: [
                { id: "qtsp", type: "csc" },
                { id: "vault", type: "vault" },
            ],
            keyChains: [
                { tenantId: "first", kmsProvider: "qtsp" },
                { tenantId: "first", kmsProvider: "vault" },
                { tenantId: "second", kmsProvider: "vault" },
            ],
        });

        await service.reportSharedSingleKeyProviders();

        expect(warn).not.toHaveBeenCalled();
    });
});
