import type { DataSource } from "typeorm";
import { beforeEach, describe, expect, it } from "vitest";
import { ClientEntity } from "../../src/auth/client/entities/client.entity.js";
import { TenantEntity } from "../../src/auth/tenant/entities/tenant.entity.js";
import { TypeOrmTenantSecretRepository } from "../../src/platform/secrets/tenant-secrets/adapters/typeorm-tenant-secret.repository.js";
import {
    type TenantSecret,
    TenantSecretChanged,
} from "../../src/platform/secrets/tenant-secrets/domain/tenant-secret.js";
import { TenantSecretEntity } from "../../src/platform/secrets/tenant-secrets/entities/tenant-secret.entity.js";
import { ResourceIdTaken } from "../../src/shared/domain/conflict-error.js";

export const tenantSecretEntities = [
    TenantEntity,
    ClientEntity,
    TenantSecretEntity,
];

const VALUE = "contract-secret-value";

export function tenantSecretRepositoryContract(getDb: () => DataSource) {
    describe("tenant secret repository contract", () => {
        let adapter: TypeOrmTenantSecretRepository;
        const secret = (
            overrides: Partial<TenantSecret> = {},
        ): TenantSecret => ({
            id: "crm",
            tenantId: "tenant-a",
            description: "CRM key",
            source: { type: "stored" },
            uses: ["WebhookEndpoint:auth.config.value"],
            destinations: ["https://crm.example"],
            allowAnyDestination: false,
            valueUpdatedAt: new Date("2026-12-01T10:00:00.000Z"),
            revision: 0,
            createdAt: new Date("2026-12-01T10:00:00.000Z"),
            updatedAt: new Date("2026-12-01T10:00:00.000Z"),
            ...overrides,
        });
        /** The column as stored, and as the entity decrypts it. */
        const valueOf = async (tenantId: string, id: string) => {
            const db = getDb();
            const [raw] = await db
                .createQueryBuilder()
                .select("secret.value", "value")
                .from("tenant_secret_entity", "secret")
                .where("secret.id = :id AND secret.tenantId = :tenantId", {
                    id,
                    tenantId,
                })
                .getRawMany();
            const entity = await db.getRepository(TenantSecretEntity).findOne({
                where: { id, tenantId },
                select: { id: true, tenantId: true, value: true },
            });
            return { raw: raw?.value as string | null, value: entity?.value };
        };

        beforeEach(async () => {
            const db = getDb();
            await db.getRepository(TenantSecretEntity).clear();
            await db
                .getRepository(TenantEntity)
                .save([{ id: "tenant-a" }, { id: "tenant-b" }]);
            adapter = new TypeOrmTenantSecretRepository(
                db.getRepository(TenantSecretEntity),
            );
        });

        it("stores a secret and reads it back without the value", async () => {
            await adapter.create(secret(), VALUE);

            const read = await adapter.findForTenant("tenant-a", "crm");

            expect(read).toEqual(secret());
            expect(read).not.toHaveProperty("value");
            expect(
                JSON.stringify(await adapter.listForTenant("tenant-a")),
            ).not.toContain(VALUE);
            const stored = await valueOf("tenant-a", "crm");
            expect(stored.raw).toEqual(expect.any(String));
            expect(stored.raw).not.toContain(VALUE);
            expect(stored.value).toBe(VALUE);
        });

        it("never replaces a stored secret on create", async () => {
            await adapter.create(secret(), VALUE);

            await expect(
                adapter.create(secret({ description: "other" }), "other"),
            ).rejects.toBeInstanceOf(ResourceIdTaken);

            expect((await valueOf("tenant-a", "crm")).value).toBe(VALUE);
            expect(
                (await adapter.findForTenant("tenant-a", "crm"))?.description,
            ).toBe("CRM key");
        });

        it("keeps the secrets of tenants apart and lists them by ID", async () => {
            await adapter.create(secret({ id: "b" }), VALUE);
            await adapter.create(secret({ id: "a" }), VALUE);
            await adapter.create(
                secret({ tenantId: "tenant-b", id: "a" }),
                "b",
            );

            expect(
                (await adapter.listForTenant("tenant-a")).map((s) => s.id),
            ).toEqual(["a", "b"]);
            expect(await adapter.findForTenant("tenant-b", "b")).toBeNull();
            await adapter.deleteForTenant("tenant-b", "a");
            expect(await adapter.findForTenant("tenant-a", "a")).not.toBeNull();
        });

        it("replaces, keeps or removes the value on replace", async () => {
            await adapter.create(secret(), VALUE);

            await adapter.replace(secret({ revision: 1 }), "second-value");
            let stored = await valueOf("tenant-a", "crm");
            expect(stored.raw).not.toContain("second-value");
            expect(stored.value).toBe("second-value");

            await adapter.replace(
                secret({ revision: 2, description: null, destinations: null }),
                undefined,
            );
            stored = await valueOf("tenant-a", "crm");
            expect(stored.value).toBe("second-value");
            expect(await adapter.findForTenant("tenant-a", "crm")).toEqual(
                secret({ revision: 2, description: null, destinations: null }),
            );

            await adapter.replace(
                secret({
                    revision: 3,
                    source: { type: "env", name: "ACME__CRM" },
                    valueUpdatedAt: null,
                }),
                null,
            );
            stored = await valueOf("tenant-a", "crm");
            expect(stored.raw).toBeNull();
        });

        it("reads the value only for the tenant that owns the secret", async () => {
            await adapter.create(secret(), VALUE);
            await adapter.create(
                secret({ id: "env", source: { type: "env", name: "A" } }),
            );

            expect(await adapter.readValue("tenant-a", "crm")).toEqual({
                secret: secret(),
                value: VALUE,
            });
            expect(
                (await adapter.readValue("tenant-a", "env"))?.value,
            ).toBeNull();
            expect(await adapter.readValue("tenant-b", "crm")).toBeNull();
            expect(await adapter.readValue("tenant-a", "none")).toBeNull();
        });

        it("stores whether the secret allows any destination", async () => {
            const any = secret({
                destinations: null,
                allowAnyDestination: true,
            });
            await adapter.create(any, VALUE);

            expect(await adapter.findForTenant("tenant-a", "crm")).toEqual(any);
            expect(
                (await adapter.readValue("tenant-a", "crm"))?.secret
                    .allowAnyDestination,
            ).toBe(true);

            await adapter.replace(secret({ revision: 1 }), undefined);
            expect(
                (await adapter.findForTenant("tenant-a", "crm"))
                    ?.allowAnyDestination,
            ).toBe(false);
        });

        it("finds the secret of a tenant that reads a source by its identity", async () => {
            const env = { type: "env" as const, name: "EUDIPLO_A__TOKEN" };
            await adapter.create(secret({ id: "env", source: env }));
            await adapter.create(
                secret({ id: "other", tenantId: "tenant-b", source: env }),
            );
            await adapter.create(secret(), VALUE);

            expect(
                await adapter.findIdBySourceIdentity(
                    "tenant-a",
                    "env:EUDIPLO_A__TOKEN",
                ),
            ).toBe("env");
            expect(
                await adapter.findIdBySourceIdentity(
                    "tenant-b",
                    "env:EUDIPLO_A__TOKEN",
                ),
            ).toBe("other");
            expect(
                await adapter.findIdBySourceIdentity("tenant-a", "env:OTHER"),
            ).toBeUndefined();

            // A replace moves the identity with the source.
            await adapter.replace(
                secret({
                    id: "env",
                    revision: 1,
                    source: {
                        type: "vault",
                        mount: "kv",
                        path: "eudiplo/a/crm",
                        key: "token",
                        version: 2,
                    },
                }),
                null,
            );
            expect(
                await adapter.findIdBySourceIdentity(
                    "tenant-a",
                    "env:EUDIPLO_A__TOKEN",
                ),
            ).toBeUndefined();
            expect(
                await adapter.findIdBySourceIdentity(
                    "tenant-a",
                    "vault:kv/eudiplo/a/crm#token",
                ),
            ).toBe("env");
        });

        it("refuses a replace of a revision it did not read", async () => {
            await adapter.create(secret(), VALUE);
            await adapter.replace(secret({ revision: 1 }), undefined);

            // Read at revision 0, written after another request made it 1.
            await expect(
                adapter.replace(
                    secret({ revision: 1, description: "late" }),
                    "late-value",
                ),
            ).rejects.toBeInstanceOf(TenantSecretChanged);
            // A deleted secret is not written again.
            await adapter.deleteForTenant("tenant-a", "crm");
            await expect(
                adapter.replace(secret({ revision: 2 }), undefined),
            ).rejects.toBeInstanceOf(TenantSecretChanged);

            expect(await adapter.findForTenant("tenant-a", "crm")).toBeNull();
        });
    });
}
