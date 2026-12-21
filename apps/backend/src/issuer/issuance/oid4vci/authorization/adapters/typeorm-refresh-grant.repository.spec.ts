import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientEntity } from "../../../../../auth/client/entities/client.entity.js";
import { TenantEntity } from "../../../../../auth/tenant/entities/tenant.entity.js";
import { RefreshGrantEntity } from "../shared/entities/refresh-grant.entity.js";
import { TypeOrmRefreshGrantRepository } from "./typeorm-refresh-grant.repository.js";

describe("TypeOrmRefreshGrantRepository", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const id = "6c1b2f2e-1a3b-4c5d-8e9f-0a1b2c3d4e5f";
    let db: DataSource;
    let repository: TypeOrmRefreshGrantRepository;

    beforeAll(async () => {
        db = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [RefreshGrantEntity, TenantEntity, ClientEntity],
            synchronize: true,
        }).initialize();
        await db.query(
            `INSERT INTO "tenant_entity" ("id", "name") VALUES ('tenant-1', 'Tenant')`,
        );
        repository = new TypeOrmRefreshGrantRepository(
            db.getRepository(RefreshGrantEntity),
        );
        await repository.create({
            id,
            tenantId: "tenant-1",
            tokenIdHash: "hash",
            expiresAt: new Date(now.getTime() + 60_000),
        });
    });

    afterAll(async () => {
        if (db?.isInitialized) await db.destroy();
    });

    it("finds a live grant only by tenant, ID and current token", async () => {
        await expect(
            repository.findActive("tenant-1", id, "hash", now),
        ).resolves.toMatchObject({ id, tenantId: "tenant-1" });
        await expect(
            repository.findActive("tenant-2", id, "hash", now),
        ).resolves.toBeNull();
        await expect(
            repository.findActive("tenant-1", id, "other", now),
        ).resolves.toBeNull();
        await expect(
            repository.findActive("tenant-1", "not-a-uuid", "hash", now),
        ).resolves.toBeNull();
        await expect(
            repository.findActive(
                "tenant-1",
                id,
                "hash",
                new Date(now.getTime() + 60_000),
            ),
        ).resolves.toBeNull();
    });

    it("deletes a grant of the tenant on revocation", async () => {
        const other = "7d2c3f3e-2b4c-4d6e-9f0a-1b2c3d4e5f60";
        await repository.create({
            id: other,
            tenantId: "tenant-1",
            tokenIdHash: "hash",
            expiresAt: new Date(now.getTime() + 60_000),
        });

        await expect(repository.delete("tenant-2", other)).resolves.toBe(false);
        await expect(repository.delete("tenant-1", "not-a-uuid")).resolves.toBe(
            false,
        );
        await expect(repository.delete("tenant-1", other)).resolves.toBe(true);
        await expect(repository.delete("tenant-1", other)).resolves.toBe(false);
        await expect(
            repository.findActive("tenant-1", other, "hash", now),
        ).resolves.toBeNull();
    });

    it("deletes expired grants", async () => {
        await expect(repository.deleteExpired(now)).resolves.toBe(0);
        await expect(
            repository.deleteExpired(new Date(now.getTime() + 120_000)),
        ).resolves.toBe(1);
    });
});
