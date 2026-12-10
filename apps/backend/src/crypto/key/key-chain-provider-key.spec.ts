import * as x509 from "@peculiar/x509";
import { exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { CertificateBuilderService } from "./cert/certificate-builder.service.js";
import { KeyChainType } from "./dto/key-chain-create.dto.js";
import { KeyChainEntity } from "./entities/key-chain.entity.js";
import { KeyChainService } from "./key-chain.service.js";
import { DbKmsAdapter } from "./kms/adapters/db-kms.adapter.js";
import { KeyNotAtProviderError } from "./kms/external-key-reference.js";
import type { KmsAdapter } from "./kms/kms-adapter.js";
import { KmsCryptoProvider } from "./kms/kms-crypto-provider.js";
import { KeyUsageType } from "./types/key-usage-type.js";

/**
 * Rotation of a key chain whose provider ID resolves to a provider that
 * holds its keys outside the database: only a key the provider holds for the
 * key chain is used there, and a refused rotation creates no key.
 */
function serviceWith(initial: KmsAdapter) {
    const rows = new Map<string, KeyChainEntity>();
    const registry = { adapter: initial };
    const service = Object.create(KeyChainService.prototype) as any;
    service.logger = { log: vi.fn(), warn: vi.fn() };
    service.configService = { getOrThrow: () => "https://issuer.example" };
    service.tenantRepository = {
        findOneByOrFail: async () => ({ id: "tenant", name: "Tenant" }),
    };
    service.keyChainRepository = {
        save: async (row: KeyChainEntity) => {
            rows.set(row.id, Object.assign(new KeyChainEntity(), row));
            return row;
        },
        findOne: async ({ where }: { where: { id: string } }) =>
            rows.get(where.id) ?? null,
        update: async ({ id }: { id: string }, changes: object) => {
            Object.assign(rows.get(id)!, changes);
        },
    };
    service.kmsKeyOwnership = {
        singleKeyProviderTaken: async () => undefined,
    };
    service.kmsRegistry = {
        resolve: () => registry.adapter,
        resolveWithTenantFile: async () => ({
            adapter: registry.adapter,
            tenantFile: null,
        }),
        resolveForKeyChain: () => registry.adapter,
    };
    service.certBuilder = new CertificateBuilderService();
    return { service: service as KeyChainService, rows, registry };
}

/** A provider that holds its keys outside the database. */
async function externalAdapter() {
    const { publicKey } = await generateKeyPair("ES256", { extractable: true });
    const publicJwk = await exportJWK(publicKey);
    const generateKey = vi.fn(async ({ kid }: { kid: string }) => ({
        ref: { externalKeyId: kid, publicJwk, alg: "ES256" as const },
    }));
    const sign = vi.fn(async (): Promise<Uint8Array> => {
        throw new Error("signing reached the provider");
    });
    const adapter = {
        providerId: "vault",
        type: "vault",
        capabilities: {
            supportedAlgs: ["ES256"],
            defaultAlg: "ES256",
            canDelete: true,
        },
        generateKey,
        sign,
    } as unknown as KmsAdapter;
    return { adapter, generateKey, sign };
}

describe("KeyChainService rotation and the provider's keys", () => {
    beforeAll(() => {
        x509.cryptoProvider.set(new KmsCryptoProvider());
    });

    it.each([KeyChainType.Standalone, KeyChainType.InternalChain])(
        "refuses to rotate a %s key chain held in the database at such a provider, creating no key",
        async (type) => {
            const { service, rows, registry } = serviceWith(
                new DbKmsAdapter("vault"),
            );
            const id = await service.create("tenant", {
                usageType: KeyUsageType.Attestation,
                type,
            });
            const before = { ...rows.get(id)! };
            const external = await externalAdapter();
            registry.adapter = external.adapter;

            await expect(service.rotate("tenant", id)).rejects.toThrow(
                KeyNotAtProviderError,
            );

            expect(external.generateKey).not.toHaveBeenCalled();
            expect(external.sign).not.toHaveBeenCalled();
            expect(rows.get(id)).toEqual(before);
        },
    );

    it("refuses a CA key held in the database before a key is created", async () => {
        const { service, rows, registry } = serviceWith(
            new DbKmsAdapter("vault"),
        );
        const id = await service.create("tenant", {
            usageType: KeyUsageType.Attestation,
            type: KeyChainType.InternalChain,
        });
        // Only the active key is one of the provider.
        const row = rows.get(id)!;
        const { d: _active, ...activeJwk } = row.activeJwk;
        Object.assign(row, { activeJwk, externalKeyId: `${id}-active` });
        const external = await externalAdapter();
        registry.adapter = external.adapter;

        await expect(service.rotate("tenant", id)).rejects.toThrow(
            KeyNotAtProviderError,
        );

        expect(external.generateKey).not.toHaveBeenCalled();
        expect(external.sign).not.toHaveBeenCalled();
    });

    it("signs a rotation with the CA key of an internal chain stored before its ID was recorded", async () => {
        const { service, rows, registry } = serviceWith(
            new DbKmsAdapter("vault"),
        );
        const id = await service.create("tenant", {
            usageType: KeyUsageType.Attestation,
            type: KeyChainType.InternalChain,
        });
        // As a provider outside the database stored it before 7.0: public
        // keys only, the CA key named by the `kid` the provider gave it.
        const row = rows.get(id)!;
        const { d: _active, ...activeJwk } = row.activeJwk;
        const { d: _root, ...rootJwk } = row.rootJwk!;
        Object.assign(row, {
            activeJwk,
            externalKeyId: `${id}-active`,
            rootJwk: { ...rootJwk, kid: `${id}-root` },
            rootExternalKeyId: null,
        });
        const external = await externalAdapter();
        registry.adapter = external.adapter;

        await expect(service.rotate("tenant", id)).rejects.toThrow(
            "signing reached the provider",
        );

        expect(external.sign).toHaveBeenCalledWith(
            expect.objectContaining({ externalKeyId: `${id}-root` }),
            expect.anything(),
            expect.anything(),
        );
    });
});
