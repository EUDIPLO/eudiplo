import {
    type DeepPartial,
    type EntityManager,
    In,
    type Repository,
} from "typeorm";
import type { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity.js";
import {
    insertNew,
    isUniqueViolation,
} from "../../../../database/insert-new.js";
import { ResourceIdTaken } from "../../../../shared/domain/conflict-error.js";
import {
    type CredentialConfigVersionData,
    CredentialConfigVersionTaken,
    credentialConfigVersionContent,
} from "../domain/credential-config-version.js";
import {
    type CredentialConfiguration,
    CredentialConfigurationNotFound,
} from "../domain/credential-configuration.js";
import { CredentialConfig } from "../entities/credential.entity.js";
import { CredentialConfigVersionEntity } from "../entities/credential-config-version.entity.js";
import type { CredentialConfigurationRepository } from "../ports/credential-configuration.repository.js";

/** Returns a plain domain object without the entity's TypeORM relations. */
function toCredentialConfiguration(
    row: CredentialConfig,
): CredentialConfiguration {
    const {
        tenant: _tenant,
        keyChain: _keyChain,
        attributeProvider: _attributeProvider,
        webhookEndpoint: _webhookEndpoint,
        ...data
    } = row;
    return { ...data } as CredentialConfiguration;
}

function toVersionData(
    row: CredentialConfigVersionEntity,
): CredentialConfigVersionData {
    return {
        tenantId: row.tenantId,
        credentialConfigId: row.credentialConfigId,
        version: row.version,
        content: row.content,
        createdAt: row.createdAt,
    };
}

type StoredConfig = Partial<CredentialConfiguration> & {
    id: string;
    tenantId: string;
};

export class TypeOrmCredentialConfigurationRepository
    implements CredentialConfigurationRepository
{
    constructor(
        private readonly repository: Repository<CredentialConfig>,
        private readonly versions: Repository<CredentialConfigVersionEntity>,
    ) {}

    async listForTenant(tenantId: string, ids?: string[]) {
        return (
            await this.repository.findBy({
                tenantId,
                ...(ids ? { id: In(ids) } : {}),
            })
        ).map(toCredentialConfiguration);
    }

    async findForTenant(tenantId: string, id: string) {
        const row = await this.repository.findOneBy({ tenantId, id });
        return row ? toCredentialConfiguration(row) : null;
    }

    async getForTenant(tenantId: string, id: string) {
        const row = await this.findForTenant(tenantId, id);
        if (!row) throw new CredentialConfigurationNotFound(tenantId, id);
        return row;
    }

    existsForTenant(tenantId: string, id: string) {
        return this.repository.existsBy({ tenantId, id });
    }

    /**
     * Not one transaction: PostgreSQL aborts a transaction on the unique
     * violation that tells a taken ID apart. A configuration whose version
     * row is missing gets it from `ensureVersionStored` before its next
     * change or when its versions are read.
     */
    async create(config: StoredConfig) {
        const saved = toCredentialConfiguration(
            await insertNew(
                this.repository,
                config as DeepPartial<CredentialConfig>,
                { tenantId: config.tenantId, id: config.id },
                () =>
                    new ResourceIdTaken("Credential configuration", config.id),
            ),
        );
        await this.insertVersion(this.repository.manager, {
            ...saved,
            ...config,
        } as CredentialConfiguration);
        return saved;
    }

    save(config: StoredConfig, newVersion = false) {
        return this.repository.manager.transaction(async (manager) => {
            const saved = toCredentialConfiguration(
                await manager
                    .getRepository(CredentialConfig)
                    .save(config as DeepPartial<CredentialConfig>),
            );
            if (newVersion) await this.insertVersion(manager, saved);
            return saved;
        });
    }

    async deleteForTenant(tenantId: string, id: string) {
        await this.repository.delete({ tenantId, id });
    }

    async latestVersion(tenantId: string, id: string): Promise<number> {
        const [latest] = await this.versions.find({
            where: { tenantId, credentialConfigId: id },
            order: { version: "DESC" },
            take: 1,
            select: { version: true },
        });
        return latest?.version ?? 0;
    }

    async ensureVersionStored(config: CredentialConfiguration): Promise<void> {
        const version = config.version ?? 1;
        if (
            await this.versions.existsBy({
                tenantId: config.tenantId,
                credentialConfigId: config.id,
                version,
            })
        )
            return;
        // A concurrent first read stores the same content; either insert
        // leaves the same row.
        await this.insertVersion(this.versions.manager, config).catch(
            (error: unknown) => {
                if (!(error instanceof CredentialConfigVersionTaken))
                    throw error;
            },
        );
    }

    async listVersions(tenantId: string, id: string) {
        return (
            await this.versions.find({
                where: { tenantId, credentialConfigId: id },
                order: { version: "ASC" },
            })
        ).map(toVersionData);
    }

    async findVersion(tenantId: string, id: string, version: number) {
        const found = await this.versions.findOneBy({
            tenantId,
            credentialConfigId: id,
            version,
        });
        return found ? toVersionData(found) : null;
    }

    /**
     * Inserts the version row. The primary key (tenant, ID, version) is the
     * table's only unique constraint, so a unique violation means the version
     * is taken; no lookup follows, which an aborted PostgreSQL transaction
     * would refuse.
     */
    private async insertVersion(
        manager: EntityManager,
        config: CredentialConfiguration,
    ): Promise<void> {
        const version = config.version ?? 1;
        try {
            const versions = manager.getRepository(
                CredentialConfigVersionEntity,
            );
            await versions.insert(
                versions.create({
                    tenantId: config.tenantId,
                    credentialConfigId: config.id,
                    version,
                    content: credentialConfigVersionContent(config),
                }) as QueryDeepPartialEntity<CredentialConfigVersionEntity>,
            );
        } catch (error) {
            if (isUniqueViolation(error))
                throw new CredentialConfigVersionTaken(config.id, version);
            throw error;
        }
    }
}
