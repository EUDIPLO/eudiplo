import type { EventExportManifest } from "@eudiplo/config-format/event-register.js";
import {
    type TenantExportHeader,
    type TenantExportPartName,
    type TenantExportPartSource,
    type TenantExportVariant,
    tenantExportPartsOf,
    writeTenantExport,
} from "@eudiplo/config-format/tenant-export.js";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import type { ObjectLiteral, Repository } from "typeorm";
import type {
    AuditLogActor,
    AuditLogRequestMeta,
} from "../audit-log/audit-log.service.js";
import { AuditLogService } from "../audit-log/audit-log.service.js";
import { AuditLogEntity } from "../audit-log/entities/audit-log.entity.js";
import { Role } from "../auth/roles/role.enum.js";
import { KeyChainEntity } from "../crypto/key/entities/key-chain.entity.js";
import { EventRegisterService } from "../event-register/event-register.service.js";
import { CredentialConfigVersionEntity } from "../issuer/configuration/credentials/entities/credential-config-version.entity.js";
import { DeferredTransactionEntity } from "../issuer/issuance/oid4vci/entities/deferred-transaction.entity.js";
import { BulkRevocationEntity } from "../issuer/status-list/entities/bulk-revocation.entity.js";
import { CredentialWalletUnit } from "../issuer/status-list/entities/credential-wallet-unit.entity.js";
import { StatusListEntity } from "../issuer/status-list/entities/status-list.entity.js";
import { StatusMapping } from "../issuer/status-list/entities/status-mapping.entity.js";
import { TrustListVersion } from "../issuer/trust-list/entities/trust-list-version.entity.js";
import { ConfigBundleService } from "../platform/config-portability/config-bundle.service.js";
import { LegalHold } from "../session/entities/legal-hold.entity.js";
import { Session } from "../session/entities/session.entity.js";
import { SessionLogEntry } from "../session/entities/session-log-entry.entity.js";
import { WebhookEventEntity } from "../webhook/entities/webhook-event.entity.js";
import { keysetRows, type TableSource } from "./keyset-rows.js";
import {
    AUDIT_LOG_COLUMNS,
    BULK_REVOCATION_COLUMNS,
    CREDENTIAL_CONFIG_VERSION_COLUMNS,
    certificateRecord,
    columnsWith,
    DEFERRED_TRANSACTION_COLUMNS,
    evidenceRecord,
    LEGAL_HOLD_COLUMNS,
    recordWith,
    SESSION_COLUMNS,
    SESSION_LOG_COLUMNS,
    STATUS_ENTRY_COLUMNS,
    STATUS_LIST_COLUMNS,
    sessionRecord,
    TRUST_LIST_VERSION_COLUMNS,
    WALLET_UNIT_COLUMNS,
    WEBHOOK_EVENT_COLUMNS,
} from "./tenant-export-records.js";

/** Who asks for an export, as the transport saw it. */
export interface TenantExportRequest {
    tenantId: string;
    /** The caller's effective roles. */
    roles: readonly string[];
    /** The caller is a client limited to some issuance or presentation configurations. */
    limitedToConfigurations: boolean;
    variant?: TenantExportVariant;
    actor: AuditLogActor;
    requestMeta?: AuditLogRequestMeta;
}

/** The caller may not have the export it asked for. */
export class TenantExportRefusedError extends Error {}

interface PartContent {
    content: AsyncIterable<string>;
    count?: () => number;
}

/**
 * Writes a tenant's export: decides the variant the caller may have,
 * records the export in the audit log, then reads the tenant's data part by
 * part, in batches, and writes the archive as it goes, so its size is
 * bounded by the receiver's disk, not the instance's memory.
 */
@Injectable()
export class TenantExportService {
    constructor(
        @InjectRepository(Session)
        private readonly sessions: Repository<Session>,
        @InjectRepository(SessionLogEntry)
        private readonly sessionLogs: Repository<SessionLogEntry>,
        @InjectRepository(DeferredTransactionEntity)
        private readonly deferredTransactions: Repository<DeferredTransactionEntity>,
        @InjectRepository(WebhookEventEntity)
        private readonly webhookEvents: Repository<WebhookEventEntity>,
        @InjectRepository(LegalHold)
        private readonly legalHolds: Repository<LegalHold>,
        @InjectRepository(StatusListEntity)
        private readonly statusLists: Repository<StatusListEntity>,
        @InjectRepository(StatusMapping)
        private readonly statusEntries: Repository<StatusMapping>,
        @InjectRepository(BulkRevocationEntity)
        private readonly bulkRevocations: Repository<BulkRevocationEntity>,
        @InjectRepository(CredentialWalletUnit)
        private readonly walletUnits: Repository<CredentialWalletUnit>,
        @InjectRepository(KeyChainEntity)
        private readonly keyChains: Repository<KeyChainEntity>,
        @InjectRepository(CredentialConfigVersionEntity)
        private readonly credentialConfigVersions: Repository<CredentialConfigVersionEntity>,
        @InjectRepository(TrustListVersion)
        private readonly trustListVersions: Repository<TrustListVersion>,
        @InjectRepository(AuditLogEntity)
        private readonly auditLogEntries: Repository<AuditLogEntity>,
        private readonly events: EventRegisterService,
        private readonly configBundles: ConfigBundleService,
        private readonly auditLog: AuditLogService,
        private readonly config: ConfigService,
    ) {}

    /**
     * Refuses a variant the caller may not have, records the export in the
     * audit log and returns the archive as chunks. An export that cannot be
     * recorded is refused before anything is read.
     */
    async start(request: TenantExportRequest): Promise<{
        variant: TenantExportVariant;
        archive: AsyncGenerator<Uint8Array>;
    }> {
        const isAdmin = request.roles.includes(Role.TenantAdmin);
        const variant = request.variant ?? (isAdmin ? "full" : "audit");
        if (variant === "full" && !isAdmin)
            throw new TenantExportRefusedError(
                "The full export needs tenant:admin; audit:read can export the audit variant.",
            );
        // It would read the sessions and evidence of every configuration.
        if (variant === "full" && request.limitedToConfigurations)
            throw new TenantExportRefusedError(
                "The full export is refused to a client limited to some configurations.",
            );
        await this.auditLog.record({
            tenantId: request.tenantId,
            actionType: "tenant_exported",
            actor: request.actor,
            after: { variant },
            requestMeta: request.requestMeta,
        });
        return { variant, archive: this.archive(request.tenantId, variant) };
    }

    /** The archive as chunks; nothing is read before the first chunk is asked for. */
    archive(
        tenantId: string,
        variant: TenantExportVariant,
    ): AsyncGenerator<Uint8Array> {
        const generatedAt = new Date().toISOString();
        let register: EventExportManifest | undefined;
        const table = <T extends ObjectLiteral>(
            source: TableSource<T>,
            toRecord: (row: T) => Record<string, unknown>,
        ): PartContent => lines(keysetRows(tenantId, source), toRecord);
        const sources: Record<TenantExportPartName, () => PartContent> = {
            configuration: () => this.configuration(tenantId),
            sessions: () =>
                table(
                    {
                        repository: this.sessions,
                        keys: ["id"],
                        select: columnsWith(SESSION_COLUMNS, "export"),
                    },
                    sessionRecord,
                ),
            "session-logs": () =>
                table(
                    {
                        repository: this.sessionLogs,
                        keys: ["id"],
                        scope: (query, id) =>
                            query
                                .innerJoin(Session, "s", "s.id = t.sessionId")
                                .where("s.tenantId = :tenantId", {
                                    tenantId: id,
                                }),
                    },
                    recordWith(SESSION_LOG_COLUMNS),
                ),
            evidence: () =>
                table(
                    {
                        repository: this.sessions,
                        keys: ["id"],
                        select: ["id", "credentials"],
                        scope: (query, id) =>
                            query
                                .where("t.tenantId = :tenantId", {
                                    tenantId: id,
                                })
                                .andWhere("t.credentials IS NOT NULL"),
                    },
                    evidenceRecord,
                ),
            "deferred-transactions": () =>
                table(
                    {
                        repository: this.deferredTransactions,
                        keys: ["transactionId"],
                        select: columnsWith(
                            DEFERRED_TRANSACTION_COLUMNS,
                            "export",
                        ),
                    },
                    recordWith(DEFERRED_TRANSACTION_COLUMNS),
                ),
            "webhook-events": () =>
                table(
                    {
                        repository: this.webhookEvents,
                        keys: ["id"],
                        select: columnsWith(WEBHOOK_EVENT_COLUMNS, "export"),
                    },
                    recordWith(WEBHOOK_EVENT_COLUMNS),
                ),
            "legal-holds": () =>
                table(
                    { repository: this.legalHolds, keys: ["id"] },
                    recordWith(LEGAL_HOLD_COLUMNS),
                ),
            "status-lists": () =>
                table(
                    {
                        repository: this.statusLists,
                        keys: ["id"],
                        select: columnsWith(STATUS_LIST_COLUMNS, "export"),
                    },
                    recordWith(STATUS_LIST_COLUMNS),
                ),
            "status-entries": () =>
                table(
                    {
                        repository: this.statusEntries,
                        // Unique per tenant (UQ_status_mapping_tenant_list_index).
                        keys: ["statusListId", "index"],
                    },
                    recordWith(STATUS_ENTRY_COLUMNS),
                ),
            "bulk-revocations": () =>
                table(
                    { repository: this.bulkRevocations, keys: ["id"] },
                    recordWith(BULK_REVOCATION_COLUMNS),
                ),
            "wallet-units": () =>
                table(
                    {
                        repository: this.walletUnits,
                        keys: ["statusListId", "index", "attestationKind"],
                    },
                    recordWith(WALLET_UNIT_COLUMNS),
                ),
            certificates: () =>
                table(
                    { repository: this.keyChains, keys: ["id"] },
                    certificateRecord,
                ),
            "credential-config-versions": () =>
                table(
                    {
                        repository: this.credentialConfigVersions,
                        keys: ["credentialConfigId", "version"],
                    },
                    recordWith(CREDENTIAL_CONFIG_VERSION_COLUMNS),
                ),
            "trust-list-versions": () =>
                table(
                    { repository: this.trustListVersions, keys: ["id"] },
                    recordWith(TRUST_LIST_VERSION_COLUMNS),
                ),
            events: () => {
                let seen = 0;
                const exportLines = this.events.exportLines(tenantId, {});
                return {
                    content: (async function* () {
                        for await (const line of exportLines) {
                            if (seen === 0)
                                register = JSON.parse(
                                    line,
                                ) as EventExportManifest;
                            seen++;
                            yield line;
                        }
                    })(),
                    count: () => Math.max(seen - 1, 0),
                };
            },
            "audit-log": () =>
                table(
                    {
                        repository: this.auditLogEntries,
                        keys: ["id"],
                        scope: (query, id) =>
                            query
                                .where("t.tenantId = :tenantId", {
                                    tenantId: id,
                                })
                                .andWhere("t.formerTenant = :former", {
                                    former: false,
                                }),
                    },
                    recordWith(AUDIT_LOG_COLUMNS),
                ),
        };
        const parts = function* (): Generator<TenantExportPartSource> {
            for (const part of tenantExportPartsOf(variant)) {
                yield {
                    name: part.name,
                    file: part.file,
                    ...sources[part.name](),
                };
            }
        };
        const header = (): TenantExportHeader => ({
            tenantId,
            variant,
            instanceVersion:
                this.config.get<string>("VERSION") ??
                process.env.VERSION ??
                "main",
            generatedAt,
            eventRegister: {
                lastSequence: register?.lastSequence ?? null,
                headHash: register?.headHash ?? null,
            },
        });
        return writeTenantExport(parts(), header);
    }

    /** The configuration bundle, as `GET /api/config-bundles/export` returns it. */
    private configuration(tenantId: string): PartContent {
        let count = 0;
        const bundles = this.configBundles;
        return {
            content: (async function* () {
                const bundle = await bundles.exportBundle(tenantId);
                count = bundle.documents.length;
                yield `${JSON.stringify(bundle, null, 2)}\n`;
            })(),
            count: () => count,
        };
    }
}

/** One JSON line per row, a batch at a time. */
function lines<T>(
    batches: AsyncIterable<T[]>,
    toRecord: (row: T) => Record<string, unknown>,
): PartContent {
    return {
        content: (async function* () {
            for await (const batch of batches) {
                yield batch
                    .map((row) => `${JSON.stringify(toRecord(row))}\n`)
                    .join("");
            }
        })(),
    };
}
