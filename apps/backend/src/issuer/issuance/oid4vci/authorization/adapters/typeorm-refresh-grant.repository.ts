import { LessThan, MoreThan, type Repository } from "typeorm";
import { validate as isUuid } from "uuid";
import type {
    RefreshGrant,
    RefreshGrantRepository,
} from "../ports/refresh-grant.repository.js";
import type { RefreshGrantEntity } from "../shared/entities/refresh-grant.entity.js";

export class TypeOrmRefreshGrantRepository implements RefreshGrantRepository {
    constructor(private readonly grants: Repository<RefreshGrantEntity>) {}

    async create(grant: RefreshGrant): Promise<void> {
        await this.grants.insert(grant);
    }

    async findActive(
        tenantId: string,
        id: string,
        tokenIdHash: string,
        now: Date,
    ): Promise<RefreshGrant | null> {
        // The ID comes from the token; PostgreSQL refuses to compare a value
        // that is not a UUID with a `uuid` column.
        if (!isUuid(id)) return null;
        const grant = await this.grants.findOne({
            where: { id, tenantId, tokenIdHash, expiresAt: MoreThan(now) },
        });
        return grant
            ? {
                  id: grant.id,
                  tenantId: grant.tenantId,
                  tokenIdHash: grant.tokenIdHash,
                  expiresAt: grant.expiresAt,
              }
            : null;
    }

    async delete(tenantId: string, id: string): Promise<boolean> {
        if (!isUuid(id)) return false;
        const result = await this.grants.delete({ id, tenantId });
        return (result.affected ?? 0) > 0;
    }

    async deleteExpired(now: Date): Promise<number> {
        const result = await this.grants.delete({ expiresAt: LessThan(now) });
        return result.affected || 0;
    }
}
