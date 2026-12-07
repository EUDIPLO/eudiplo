import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { TenantEntity } from "../../../auth/tenant/entities/tenant.entity.js";
import {
    SECRET_USAGE,
    type SecretUsage,
} from "../../../platform/secrets/tenant-secrets/application/secret-usage.js";
import type { StoredSecretField } from "../../../platform/secrets/tenant-secrets/domain/secret-user.js";

/**
 * Lists the secret access key of a tenant's status list publication target
 * as a stored secret field, so that no secret of the tenant is defined over
 * a source the key names directly: publication would stop.
 */
@Injectable()
export class StatusListPublicationSecretFields implements OnModuleInit {
    constructor(
        @InjectRepository(TenantEntity)
        private readonly tenants: Repository<TenantEntity>,
        @Inject(SECRET_USAGE)
        private readonly usage: SecretUsage,
    ) {}

    onModuleInit(): void {
        this.usage.registerFields((tenantId) => this.fieldsOf(tenantId));
    }

    async fieldsOf(tenantId: string): Promise<StoredSecretField[]> {
        const tenant = await this.tenants.findOne({
            select: { id: true, statusListPublication: true },
            where: { id: tenantId },
        });
        const value = tenant?.statusListPublication?.secretAccessKey;
        return typeof value === "string"
            ? [
                  {
                      kind: "Tenant",
                      id: tenantId,
                      property: "statusListPublication",
                      description:
                          "the tenant's status list publication target (statusListPublication.secretAccessKey)",
                      value,
                  },
              ]
            : [];
    }
}
