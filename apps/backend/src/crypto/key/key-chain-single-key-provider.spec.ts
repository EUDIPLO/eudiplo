import { ConflictException } from "@nestjs/common";
import * as x509 from "@peculiar/x509";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { CertificateBuilderService } from "./cert/certificate-builder.service.js";
import { KeyChainType } from "./dto/key-chain-create.dto.js";
import { KeyChainEntity } from "./entities/key-chain.entity.js";
import { KeyChainService } from "./key-chain.service.js";
import { DbKmsAdapter } from "./kms/adapters/db-kms.adapter.js";
import { KmsCryptoProvider } from "./kms/kms-crypto-provider.js";
import { KeyUsageType } from "./types/key-usage-type.js";

/**
 * Creating a key chain on a provider with one key for all its key chains
 * that another tenant uses (KmsKeyOwnershipService.singleKeyProviderTaken):
 * refused before a key is asked for, and withdrawn when the other tenant
 * turns up only after the key chain was stored.
 */
const REFUSAL = "KMS provider 'qtsp' has one key for all of its key chains";

function serviceWith(taken: () => Promise<string | undefined>) {
    const adapter = new DbKmsAdapter("qtsp");
    const generateKey = vi.spyOn(adapter, "generateKey");
    const rows = new Map<string, KeyChainEntity>();
    const service = Object.create(KeyChainService.prototype) as any;
    service.logger = { log: vi.fn() };
    service.configService = { getOrThrow: () => "https://issuer.example" };
    service.tenantRepository = {
        findOneByOrFail: async () => ({ id: "tenant", name: "Tenant" }),
    };
    service.keyChainRepository = {
        save: async (row: KeyChainEntity) => {
            rows.set(row.id, Object.assign(new KeyChainEntity(), row));
            return row;
        },
        findOneBy: async ({ id }: { id: string }) => rows.get(id) ?? null,
        delete: async ({ id }: { id: string }) => {
            rows.delete(id);
        },
    };
    const tenantFile = { providers: [] };
    const singleKeyProviderTaken = vi.fn(taken);
    service.kmsKeyOwnership = { singleKeyProviderTaken };
    service.kmsRegistry = {
        resolveWithTenantFile: async () => ({ adapter, tenantFile }),
    };
    service.certBuilder = new CertificateBuilderService();
    return {
        service: service as KeyChainService,
        rows,
        adapter,
        generateKey,
        tenantFile,
        singleKeyProviderTaken,
    };
}

const dto = {
    usageType: KeyUsageType.Attestation,
    type: KeyChainType.Standalone,
};

describe("KeyChainService on a provider with one key that another tenant uses", () => {
    beforeAll(() => {
        x509.cryptoProvider.set(new KmsCryptoProvider());
    });

    it("refuses to create a key chain before it asks the provider for a key", async () => {
        const {
            service,
            rows,
            generateKey,
            adapter,
            tenantFile,
            singleKeyProviderTaken,
        } = serviceWith(async () => REFUSAL);

        const refused = service.create("tenant", dto);

        await expect(refused).rejects.toThrow(ConflictException);
        await expect(refused).rejects.toThrow(REFUSAL);
        expect(singleKeyProviderTaken).toHaveBeenCalledWith(
            "tenant",
            adapter,
            tenantFile,
        );
        expect(generateKey).not.toHaveBeenCalled();
        expect(rows.size).toBe(0);
    });

    it("refuses to regenerate a key chain, as a bundle or tenant folder asks for", async () => {
        const { service, rows, generateKey } = serviceWith(async () => REFUSAL);

        await expect(service.regenerate("tenant", "key", dto)).rejects.toThrow(
            ConflictException,
        );

        expect(generateKey).not.toHaveBeenCalled();
        expect(rows.size).toBe(0);
    });

    it("withdraws the key chain when the other tenant's appears while it is created", async () => {
        const answers = [undefined, REFUSAL];
        const { service, rows, generateKey } = serviceWith(async () =>
            answers.shift(),
        );

        await expect(service.create("tenant", dto)).rejects.toThrow(
            ConflictException,
        );

        expect(generateKey).toHaveBeenCalledTimes(1);
        expect(rows.size).toBe(0);
    });

    it("keeps the key chain while no other tenant has one there", async () => {
        const { service, rows, singleKeyProviderTaken } = serviceWith(
            async () => undefined,
        );

        const id = await service.create("tenant", dto);

        expect(rows.has(id)).toBe(true);
        expect(singleKeyProviderTaken).toHaveBeenCalledTimes(2);
    });
});
