import { Module } from "@nestjs/common";
import { getRepositoryToken, TypeOrmModule } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { AuditLogModule } from "../../../audit-log/audit-log.module.js";
import { providePresentationConfigReferenceSource } from "../../../verifier/presentations/adapters/presentation-config-reference-source.provider.js";
import { PresentationsModule } from "../../../verifier/presentations/presentations.module.js";
import { CredentialConfig } from "../credentials/entities/credential.entity.js";
import { IssuanceConfig } from "../issuance/entities/issuance-config.entity.js";
import { TypeOrmIssuancePolicyRepository } from "./adapters/typeorm-issuance-policy.repository.js";
import { TypeOrmIssuancePolicyPresentationConfigReferences } from "./adapters/typeorm-issuance-policy-presentation-config-references.js";
import { TypeOrmIssuancePolicySubjects } from "./adapters/typeorm-issuance-policy-subjects.js";
import { IssuancePolicyEntity } from "./entities/issuance-policy.entity.js";
import { IssuancePolicyVersionEntity } from "./entities/issuance-policy-version.entity.js";
import { IssuancePolicyController } from "./issuance-policy.controller.js";
import { IssuancePolicyService } from "./issuance-policy.service.js";
import { ISSUANCE_POLICY_REPOSITORY } from "./ports/issuance-policy.repository.js";
import { ISSUANCE_POLICY_SUBJECTS } from "./ports/issuance-policy-subjects.js";

/**
 * Issuance policies and their versions. Reads the credential configurations
 * and the issuance configuration it restricts directly, so that the modules
 * that own them can depend on this one.
 */
@Module({
    imports: [
        TypeOrmModule.forFeature([
            IssuancePolicyEntity,
            IssuancePolicyVersionEntity,
            CredentialConfig,
            IssuanceConfig,
        ]),
        AuditLogModule,
        PresentationsModule,
    ],
    controllers: [IssuancePolicyController],
    providers: [
        IssuancePolicyService,
        {
            provide: ISSUANCE_POLICY_REPOSITORY,
            inject: [
                getRepositoryToken(IssuancePolicyEntity),
                getRepositoryToken(IssuancePolicyVersionEntity),
            ],
            useFactory: (
                policies: Repository<IssuancePolicyEntity>,
                versions: Repository<IssuancePolicyVersionEntity>,
            ) => new TypeOrmIssuancePolicyRepository(policies, versions),
        },
        {
            provide: ISSUANCE_POLICY_SUBJECTS,
            inject: [
                getRepositoryToken(CredentialConfig),
                getRepositoryToken(IssuanceConfig),
            ],
            useFactory: (
                credentialConfigs: Repository<CredentialConfig>,
                issuanceConfigs: Repository<IssuanceConfig>,
            ) =>
                new TypeOrmIssuancePolicySubjects(
                    credentialConfigs,
                    issuanceConfigs,
                ),
        },
        providePresentationConfigReferenceSource(
            TypeOrmIssuancePolicyPresentationConfigReferences,
            IssuancePolicyEntity,
        ),
    ],
    exports: [IssuancePolicyService],
})
export class IssuancePolicyModule {}
