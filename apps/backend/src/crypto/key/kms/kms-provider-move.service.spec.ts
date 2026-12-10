import { BadRequestException, NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import {
    KmsProviderMoveService,
    kmsProviderMoveTargetRefusal,
} from "./kms-provider-move.service.js";

const pkcs11 = (id: string, tenants?: string[]) => ({
    id,
    type: "pkcs11",
    library: "/usr/lib/softhsm/libsofthsm2.so",
    slot: 0,
    pin: "1234",
    ...(tenants ? { tenants } : {}),
});

const vault = (id: string, tenants?: string[]) => ({
    id,
    type: "vault",
    vaultUrl: "https://vault.example",
    vaultToken: "token",
    ...(tenants ? { tenants } : {}),
});

/**
 * The service with a tenant `globex` whose own configuration is `own`, a
 * global kms.json with `global`, and key chains `keyChains` of the tenant
 * (`[id, provider]`).
 */
function setup({
    own = { providers: [pkcs11("hsm")] } as { providers: any[] } | null,
    global = [pkcs11("hsm-globex", ["globex"])] as any[],
    keyChains = [
        ["status-list", "hsm"],
        ["pid-signing", "hsm"],
        ["access", "db"],
    ] as [string, string][],
    tenantExists = true,
} = {}) {
    const rows = keyChains.map(([id, kmsProvider]) => ({
        id,
        tenantId: "globex",
        kmsProvider,
    }));
    const repository = {
        find: vi.fn(async ({ where }: any) =>
            rows
                .filter(
                    (row) =>
                        row.tenantId === where.tenantId &&
                        row.kmsProvider === where.kmsProvider,
                )
                .map(({ id }) => ({ id }))
                .sort((a, b) => a.id.localeCompare(b.id)),
        ),
        update: vi.fn(async (where: any, values: any) => {
            for (const row of rows)
                if (
                    row.tenantId === where.tenantId &&
                    row.kmsProvider === where.kmsProvider
                )
                    Object.assign(row, values);
        }),
    };
    const dataSource = {
        getRepository: vi.fn(() => ({
            existsBy: vi.fn(async () => tenantExists),
        })),
        transaction: vi.fn(async (work: any) =>
            work({ getRepository: () => repository }),
        ),
    };
    const kmsConfigService = {
        getTenantFile: vi.fn(async () => own),
        getGlobalConfig: () => ({ providers: global }),
    };
    const ownership = {
        exclusive: vi.fn((_tenant: string, task: () => Promise<unknown>) =>
            task(),
        ),
        singleKeyProviderTaken: vi.fn(
            async (): Promise<string | undefined> => undefined,
        ),
    };
    const service = new KmsProviderMoveService(
        dataSource as any,
        kmsConfigService as any,
        ownership as any,
    );
    return { service, rows, dataSource, ownership, repository };
}

describe("KmsProviderMoveService", () => {
    it("moves every key chain of the tenant on the source in one transaction, under the tenant's lock", async () => {
        const { service, rows, dataSource, ownership } = setup();

        await expect(
            service.move("globex", "hsm", "hsm-globex"),
        ).resolves.toEqual({
            from: "hsm",
            to: "hsm-globex",
            keyChains: ["pid-signing", "status-list"],
        });
        expect(rows.map((row) => [row.id, row.kmsProvider])).toEqual([
            ["status-list", "hsm-globex"],
            ["pid-signing", "hsm-globex"],
            ["access", "db"],
        ]);
        expect(dataSource.transaction).toHaveBeenCalledTimes(1);
        expect(ownership.exclusive).toHaveBeenCalledWith(
            "globex",
            expect.any(Function),
        );
    });

    it("answers with an empty list when no key chain uses the source", async () => {
        const { service, repository } = setup({ keyChains: [] });

        await expect(
            service.move("globex", "hsm", "hsm-globex"),
        ).resolves.toEqual({ from: "hsm", to: "hsm-globex", keyChains: [] });
        expect(repository.update).not.toHaveBeenCalled();
    });

    it("moves from a provider of the tenant's own that is not blocked too", async () => {
        const { service, rows } = setup({
            own: { providers: [vault("vault")] },
            global: [vault("vault-globex", ["globex"])],
            keyChains: [["pid-signing", "vault"]],
        });

        await service.move("globex", "vault", "vault-globex");
        expect(rows[0].kmsProvider).toBe("vault-globex");
    });

    it("answers 404 for an unknown tenant", async () => {
        const { service } = setup({ tenantExists: false });
        await expect(
            service.move("globex", "hsm", "hsm-globex"),
        ).rejects.toBeInstanceOf(NotFoundException);
    });

    // Rule 1: key chains on a catalogue provider stay on it.
    it.each([
        ["a provider of the global kms.json", { providers: [] }],
        ["a tenant without a configuration of its own", null],
    ])("refuses %s as the source with 404", async (_case, own) => {
        const { service, repository } = setup({
            own,
            global: [
                pkcs11("hsm", ["globex"]),
                pkcs11("hsm-globex", ["globex"]),
            ],
        });
        await expect(
            service.move("globex", "hsm", "hsm-globex"),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(repository.update).not.toHaveBeenCalled();
    });

    it("refuses a target the rules refuse with 400 and moves nothing", async () => {
        const { service, rows, dataSource } = setup({
            global: [pkcs11("hsm-shared", ["globex", "acme"])],
        });
        await expect(
            service.move("globex", "hsm", "hsm-shared"),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(dataSource.transaction).not.toHaveBeenCalled();
        expect(rows[0].kmsProvider).toBe("hsm");
    });

    it("refuses a target with one key that another tenant still has key chains on", async () => {
        const { service, rows, dataSource, ownership } = setup();
        ownership.singleKeyProviderTaken.mockResolvedValue(
            "KMS provider 'hsm-globex' has one key for all of its key chains",
        );

        await expect(
            service.move("globex", "hsm", "hsm-globex"),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(ownership.singleKeyProviderTaken).toHaveBeenCalledWith(
            "globex",
            { providerId: "hsm-globex", type: "pkcs11" },
            null,
        );
        expect(dataSource.transaction).not.toHaveBeenCalled();
        expect(rows[0].kmsProvider).toBe("hsm");
    });

    // Only that the error reaches the caller: the fake transaction cannot
    // roll back, and the move is a single UPDATE.
    it("passes on a failed update", async () => {
        const { service, repository } = setup();
        repository.update.mockRejectedValueOnce(new Error("database down"));
        await expect(
            service.move("globex", "hsm", "hsm-globex"),
        ).rejects.toThrow("database down");
    });
});

describe("kmsProviderMoveTargetRefusal", () => {
    const source = pkcs11("hsm");
    const own = { providers: [source] };

    it("accepts a provider of the global kms.json of the same type assigned to this tenant alone", () => {
        expect(
            kmsProviderMoveTargetRefusal(
                "globex",
                source,
                "hsm-globex",
                [pkcs11("hsm-globex", ["globex"])],
                own,
            ),
        ).toBeUndefined();
    });

    // Rule 2: a shared provider could hold a key with a name the tenant chose.
    it.each([
        ["is unknown", []],
        ["lists other tenants too", [pkcs11("hsm-globex", ["globex", "acme"])]],
        ["lists only another tenant", [pkcs11("hsm-globex", ["acme"])]],
        ["every tenant can use", [pkcs11("hsm-globex")]],
    ])("refuses a target that %s", (_case, global) => {
        expect(
            kmsProviderMoveTargetRefusal(
                "globex",
                source,
                "hsm-globex",
                global,
                own,
            ),
        ).toMatch(/whose tenants list only 'globex'/);
    });

    // Rule 3.
    it("refuses a target of another type", () => {
        expect(
            kmsProviderMoveTargetRefusal(
                "globex",
                source,
                "vault-globex",
                [vault("vault-globex", ["globex"])],
                own,
            ),
        ).toMatch(/same type/);
    });

    it("refuses the source as its own target", () => {
        expect(
            kmsProviderMoveTargetRefusal(
                "globex",
                source,
                "hsm",
                [pkcs11("hsm", ["globex"])],
                own,
            ),
        ).toMatch(/is the source/);
    });

    it("refuses a target that a provider of the tenant's own hides", () => {
        expect(
            kmsProviderMoveTargetRefusal(
                "globex",
                source,
                "hsm-globex",
                [pkcs11("hsm-globex", ["globex"])],
                { providers: [source, vault("hsm-globex")] },
            ),
        ).toMatch(/hides the provider/);
    });
});
