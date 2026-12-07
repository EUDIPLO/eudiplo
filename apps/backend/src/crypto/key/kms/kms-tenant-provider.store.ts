import { randomInt } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource, type EntityManager, QueryFailedError } from "typeorm";
import { TenantKmsConfigEntity } from "../entities/tenant-kms-config.entity.js";
import type { KmsConfig } from "../schemas/kms-config.schema.js";

/** A tenant's own KMS configuration as stored, with its revision. */
export interface StoredTenantKms {
    /** 0 while it was never written; changes with every write. */
    revision: number;
    /** Placeholders unresolved, credentials decrypted; null without one. */
    config: KmsConfig | null;
    /**
     * Why the one-time import of the tenant's `kms.json` failed, while no
     * other write replaced it.
     */
    fileImportError?: string;
}

/**
 * The tenant's own KMS configuration in the database: one row per tenant in
 * `tenant_kms_config_entity`. Every write sets a new random revision, which
 * the readers of every process compare, so that none keeps using a provider
 * another process replaced. Random rather than counted: a tenant deleted and
 * created again with the same ID starts over, and a count could repeat the
 * revision a process cached for the old one.
 *
 * The row stays when the configuration is removed, without `config`: it
 * marks that the configuration was written, so the one-time import of a
 * 10.x `kms.json` does not run again.
 */
@Injectable()
export class KmsTenantProviderStore {
    constructor(
        @InjectDataSource()
        private readonly dataSource: DataSource,
    ) {}

    /** The revision; 0 while the configuration was never written. */
    async revision(tenantId: string): Promise<number> {
        const row = await this.dataSource
            .getRepository(TenantKmsConfigEntity)
            .findOne({
                where: { tenantId },
                select: { tenantId: true, revision: true },
            });
        return row?.revision ?? 0;
    }

    /** The stored configuration; none for a tenant without one. */
    async read(tenantId: string): Promise<StoredTenantKms> {
        const row = await this.dataSource
            .getRepository(TenantKmsConfigEntity)
            .findOneBy({ tenantId });
        if (!row) return { revision: 0, config: null };
        return {
            revision: row.revision,
            config: row.config ?? null,
            ...(row.fileImportError
                ? { fileImportError: row.fileImportError }
                : {}),
        };
    }

    /**
     * Replace the tenant's configuration, null to remove it.
     *
     * @param fileImport the one-time import of the tenant's `kms.json`: it
     * writes only while nothing else wrote the configuration (no row, or one
     * that holds only a failed import). Of several processes that import the
     * same file, one writes it. False when it was not written.
     */
    async replace(
        tenantId: string,
        config: KmsConfig | null,
        { fileImport = false }: { fileImport?: boolean } = {},
    ): Promise<boolean> {
        const now = new Date();
        return this.write(tenantId, fileImport, {
            config,
            fileImportError: null,
            ...(fileImport ? { fileImportedAt: now } : {}),
        });
    }

    /**
     * Record why the one-time import of the tenant's `kms.json` failed, as
     * long as nothing else wrote the configuration. The tenant then has no
     * providers of its own, and its key operations fail with the reason.
     */
    async recordFileImportError(
        tenantId: string,
        reason: string,
    ): Promise<boolean> {
        return this.write(tenantId, true, {
            config: null,
            fileImportError: reason,
        });
    }

    private async write(
        tenantId: string,
        onlyForFileImport: boolean,
        values: Partial<TenantKmsConfigEntity>,
    ): Promise<boolean> {
        try {
            return await this.dataSource.transaction(async (manager) => {
                const existing = await this.find(manager, tenantId);
                if (onlyForFileImport && existing && !existing.fileImportError)
                    return false;
                const row = {
                    ...existing,
                    ...values,
                    tenantId,
                    revision: newRevision(existing?.revision),
                    updatedAt: new Date(),
                };
                const rows = manager.getRepository(TenantKmsConfigEntity);
                // An insert, so that of two processes that both found no row,
                // the second fails on the primary key instead of overwriting.
                if (!existing) {
                    await rows.insert(row);
                    return true;
                }
                if (!onlyForFileImport) {
                    await rows.save(row);
                    return true;
                }
                // Conditional, so that a write another process committed
                // since the read above is not overwritten by the import.
                const { tenantId: _, ...changes } = row;
                const updated = await rows
                    .createQueryBuilder()
                    .update()
                    .set(changes)
                    .where(`"tenantId" = :tenantId`, { tenantId })
                    .andWhere(`"fileImportError" IS NOT NULL`)
                    .execute();
                return (updated.affected ?? 0) > 0;
            });
        } catch (error) {
            // Another process inserted the row first; any other failure,
            // such as a tenant deleted meanwhile, is thrown.
            if (
                onlyForFileImport &&
                error instanceof QueryFailedError &&
                (await this.revision(tenantId)) !== 0
            )
                return false;
            throw error;
        }
    }

    private find(
        manager: EntityManager,
        tenantId: string,
    ): Promise<TenantKmsConfigEntity | null> {
        return manager
            .getRepository(TenantKmsConfigEntity)
            .findOneBy({ tenantId });
    }
}

/** A revision other than 0 and other than `previous`. */
function newRevision(previous = 0): number {
    let revision: number;
    do revision = randomInt(1, 2 ** 31 - 1);
    while (revision === previous);
    return revision;
}
