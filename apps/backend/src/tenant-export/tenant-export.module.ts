import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuditLogModule } from "../audit-log/audit-log.module.js";
import { AuditLogEntity } from "../audit-log/entities/audit-log.entity.js";
import { KeyChainEntity } from "../crypto/key/entities/key-chain.entity.js";
import { CredentialConfigVersionEntity } from "../issuer/configuration/credentials/entities/credential-config-version.entity.js";
import { DeferredTransactionEntity } from "../issuer/issuance/oid4vci/entities/deferred-transaction.entity.js";
import { BulkRevocationEntity } from "../issuer/status-list/entities/bulk-revocation.entity.js";
import { CredentialWalletUnit } from "../issuer/status-list/entities/credential-wallet-unit.entity.js";
import { StatusListEntity } from "../issuer/status-list/entities/status-list.entity.js";
import { StatusMapping } from "../issuer/status-list/entities/status-mapping.entity.js";
import { TrustListVersion } from "../issuer/trust-list/entities/trust-list-version.entity.js";
import { ConfigPortabilityModule } from "../platform/config-portability/config-portability.module.js";
import { LegalHold } from "../session/entities/legal-hold.entity.js";
import { Session } from "../session/entities/session.entity.js";
import { SessionLogEntry } from "../session/entities/session-log-entry.entity.js";
import { WebhookEventEntity } from "../webhook/entities/webhook-event.entity.js";
import { TenantExportController } from "./tenant-export.controller.js";
import { TenantExportService } from "./tenant-export.service.js";

/** `GET /api/export`: the full tenant export with its manifest. */
@Module({
    imports: [
        AuditLogModule,
        ConfigPortabilityModule,
        TypeOrmModule.forFeature([
            AuditLogEntity,
            BulkRevocationEntity,
            CredentialConfigVersionEntity,
            CredentialWalletUnit,
            DeferredTransactionEntity,
            KeyChainEntity,
            LegalHold,
            Session,
            SessionLogEntry,
            StatusListEntity,
            StatusMapping,
            TrustListVersion,
            WebhookEventEntity,
        ]),
    ],
    controllers: [TenantExportController],
    providers: [TenantExportService],
})
export class TenantExportModule {}
