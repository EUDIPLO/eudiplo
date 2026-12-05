import { Module } from "@nestjs/common";
import { getRepositoryToken, TypeOrmModule } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { AuditLogModule } from "../../../audit-log/audit-log.module.js";
import { SecretsModule } from "../secrets.module.js";
import { TypeOrmTenantSecretRepository } from "./adapters/typeorm-tenant-secret.repository.js";
import { TenantSecretEntity } from "./entities/tenant-secret.entity.js";
import { TENANT_SECRET_REPOSITORY } from "./ports/tenant-secret.repository.js";
import { TenantSecretController } from "./tenant-secret.controller.js";
import { TenantSecretService } from "./tenant-secret.service.js";

/** The secrets a tenant defines (`/api/secrets`). */
@Module({
    imports: [
        TypeOrmModule.forFeature([TenantSecretEntity]),
        AuditLogModule,
        SecretsModule,
    ],
    controllers: [TenantSecretController],
    providers: [
        TenantSecretService,
        {
            provide: TENANT_SECRET_REPOSITORY,
            inject: [getRepositoryToken(TenantSecretEntity)],
            useFactory: (repository: Repository<TenantSecretEntity>) =>
                new TypeOrmTenantSecretRepository(repository),
        },
    ],
})
export class TenantSecretModule {}
