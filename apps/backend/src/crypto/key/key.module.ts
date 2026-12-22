import { HttpModule } from "@nestjs/axios";
import { DynamicModule, Global } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import { SecretsModule } from "../../platform/secrets/secrets.module.js";
import { TenantSecretModule } from "../../platform/secrets/tenant-secrets/tenant-secret.module.js";
import { OutboundUrlPolicyModule } from "../../webhook/outbound-url-policy.module.js";
import { KeyChainReferences } from "./application/key-chain-references.js";
import { KeyChainSignedLifetimes } from "./application/key-chain-signed-lifetimes.js";
import { CertService } from "./cert/cert.service.js";
import { CertificateBuilderService } from "./cert/certificate-builder.service.js";
import {
    CRL_OWN_ORIGINS,
    CrlValidationService,
} from "./cert/crl-validation.service.js";
import { KeyChainCrlService } from "./cert/key-chain-crl.service.js";
import { CertificateChainPublicController } from "./certificate-chain-public.controller.js";
import { CryptoImplementationModule } from "./crypto-implementation/crypto-implementation.module.js";
import { KeyChainEntity } from "./entities/key-chain.entity.js";
import { TenantKmsConfigEntity } from "./entities/tenant-kms-config.entity.js";
import { KeyChainController } from "./key-chain.controller.js";
import { KeyChainService } from "./key-chain.service.js";
import { KeyChainCrlPublicController } from "./key-chain-crl-public.controller.js";
import { KeyChainImportService } from "./key-chain-import.service.js";
import { KeyChainSigningService } from "./key-chain-signing.service.js";
import { KeyRotationService } from "./key-rotation.service.js";
import { KmsConfigService } from "./kms/kms-config.service.js";
import { KmsKeyOwnershipService } from "./kms/kms-key-ownership.service.js";
import { KmsProviderRegistry } from "./kms/kms-provider.registry.js";
import { KmsProviderMoveService } from "./kms/kms-provider-move.service.js";
import { KmsSecretReservations } from "./kms/kms-secret-reservations.js";
import { KmsTenantConfigService } from "./kms/kms-tenant-config.service.js";
import { KmsTenantImportGate } from "./kms/kms-tenant-import-gate.js";
import { KmsTenantProviderStore } from "./kms/kms-tenant-provider.store.js";
import { KmsProviderMoveController } from "./kms-provider-move.controller.js";

@Global()
export class KeyModule {
    static forRoot(): DynamicModule {
        return {
            module: KeyModule,
            imports: [
                HttpModule,
                ConfigModule,
                CryptoImplementationModule,
                OutboundUrlPolicyModule,
                SecretsModule,
                // The secrets of a tenant that its KMS providers name.
                TenantSecretModule,
                TypeOrmModule.forFeature([
                    KeyChainEntity,
                    TenantEntity,
                    TenantKmsConfigEntity,
                ]),
            ],
            controllers: [
                KeyChainController,
                CertificateChainPublicController,
                KeyChainCrlPublicController,
                KmsProviderMoveController,
            ],
            providers: [
                KmsConfigService,
                KmsProviderRegistry,
                KmsSecretReservations,
                KmsTenantConfigService,
                KmsKeyOwnershipService,
                KmsProviderMoveService,
                KmsTenantProviderStore,
                KmsTenantImportGate,
                {
                    provide: CertificateBuilderService,
                    inject: [ConfigService],
                    useFactory: (config: ConfigService) =>
                        new CertificateBuilderService({
                            country: config.getOrThrow<string>(
                                "CERTIFICATE_SUBJECT_COUNTRY",
                            ),
                            organization: config.get<string>(
                                "CERTIFICATE_SUBJECT_ORGANIZATION",
                            ),
                        }),
                },
                KeyChainCrlService,
                KeyChainSigningService,
                KeyChainImportService,
                KeyChainService,
                KeyRotationService,
                CertService,
                CrlValidationService,
                {
                    provide: CRL_OWN_ORIGINS,
                    inject: [ConfigService],
                    useFactory: (config: ConfigService) =>
                        [
                            config.getOrThrow<string>("PUBLIC_URL"),
                            config.get<string>("INTERNAL_URL"),
                        ].filter((url): url is string => Boolean(url)),
                },
                KeyChainReferences,
                KeyChainSignedLifetimes,
            ],
            exports: [
                KeyChainService,
                KmsConfigService,
                KmsTenantConfigService,
                KmsTenantProviderStore,
                KmsTenantImportGate,
                KmsKeyOwnershipService,
                KmsProviderRegistry,
                CertService,
                CrlValidationService,
                KeyChainReferences,
                KeyChainSignedLifetimes,
            ],
        };
    }
}
