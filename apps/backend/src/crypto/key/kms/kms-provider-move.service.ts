import {
    BadRequestException,
    Injectable,
    NotFoundException,
} from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { TenantEntity } from "../../../auth/tenant/entities/tenant.entity.js";
import { KeyChainEntity } from "../entities/key-chain.entity.js";
import { KmsConfigService } from "./kms-config.service.js";
import { KmsKeyOwnershipService } from "./kms-key-ownership.service.js";
import { kmsProviderAssignedOnlyTo } from "./kms-tenant-restrictions.js";

/** The key chains a move pointed at another provider. */
export interface KmsProviderMoveResult {
    from: string;
    to: string;
    /** IDs of the key chains now on `to`, sorted. */
    keyChains: string[];
}

/**
 * Points every key chain of a tenant that names a provider of the tenant's
 * own configuration at a provider of the global `kms.json` with another
 * `id`. For the upgrade to 11.0: a host-bound provider of a tenant's own is
 * blocked, and the global file holds one provider per `id`, so when two
 * tenants had their own provider with the same `id`, only one of them can
 * move under that `id`.
 *
 * Only the operator calls it: it decides in which HSM or account the key
 * names a tenant chose are looked up. Whether source and target reach the
 * same keys cannot be checked; the operator states it by making the call.
 */
@Injectable()
export class KmsProviderMoveService {
    constructor(
        @InjectDataSource()
        private readonly dataSource: DataSource,
        private readonly kmsConfigService: KmsConfigService,
        private readonly ownership: KmsKeyOwnershipService,
    ) {}

    /**
     * Sets `kmsProvider` of all key chains of the tenant on `from` to `to`,
     * in one transaction. `from` stays in the tenant's configuration, and so
     * does a `defaultProvider` that names it: a tenant's configuration can
     * only name one of its own providers as its default.
     *
     * @throws NotFoundException for an unknown tenant, or when `from` is no
     * provider of the tenant's own configuration
     * @throws BadRequestException when `to` is not a provider of the global
     * `kms.json` assigned to this tenant alone, is hidden by a provider of
     * the tenant's own, is `from` itself, or has another `type`
     */
    move(
        tenantId: string,
        from: string,
        to: string,
    ): Promise<KmsProviderMoveResult> {
        // In this process, no request binds a key of `from` or changes the
        // tenant's configuration meanwhile; across processes, the route holds
        // the tenant's configuration lock (ConfigGenerationInterceptor).
        return this.ownership.exclusive(tenantId, async () => {
            const tenant = await this.dataSource
                .getRepository(TenantEntity)
                .existsBy({ id: tenantId });
            if (!tenant)
                throw new NotFoundException(`Tenant '${tenantId}' not found`);
            const own = await this.kmsConfigService.getTenantFile(tenantId);
            const source = kmsProviderMoveSource(own, from);
            if (!source)
                throw new NotFoundException(
                    `Tenant '${tenantId}' has no KMS provider '${from}' of its own. Only a provider of the tenant's own configuration can be a source; key chains on a provider of the global kms.json stay on it.`,
                );
            const refusal = kmsProviderMoveTargetRefusal(
                tenantId,
                source,
                to,
                this.kmsConfigService.getGlobalConfig().providers,
                own,
            );
            if (refusal) throw new BadRequestException(refusal);
            // Assigned to this tenant alone now, but key chains of a tenant
            // it was assigned to before may still be on it.
            const taken = await this.ownership.singleKeyProviderTaken(
                tenantId,
                { providerId: to, type: source.type },
                null,
            );
            if (taken) throw new BadRequestException(taken);

            const keyChains = await this.dataSource.transaction(
                async (manager) => {
                    const rows = manager.getRepository(KeyChainEntity);
                    const moved = (
                        await rows.find({
                            where: { tenantId, kmsProvider: from },
                            select: { id: true },
                            order: { id: "ASC" },
                        })
                    ).map((row) => row.id);
                    if (moved.length > 0)
                        await rows.update(
                            { tenantId, kmsProvider: from },
                            { kmsProvider: to },
                        );
                    return moved;
                },
            );
            return { from, to, keyChains };
        });
    }
}

type ProviderRef = { id: string; type: string; tenants?: readonly string[] };

/** The provider `from` of the tenant's own configuration, or undefined. */
function kmsProviderMoveSource(
    own: { providers: readonly ProviderRef[] } | null | undefined,
    from: string,
): ProviderRef | undefined {
    return (own?.providers ?? []).find((provider) => provider.id === from);
}

/**
 * Why the key chains of the tenant on `source` may not move to the provider
 * `to` of the global `kms.json`, or undefined. The target must be assigned
 * to this tenant alone: on a provider other tenants use too, a key name the
 * tenant chose for its own provider could be another tenant's key (the rule
 * KmsKeyOwnershipService applies when a blocked provider is removed).
 */
export function kmsProviderMoveTargetRefusal(
    tenantId: string,
    source: ProviderRef,
    to: string,
    global: readonly ProviderRef[],
    own: { providers: readonly ProviderRef[] } | null | undefined,
): string | undefined {
    if (to === source.id)
        return `The target is the source '${to}'. To hand key chains over to a provider of the global kms.json with the same id, remove '${to}' from the tenant's configuration once that provider lists only '${tenantId}' in its tenants.`;
    const target = global.find((provider) => provider.id === to);
    if (!target || !kmsProviderAssignedOnlyTo(target, tenantId))
        return `The target '${to}' must be a provider of the global kms.json whose tenants list only '${tenantId}'. A provider that other tenants use too, or that every tenant can use, could hold a key whose name this tenant chose for its own provider.`;
    if ((own?.providers ?? []).some((provider) => provider.id === to))
        return `The tenant has a provider '${to}' of its own, which hides the provider of the global kms.json with that id. Remove or rename the tenant's provider first.`;
    if (target.type !== source.type)
        return `The source '${source.id}' is a '${source.type}' provider and the target '${to}' a '${target.type}' provider. Key chains can only move to a provider of the same type.`;
    return undefined;
}
