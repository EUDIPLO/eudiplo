import type { Repository } from "typeorm";
import { insertNew } from "../../../../database/insert-new.js";
import { ResourceIdTaken } from "../../../../shared/domain/conflict-error.js";
import type {
    IssuancePolicyData,
    IssuancePolicyVersionData,
} from "../domain/issuance-policy.js";
import { IssuancePolicyVersionTaken } from "../domain/issuance-policy-errors.js";
import { IssuancePolicyEntity } from "../entities/issuance-policy.entity.js";
import { IssuancePolicyVersionEntity } from "../entities/issuance-policy-version.entity.js";
import type { IssuancePolicyRepository } from "../ports/issuance-policy.repository.js";

export class TypeOrmIssuancePolicyRepository
    implements IssuancePolicyRepository
{
    constructor(
        private readonly policies: Repository<IssuancePolicyEntity>,
        private readonly versions: Repository<IssuancePolicyVersionEntity>,
    ) {}

    async listForTenant(tenantId: string): Promise<IssuancePolicyData[]> {
        return (
            await this.policies.find({
                where: { tenantId },
                order: { id: "ASC" },
            })
        ).map(toData);
    }

    async findForTenant(
        tenantId: string,
        id: string,
    ): Promise<IssuancePolicyData | null> {
        const policy = await this.policies.findOneBy({ tenantId, id });
        return policy ? toData(policy) : null;
    }

    existsForTenant(tenantId: string, id: string): Promise<boolean> {
        return this.policies.existsBy({ tenantId, id });
    }

    async latestVersion(tenantId: string, id: string): Promise<number> {
        const [latest] = await this.versions.find({
            where: { tenantId, policyId: id },
            order: { version: "DESC" },
            take: 1,
            select: { version: true },
        });
        return latest?.version ?? 0;
    }

    create(policy: IssuancePolicyData): Promise<IssuancePolicyData> {
        return this.policies.manager.transaction(async (manager) => {
            await this.insertVersion(
                manager.getRepository(IssuancePolicyVersionEntity),
                policy,
            );
            return toData(
                await insertNew<IssuancePolicyEntity>(
                    manager.getRepository(IssuancePolicyEntity),
                    policy,
                    { tenantId: policy.tenantId, id: policy.id },
                    () => new ResourceIdTaken("Issuance policy", policy.id),
                ),
            );
        });
    }

    save(
        policy: IssuancePolicyData,
        newVersion: boolean,
    ): Promise<IssuancePolicyData> {
        return this.policies.manager.transaction(async (manager) => {
            if (newVersion) {
                await this.insertVersion(
                    manager.getRepository(IssuancePolicyVersionEntity),
                    policy,
                );
            }
            return toData(
                await manager.getRepository(IssuancePolicyEntity).save(policy),
            );
        });
    }

    async deleteForTenant(tenantId: string, id: string): Promise<void> {
        await this.policies.delete({ tenantId, id });
    }

    async listVersions(
        tenantId: string,
        id: string,
    ): Promise<IssuancePolicyVersionData[]> {
        return (
            await this.versions.find({
                where: { tenantId, policyId: id },
                order: { version: "ASC" },
            })
        ).map(toVersionData);
    }

    async findVersion(
        tenantId: string,
        id: string,
        version: number,
    ): Promise<IssuancePolicyVersionData | null> {
        const found = await this.versions.findOneBy({
            tenantId,
            policyId: id,
            version,
        });
        return found ? toVersionData(found) : null;
    }

    private insertVersion(
        versions: Repository<IssuancePolicyVersionEntity>,
        policy: IssuancePolicyData,
    ) {
        return insertNew<IssuancePolicyVersionEntity>(
            versions,
            {
                tenantId: policy.tenantId,
                policyId: policy.id,
                version: policy.version,
                oid: policy.oid,
                description: policy.description ?? null,
                rules: policy.rules,
            },
            {
                tenantId: policy.tenantId,
                policyId: policy.id,
                version: policy.version,
            },
            () => new IssuancePolicyVersionTaken(policy.id, policy.version),
        );
    }
}

function toData(policy: IssuancePolicyEntity): IssuancePolicyData {
    return {
        id: policy.id,
        tenantId: policy.tenantId,
        oid: policy.oid,
        description: policy.description ?? null,
        rules: policy.rules,
        version: policy.version,
    };
}

function toVersionData(
    version: IssuancePolicyVersionEntity,
): IssuancePolicyVersionData {
    return {
        tenantId: version.tenantId,
        policyId: version.policyId,
        version: version.version,
        oid: version.oid,
        description: version.description ?? null,
        rules: version.rules,
        createdAt: version.createdAt,
    };
}
