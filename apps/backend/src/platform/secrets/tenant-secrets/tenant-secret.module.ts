import { Inject, Module, type OnModuleInit } from "@nestjs/common";
import { getRepositoryToken, TypeOrmModule } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { AuditLogModule } from "../../../audit-log/audit-log.module.js";
import {
    SECRET_REFERENCES,
    type SecretReferences,
} from "../application/secret-references.js";
import { SecretsModule } from "../secrets.module.js";
import { TypeOrmTenantSecretRepository } from "./adapters/typeorm-tenant-secret.repository.js";
import {
    SECRET_FIELD_VALUES,
    SecretFieldValues,
} from "./application/secret-field-values.js";
import { SECRET_USAGE, SecretUsage } from "./application/secret-usage.js";
import { TenantSecretSourceOwners } from "./application/tenant-secret-source-owners.js";
import { TenantSecretEntity } from "./entities/tenant-secret.entity.js";
import {
    TENANT_SECRET_REPOSITORY,
    type TenantSecretRepository,
} from "./ports/tenant-secret.repository.js";
import { TenantSecretController } from "./tenant-secret.controller.js";
import { TenantSecretService } from "./tenant-secret.service.js";

/**
 * The secrets a tenant defines (`/api/secrets`), and their values for the
 * fields that name them. Before any request, every secret field refuses a
 * reference that reads the source of one of its tenant's secrets.
 */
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
        {
            provide: SECRET_FIELD_VALUES,
            inject: [TENANT_SECRET_REPOSITORY, SECRET_REFERENCES],
            useFactory: (
                repository: TenantSecretRepository,
                references: SecretReferences,
            ) => new SecretFieldValues(repository, references),
        },
        // One per application, not per process: features register in it.
        { provide: SECRET_USAGE, useFactory: () => new SecretUsage() },
    ],
    exports: [SECRET_FIELD_VALUES, SECRET_USAGE, TenantSecretService],
})
export class TenantSecretModule implements OnModuleInit {
    constructor(
        @Inject(TENANT_SECRET_REPOSITORY)
        private readonly repository: TenantSecretRepository,
        @Inject(SECRET_REFERENCES)
        private readonly references: SecretReferences,
    ) {}

    onModuleInit(): void {
        this.references.trackSources(
            new TenantSecretSourceOwners(this.repository),
        );
    }
}
