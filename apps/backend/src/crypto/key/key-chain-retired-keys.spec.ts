import * as x509 from "@peculiar/x509";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TrustListService } from "../../issuer/trust-list/trustlist.service.js";
import type { CertificateInfo } from "./cert/cert.service.js";
import { CertificateBuilderService } from "./cert/certificate-builder.service.js";
import { KeyChainType } from "./dto/key-chain-create.dto.js";
import { KeyChainEntity } from "./entities/key-chain.entity.js";
import { KeyChainService } from "./key-chain.service.js";
import { DbKmsAdapter } from "./kms/adapters/db-kms.adapter.js";
import { KmsCryptoProvider } from "./kms/kms-crypto-provider.js";
import { KeyUsageType } from "./types/key-usage-type.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The in-memory service of the curve tests: key chains in a map. */
function serviceWith(adapter: DbKmsAdapter) {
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
        findOne: async ({ where }: { where: { id: string } }) =>
            rows.get(where.id) ?? null,
        findOneBy: async ({ id }: { id: string }) => rows.get(id) ?? null,
        findOneByOrFail: async ({ id }: { id: string }) => rows.get(id)!,
        delete: async ({ id }: { id: string }) => {
            rows.delete(id);
        },
        update: async ({ id }: { id: string }, changes: object) => {
            Object.assign(rows.get(id)!, changes);
        },
    };
    service.kmsKeyOwnership = {
        singleKeyProviderTaken: async () => undefined,
    };
    service.kmsRegistry = {
        resolve: () => adapter,
        resolveWithTenantFile: async () => ({
            adapter: adapter,
            tenantFile: null,
        }),
        resolveForKeyChain: () => adapter,
    };
    service.certBuilder = new CertificateBuilderService();
    return { service: service as KeyChainService, rows };
}

function trustListAnchors(keyChain: KeyChainEntity, now?: Date): string[] {
    const trustLists = Object.create(
        TrustListService.prototype,
    ) as TrustListService;
    const crt =
        keyChain.activeCertificate.match(
            /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
        ) ?? [];
    return trustLists.formatCertEntities(
        { id: keyChain.id, crt, keyChain } as unknown as CertificateInfo,
        now,
    );
}

describe("KeyChainService retired keys", () => {
    beforeAll(() => {
        x509.cryptoProvider.set(new KmsCryptoProvider());
    });

    async function standaloneRotatedTwice() {
        const { service, rows } = serviceWith(new DbKmsAdapter("db"));
        const id = await service.create("tenant", {
            usageType: KeyUsageType.Attestation,
            type: KeyChainType.Standalone,
            rotationPolicy: {
                enabled: true,
                intervalDays: 30,
                certValidityDays: 365,
            },
        });
        const first = rows.get(id)!.activeJwk;
        const firstCertificate = rows.get(id)!.activeCertificate;
        await service.rotate("tenant", id);
        const second = rows.get(id)!.activeJwk;
        await service.rotate("tenant", id);
        return { service, rows, id, first, second, firstCertificate };
    }

    it("keeps every key two rotations within the tail replaced, with public material only", async () => {
        const { rows, id, first, second } = await standaloneRotatedTwice();
        const row = rows.get(id)!;

        expect(row.retiredKeys?.map((key) => key.publicJwk.kid)).toEqual([
            first.kid,
            second.kid,
        ]);
        for (const key of row.retiredKeys!) {
            expect(key.publicJwk).not.toHaveProperty("d");
            expect(new Date(key.expiresAt).getTime()).toBeGreaterThan(
                Date.now() + 364 * DAY_MS,
            );
        }
        // The single previous slot is written as before, with the private key.
        expect(row.previousJwk?.kid).toBe(second.kid);
        expect(row.previousJwk).toHaveProperty("d");

        const kids = row.getPublicKeys().map((key) => key.kid);
        expect(kids).toEqual([row.activeJwk.kid, first.kid, second.kid]);
        expect(row.getPublicKeys().some((key) => "d" in key)).toBe(false);
    });

    it("lists the retired leaves of a standalone key chain in trust lists until they expire", async () => {
        const { rows, id, firstCertificate } = await standaloneRotatedTwice();
        const row = rows.get(id)!;

        const anchors = trustListAnchors(row);
        expect(anchors).toHaveLength(3);
        expect(anchors[1]).toBe(
            firstCertificate
                .replaceAll("-----BEGIN CERTIFICATE-----", "")
                .replaceAll("-----END CERTIFICATE-----", "")
                .replaceAll(/\r?\n|\r/g, ""),
        );
        expect(
            trustListAnchors(row, new Date(Date.now() + 400 * DAY_MS)),
        ).toHaveLength(1);
    });

    it("lists the root of an internal chain once, however often it rotates", async () => {
        const { service, rows } = serviceWith(new DbKmsAdapter("db"));
        const id = await service.create("tenant", {
            usageType: KeyUsageType.Attestation,
            type: KeyChainType.InternalChain,
        });
        await service.rotate("tenant", id);
        await service.rotate("tenant", id);

        expect(rows.get(id)!.retiredKeys).toHaveLength(2);
        expect(trustListAnchors(rows.get(id)!)).toHaveLength(1);
    });

    it("prunes retired keys once their certificate has expired", async () => {
        const { service, rows, id } = await standaloneRotatedTwice();
        const later = new Date(Date.now() + 400 * DAY_MS);

        expect(await service.pruneRetiredKeys(rows.get(id)!)).toBe(false);
        expect(await service.pruneRetiredKeys(rows.get(id)!, later)).toBe(true);

        const row = rows.get(id)!;
        expect(row.retiredKeys).toEqual([]);
        expect(row.getPublicKeys(later)).toHaveLength(1);
        // The private key of the previous slot is left as it is.
        expect(row.previousJwk).toHaveProperty("d");
    });

    it("stores the public part of a previous key from before 11.0 in the list", async () => {
        const { service, rows } = serviceWith(new DbKmsAdapter("db"));
        const id = await service.create("tenant", {
            usageType: KeyUsageType.Attestation,
            type: KeyChainType.Standalone,
        });
        const previousKid = rows.get(id)!.activeJwk.kid;
        await service.rotate("tenant", id);
        const row = rows.get(id)!;
        // As a 10.x rotation left it: only the previous slot.
        Object.assign(row, { retiredKeys: null });
        expect(row.previousJwk?.kid).toBe(previousKid);
        expect(row.activeJwk.kid).not.toBe(previousKid);

        // Published already before the list is stored.
        expect(row.getPublicKeys().map((key) => key.kid)).toContain(
            previousKid,
        );

        expect(await service.pruneRetiredKeys(row)).toBe(true);
        expect(row.retiredKeys?.map((key) => key.publicJwk.kid)).toEqual([
            previousKid,
        ]);
        expect(row.retiredKeys?.[0].publicJwk).not.toHaveProperty("d");
        expect(row.previousJwk).toHaveProperty("d");
        expect(await service.pruneRetiredKeys(row)).toBe(false);
    });

    it("keeps the key a regeneration with the same ID replaces published", async () => {
        const { service, rows, id } = await standaloneRotatedTwice();
        const replaced = rows.get(id)!.activeJwk.kid;

        await service.regenerate("tenant", id, {
            usageType: KeyUsageType.Attestation,
            type: KeyChainType.Standalone,
        });

        const row = rows.get(id)!;
        expect(row.activeJwk.kid).not.toBe(replaced);
        expect(row.retiredKeys?.map((key) => key.publicJwk.kid)).toHaveLength(
            3,
        );
        expect(row.retiredKeys?.at(-1)?.publicJwk.kid).toBe(replaced);
        expect(rows.size).toBe(1);
    });

    it("does not publish a withdrawn key again when the daily check works on an older copy", async () => {
        const { service, rows, id, first } = await standaloneRotatedTwice();
        // The copy the daily check loaded, with an entry that makes it write.
        const stale = Object.assign(new KeyChainEntity(), rows.get(id), {
            retiredKeys: [
                ...rows.get(id)!.retiredKeys!,
                {
                    ...rows.get(id)!.retiredKeys![0],
                    expiresAt: new Date(Date.now() - DAY_MS).toISOString(),
                },
            ],
        });

        await service.withdrawRetiredKey("tenant", id, first.kid!);
        await service.pruneRetiredKeys(stale);

        expect(
            rows.get(id)!.retiredKeys!.map((key) => key.publicJwk.kid),
        ).not.toContain(first.kid);
        expect(
            rows
                .get(id)!
                .getPublicKeys()
                .map((key) => key.kid),
        ).not.toContain(first.kid);
    });

    it("sets previousKeyExpiry to the end of the replaced certificate and reports it for a key rotated before 11.0", async () => {
        const { service, rows, id } = await standaloneRotatedTwice();
        const row = rows.get(id)!;
        const replacedEnd = new x509.X509Certificate(row.previousCertificate!)
            .notAfter;
        expect(row.previousKeyExpiry!.getTime()).toBe(replacedEnd.getTime());

        // As 10.x stored it: rotation plus 30 days.
        row.previousKeyExpiry = new Date(Date.now() + 30 * DAY_MS);
        const response = await service.getById("tenant", id);
        expect(new Date(response.previousKeyExpiry!).getTime()).toBe(
            replacedEnd.getTime(),
        );
    });

    it("withdraws a rotated key at once when the rotation asks for it", async () => {
        const { service, rows, id, first, second } =
            await standaloneRotatedTwice();
        const replaced = rows.get(id)!.activeJwk;

        await service.rotate("tenant", id, { withdrawReplacedKey: true });

        const row = rows.get(id)!;
        expect(row.previousJwk).toBeNull();
        expect(row.getPublicKeys().map((key) => key.kid)).toEqual([
            row.activeJwk.kid,
            first.kid,
            second.kid,
        ]);
        expect(row.getPublicKeys().map((key) => key.kid)).not.toContain(
            replaced.kid,
        );
    });
});
