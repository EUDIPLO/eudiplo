import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuditLogModule } from "../../audit-log/audit-log.module.js";
import { AuditLogService } from "../../audit-log/audit-log.service.js";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import { CryptoModule } from "../../crypto/crypto.module.js";
import { provideKeyChainReferenceSource } from "../../crypto/key/key-chain-reference-source.provider.js";
import { EventRegisterService } from "../../event-register/event-register.service.js";
import { SecretsModule } from "../../platform/secrets/secrets.module.js";
import { TenantSecretModule } from "../../platform/secrets/tenant-secrets/tenant-secret.module.js";
import { OutboundUrlPolicyModule } from "../../webhook/outbound-url-policy.module.js";
import { OutboundUrlPolicyService } from "../../webhook/outbound-url-policy.service.js";
import { AuditLogStatusChangeSink } from "./adapters/audit-log-status-change-sink.js";
import { BulkRevocationJob } from "./adapters/bulk-revocation.job.js";
import { S3StatusListPublisher } from "./adapters/s3-status-list-publisher.js";
import { StatusListPublicationJob } from "./adapters/status-list-publication.job.js";
import { StatusListPublicationSecretFields } from "./adapters/status-list-publication-secret-fields.js";
import { TypeOrmStatusListKeyChainReferences } from "./adapters/typeorm-status-list-key-chain-references.js";
import { BulkRevocationController } from "./bulk-revocation.controller.js";
import { BulkRevocationService } from "./bulk-revocation.service.js";
import { ActiveCredentialSlot } from "./entities/active-credential-slot.entity.js";
import { BulkRevocationEntity } from "./entities/bulk-revocation.entity.js";
import { CredentialWalletUnit } from "./entities/credential-wallet-unit.entity.js";
import { StatusListEntity } from "./entities/status-list.entity.js";
import { StatusMapping } from "./entities/status-mapping.entity.js";
import { CREDENTIAL_STATUS_CHANGE_SINK } from "./ports/credential-status-change-sink.js";
import { EVENT_REGISTER_READER } from "./ports/event-register-reader.js";
import { STATUS_LIST_PUBLISHERS } from "./ports/status-list-publisher.js";
import { StatusChangeReasonsController } from "./status-change-reasons.controller.js";
import { StatusListController } from "./status-list.controller.js";
import { StatusListService } from "./status-list.service.js";
import { StatusListConfigController } from "./status-list-config.controller.js";
import { StatusListConfigService } from "./status-list-config.service.js";
import { StatusListManagementController } from "./status-list-management.controller.js";
import { StatusListPublicationController } from "./status-list-publication.controller.js";
import { StatusListPublicationService } from "./status-list-publication.service.js";
import { StatusListPublicationHistoryService } from "./status-list-publication-history.service.js";
import { StatusListReconcileService } from "./status-list-reconcile.service.js";
import { STATUS_LIST_SETTINGS } from "./status-list-settings.js";
import { SubjectKeyService } from "./subject-key.service.js";

@Module({
    imports: [
        CryptoModule,
        AuditLogModule,
        SecretsModule,
        TenantSecretModule,
        OutboundUrlPolicyModule,
        TypeOrmModule.forFeature([
            StatusMapping,
            StatusListEntity,
            TenantEntity,
            ActiveCredentialSlot,
            CredentialWalletUnit,
            BulkRevocationEntity,
        ]),
    ],
    controllers: [
        StatusListController,
        StatusListConfigController,
        StatusListPublicationController,
        StatusListManagementController,
        BulkRevocationController,
        StatusChangeReasonsController,
    ],
    providers: [
        StatusListService,
        StatusListReconcileService,
        { provide: EVENT_REGISTER_READER, useExisting: EventRegisterService },
        StatusListPublicationHistoryService,
        BulkRevocationService,
        BulkRevocationJob,
        {
            provide: CREDENTIAL_STATUS_CHANGE_SINK,
            inject: [AuditLogService, EventEmitter2],
            useFactory: (auditLog: AuditLogService, events: EventEmitter2) =>
                new AuditLogStatusChangeSink(auditLog, events),
        },
        StatusListConfigService,
        StatusListPublicationService,
        StatusListPublicationJob,
        StatusListPublicationSecretFields,
        {
            provide: STATUS_LIST_PUBLISHERS,
            inject: [OutboundUrlPolicyService],
            useFactory: (outbound: OutboundUrlPolicyService) => [
                new S3StatusListPublisher(outbound),
            ],
        },
        SubjectKeyService,
        provideKeyChainReferenceSource(
            TypeOrmStatusListKeyChainReferences,
            StatusListEntity,
        ),
        {
            provide: STATUS_LIST_SETTINGS,
            inject: [ConfigService],
            useFactory: (config: ConfigService) => ({
                publicUrl: config.getOrThrow<string>("PUBLIC_URL"),
                statusCapacity: config.getOrThrow<number>("STATUS_CAPACITY"),
                statusBits: config.getOrThrow("STATUS_BITS"),
                statusChangeReasons: config
                    .getOrThrow<string>("STATUS_CHANGE_REASONS")
                    .split(","),
                reconcileOnStartup: config.getOrThrow<boolean>(
                    "STATUS_LIST_RECONCILE_ON_STARTUP",
                ),
            }),
        },
    ],
    exports: [
        StatusListService,
        StatusListConfigService,
        StatusListPublicationService,
        SubjectKeyService,
    ],
})
export class StatusListModule {}
