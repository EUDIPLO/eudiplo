import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuditLogModule } from "../audit-log/audit-log.module.js";
import { AuditLogService } from "../audit-log/audit-log.service.js";
import { AuthModule } from "../auth/auth.module.js";
import { TenantEntity } from "../auth/tenant/entities/tenant.entity.js";
import { WebhookEndpointModule } from "../issuer/configuration/webhook-endpoint/webhook-endpoint.module.js";
import { provideWebhookEndpointReferenceSource } from "../issuer/configuration/webhook-endpoint/webhook-endpoint-reference-source.provider.js";
import { StatusListModule } from "../issuer/status-list/status-list.module.js";
import { NestSessionEventPublisher } from "./adapters/nest-session-event-publisher.js";
import { OtelSessionMetrics } from "./adapters/otel-session-metrics.js";
import { OtelSessionTelemetry } from "./adapters/otel-session-telemetry.js";
import { RequestSessionContext } from "./adapters/request-session-context.js";
import {
    SESSION_MAINTENANCE_SETTINGS,
    SessionMaintenanceJob,
} from "./adapters/session-maintenance.job.js";
import { sessionWebhookEndpointReferences } from "./adapters/session-webhook-endpoint-references.js";
import { TypeOrmLegalHoldRepository } from "./adapters/typeorm-legal-hold.repository.js";
import { TypeOrmSessionRepository } from "./adapters/typeorm-session.repository.js";
import { TypeOrmSessionRetentionPolicies } from "./adapters/typeorm-session-retention-policies.js";
import { CancelSession } from "./application/cancel-session.js";
import { ChangeSessionState } from "./application/change-session-state.js";
import { CleanupSessions } from "./application/cleanup-sessions.js";
import { CreateSession } from "./application/create-session.js";
import { LegalHolds } from "./application/legal-holds.js";
import { OfferClaimsRemoved } from "./application/offer-claims-removed.js";
import { ResolveExternalAuthorizationSession } from "./application/resolve-external-authorization-session.js";
import { SessionClaimsHolders } from "./application/session-claims-holders.js";
import { SessionStore } from "./application/session-store.js";
import { TxCodeAttempts } from "./application/tx-code-attempts.js";
import { type LegalHoldData } from "./domain/legal-hold.js";
import { SessionCleanupMode } from "./domain/session-retention.js";
import { LegalHold } from "./entities/legal-hold.entity.js";
import { Session } from "./entities/session.entity.js";
import { SessionLogEntry } from "./entities/session-log-entry.entity.js";
import { LegalHoldController } from "./legal-hold.controller.js";
import { SessionLoggerService } from "./logging/session-logger.service.js";
import { SessionLoggingModule } from "./logging/session-logging.module.js";
import {
    LEGAL_HOLD_REPOSITORY,
    type LegalHoldRepository,
} from "./ports/legal-hold.repository.js";
import {
    SESSION_REPOSITORY,
    type SessionRepository,
} from "./ports/session.repository.js";
import {
    SESSION_CONTEXT,
    type SessionContext,
} from "./ports/session-context.js";
import {
    SESSION_CANCELLATION_PUBLISHER,
    SESSION_CREATION_PUBLISHER,
    SESSION_EVENT_PUBLISHER,
    type SessionCancellationPublisher,
    type SessionCreationPublisher,
    type SessionEventPublisher,
} from "./ports/session-event-publisher.js";
import {
    SESSION_RETENTION_POLICIES,
    type SessionRetentionPolicies,
} from "./ports/session-retention-policies.js";
import { SessionController } from "./session.controller.js";
import { SessionConfigController } from "./session-config.controller.js";
import { SessionConfigService } from "./session-config.service.js";
import { SessionEventsController } from "./session-events.controller.js";
import { SessionEventsService } from "./session-events.service.js";
import {
    retentionDefaults,
    SESSION_SETTINGS,
    type SessionSettings,
} from "./session-settings.js";
import { SessionStreamSlots } from "./session-stream-slots.js";

/** What the audit log records of a legal hold. */
function legalHoldAuditView(hold: LegalHoldData): Record<string, unknown> {
    return {
        legalHoldId: hold.id,
        ...(hold.sessionId ? { sessionId: hold.sessionId } : {}),
        ...(hold.reference ? { reference: hold.reference } : {}),
        reason: hold.reason,
    };
}

/**
 * SessionModule is responsible for managing user sessions.
 */
@Module({
    imports: [
        TypeOrmModule.forFeature([
            Session,
            TenantEntity,
            SessionLogEntry,
            LegalHold,
        ]),
        StatusListModule,
        SessionLoggingModule,
        AuthModule,
        AuditLogModule,
        WebhookEndpointModule,
    ],
    providers: [
        { provide: SESSION_CONTEXT, useClass: RequestSessionContext },
        {
            provide: CreateSession,
            inject: [
                SESSION_REPOSITORY,
                SESSION_CONTEXT,
                SESSION_CREATION_PUBLISHER,
            ],
            useFactory: (
                sessions: SessionRepository,
                context: SessionContext,
                events: SessionCreationPublisher,
            ) => new CreateSession(sessions, events, context),
        },
        {
            provide: SessionStore,
            inject: [SESSION_REPOSITORY, SESSION_CONTEXT],
            useFactory: (
                sessions: SessionRepository,
                context: SessionContext,
            ) => new SessionStore(sessions, context),
        },
        {
            provide: OfferClaimsRemoved,
            inject: [SESSION_REPOSITORY, SessionConfigService],
            useFactory: (
                sessions: SessionRepository,
                retention: SessionConfigService,
            ) => new OfferClaimsRemoved(sessions, retention),
        },
        {
            provide: ResolveExternalAuthorizationSession,
            inject: [SESSION_REPOSITORY, SESSION_CONTEXT],
            useFactory: (
                sessions: SessionRepository,
                context: SessionContext,
            ) => new ResolveExternalAuthorizationSession(sessions, context),
        },
        {
            provide: TxCodeAttempts,
            inject: [SESSION_REPOSITORY],
            useFactory: (sessions: SessionRepository) =>
                new TxCodeAttempts(sessions),
        },
        {
            provide: SESSION_RETENTION_POLICIES,
            useClass: TypeOrmSessionRetentionPolicies,
        },
        {
            provide: CleanupSessions,
            inject: [
                SESSION_REPOSITORY,
                SESSION_RETENTION_POLICIES,
                ChangeSessionState,
                SESSION_SETTINGS,
                SessionClaimsHolders,
            ],
            useFactory: (
                sessions: SessionRepository,
                policies: SessionRetentionPolicies,
                changeState: ChangeSessionState,
                settings: SessionSettings,
                claimsHolders: SessionClaimsHolders,
            ) =>
                new CleanupSessions(
                    sessions,
                    policies,
                    changeState,
                    retentionDefaults(settings),
                    claimsHolders,
                ),
        },
        {
            // One registry per application, not per process.
            provide: SessionClaimsHolders,
            useFactory: () => new SessionClaimsHolders(),
        },
        SessionMaintenanceJob,
        {
            provide: SESSION_MAINTENANCE_SETTINGS,
            inject: [ConfigService],
            useFactory: (config: ConfigService) => ({
                cleanupIntervalMs:
                    config.getOrThrow<number>("SESSION_TIDY_UP_INTERVAL") *
                    1000,
            }),
        },
        NestSessionEventPublisher,
        {
            provide: SESSION_EVENT_PUBLISHER,
            useExisting: NestSessionEventPublisher,
        },
        {
            provide: SESSION_CANCELLATION_PUBLISHER,
            useExisting: NestSessionEventPublisher,
        },
        {
            provide: SESSION_CREATION_PUBLISHER,
            useExisting: NestSessionEventPublisher,
        },
        OtelSessionMetrics,
        OtelSessionTelemetry,
        {
            provide: ChangeSessionState,
            inject: [SESSION_REPOSITORY, SESSION_EVENT_PUBLISHER],
            useFactory: (
                repository: SessionRepository,
                events: SessionEventPublisher,
            ) => new ChangeSessionState(repository, events),
        },
        {
            provide: CancelSession,
            inject: [
                SessionStore,
                ChangeSessionState,
                SESSION_CANCELLATION_PUBLISHER,
                SessionLoggerService,
                AuditLogService,
            ],
            useFactory: (
                store: SessionStore,
                changeState: ChangeSessionState,
                events: SessionCancellationPublisher,
                sessionLog: SessionLoggerService,
                auditLog: AuditLogService,
            ) =>
                new CancelSession(
                    store,
                    changeState,
                    events,
                    async (session, { reason, actor, requestMeta }) => {
                        sessionLog.logSessionCancelled(session, {
                            reason,
                            actor,
                        });
                        await auditLog.record({
                            tenantId: session.tenantId,
                            actionType: "session_cancelled",
                            actor,
                            after: {
                                sessionId: session.sessionId,
                                ...(reason ? { reason } : {}),
                            },
                            requestMeta,
                        });
                    },
                ),
        },
        {
            provide: LEGAL_HOLD_REPOSITORY,
            useClass: TypeOrmLegalHoldRepository,
        },
        {
            provide: LegalHolds,
            inject: [LEGAL_HOLD_REPOSITORY, SessionStore, AuditLogService],
            useFactory: (
                holds: LegalHoldRepository,
                store: SessionStore,
                auditLog: AuditLogService,
            ) =>
                new LegalHolds(
                    holds,
                    store,
                    ({ action, hold, actor, requestMeta }) =>
                        auditLog.record({
                            tenantId: hold.tenantId,
                            actionType:
                                action === "set"
                                    ? "legal_hold_set"
                                    : "legal_hold_lifted",
                            actor,
                            ...(action === "set"
                                ? { after: legalHoldAuditView(hold) }
                                : { before: legalHoldAuditView(hold) }),
                            requestMeta,
                        }),
                ),
        },
        SessionConfigService,
        {
            provide: SESSION_SETTINGS,
            inject: [ConfigService],
            useFactory: (config: ConfigService) => ({
                defaultTtlSeconds: config.getOrThrow<number>("SESSION_TTL"),
                defaultCleanupMode:
                    config.get<string>("SESSION_CLEANUP_MODE") === "anonymize"
                        ? SessionCleanupMode.Anonymize
                        : SessionCleanupMode.Full,
                defaultEvidenceRetentionSeconds:
                    config.get<number>("SESSION_EVIDENCE_RETENTION") ?? null,
                defaultLogRetentionSeconds:
                    config.get<number>("SESSION_LOG_RETENTION") ?? null,
                defaultKeepIssuanceRecords:
                    config.get<boolean>("SESSION_KEEP_ISSUANCE_RECORDS") ??
                    true,
            }),
        },
        SessionEventsService,
        SessionStreamSlots,
        provideWebhookEndpointReferenceSource(
            Session,
            sessionWebhookEndpointReferences,
        ),
        { provide: SESSION_REPOSITORY, useClass: TypeOrmSessionRepository },
    ],
    exports: [
        SessionStore,
        OfferClaimsRemoved,
        CreateSession,
        ChangeSessionState,
        ResolveExternalAuthorizationSession,
        TxCodeAttempts,
        SessionConfigService,
        SessionEventsService,
        SessionLoggingModule,
        LegalHolds,
        SessionClaimsHolders,
    ],
    controllers: [
        SessionController,
        LegalHoldController,
        SessionConfigController,
        SessionEventsController,
    ],
})
export class SessionModule {}
