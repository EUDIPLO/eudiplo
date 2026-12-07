import type { Repository } from "typeorm";
import { insertNew } from "../../../../database/insert-new.js";
import { ResourceIdTaken } from "../../../../shared/domain/conflict-error.js";
import { secretSourceIdentity } from "../../domain/secret-identity.js";
import {
    type TenantSecret,
    TenantSecretChanged,
} from "../domain/tenant-secret.js";
import type { TenantSecretEntity } from "../entities/tenant-secret.entity.js";
import type { TenantSecretRepository } from "../ports/tenant-secret.repository.js";

export class TypeOrmTenantSecretRepository implements TenantSecretRepository {
    constructor(private readonly repository: Repository<TenantSecretEntity>) {}

    async listForTenant(tenantId: string): Promise<TenantSecret[]> {
        return (
            await this.repository.find({
                where: { tenantId },
                order: { id: "ASC" },
            })
        ).map(toData);
    }

    async findForTenant(
        tenantId: string,
        id: string,
    ): Promise<TenantSecret | null> {
        const secret = await this.repository.findOneBy({ id, tenantId });
        return secret ? toData(secret) : null;
    }

    async findIdBySourceIdentity(
        tenantId: string,
        identity: string,
    ): Promise<string | undefined> {
        const secret = await this.repository.findOne({
            select: { id: true },
            where: { tenantId, sourceIdentity: identity },
            order: { id: "ASC" },
        });
        return secret?.id;
    }

    async create(secret: TenantSecret, value?: string): Promise<TenantSecret> {
        return toData(
            await insertNew<TenantSecretEntity>(
                this.repository,
                { ...columns(secret), value: value ?? null },
                { id: secret.id, tenantId: secret.tenantId },
                () => new ResourceIdTaken("Secret", secret.id),
            ),
        );
    }

    async replace(
        secret: TenantSecret,
        value: string | null | undefined,
    ): Promise<TenantSecret> {
        const result = await this.repository.update(
            {
                id: secret.id,
                tenantId: secret.tenantId,
                revision: secret.revision - 1,
            },
            { ...columns(secret), ...(value === undefined ? {} : { value }) },
        );
        if (result.affected !== 1) throw new TenantSecretChanged(secret.id);
        return secret;
    }

    async deleteForTenant(tenantId: string, id: string): Promise<void> {
        await this.repository.delete({ id, tenantId });
    }

    async readValue(
        tenantId: string,
        id: string,
    ): Promise<{ secret: TenantSecret; value: string | null } | null> {
        const entity = await this.repository
            .createQueryBuilder("secret")
            .addSelect("secret.value")
            .where("secret.id = :id AND secret.tenantId = :tenantId", {
                id,
                tenantId,
            })
            .getOne();
        return entity
            ? { secret: toData(entity), value: entity.value ?? null }
            : null;
    }
}

/** The columns of a secret, without the value. */
function columns(secret: TenantSecret) {
    return {
        id: secret.id,
        tenantId: secret.tenantId,
        description: secret.description ?? null,
        source: secret.source,
        sourceIdentity: secretSourceIdentity(secret.source) ?? null,
        uses: secret.uses,
        destinations: secret.destinations ?? null,
        allowAnyDestination: secret.allowAnyDestination === true,
        valueUpdatedAt: secret.valueUpdatedAt ?? null,
        revision: secret.revision,
        createdAt: secret.createdAt,
        updatedAt: secret.updatedAt,
    };
}

/** Names every field, so that a loaded value can never be passed on. */
function toData(entity: TenantSecretEntity): TenantSecret {
    return {
        id: entity.id,
        tenantId: entity.tenantId,
        description: entity.description ?? null,
        source: entity.source,
        uses: entity.uses,
        destinations: entity.destinations ?? null,
        allowAnyDestination: entity.allowAnyDestination === true,
        valueUpdatedAt: entity.valueUpdatedAt ?? null,
        revision: entity.revision,
        createdAt: entity.createdAt,
        updatedAt: entity.updatedAt,
    };
}
