import { Inject, Injectable } from "@nestjs/common";
import { PinoLogger } from "nestjs-pino";
import type { CancellationActor } from "../application/cancel-session.js";
import { SessionLogLevel } from "../entities/session-log-entry.entity.js";
import { SessionLogStoreService } from "./session-log-store.service.js";
import {
    SESSION_LOGGING_SETTINGS,
    type SessionLoggingSettings,
} from "./session-logging-settings.js";

/**
 * Context for audit logging operations.
 */
export interface AuditLogContext {
    sessionId: string;
    tenantId?: string;
    flowType: "OID4VCI" | "OID4VP" | "ISO18013";
    stage?: string;
}

/** Options of an error in a flow. */
interface FlowErrorOptions {
    /**
     * The request was refused, the server did not fail: a `warn` in the server
     * log. The session log keeps `error`.
     */
    refused?: boolean;
}

/** Entries of refused requests stored per session. */
export const MAX_REFUSED_REQUEST_ENTRIES = 20;

/** Most failed authorizations stored per session. */
export const MAX_FAILED_AUTHORIZATION_ENTRIES = 20;

/** Most notes about skipped or tolerated checks stored per session. */
export const MAX_NOTE_ENTRIES = 20;

/**
 * Service for persisting audit events to the database.
 *
 * This service is focused on compliance/audit logging only.
 * For debug/observability logging, use the Pino logger directly
 * which exports to Loki via OpenTelemetry.
 *
 * What belongs here: each step of the flow and its result, every refusal with
 * its reason, and every check that was skipped or whose failure was tolerated.
 * What does not: how a result was reached (caches, fetches, parsing, key
 * lookups), which stays a debug line. Steps recorded in the event register
 * arrive through `RegisterEventSessionLog`; do not log them here again.
 *
 * A refusal is an `error` of the session, whose flow it ends or blocks, but a
 * `warn` in the server log, where `error` means that the server failed.
 *
 * Never pass secrets, tokens, nonces or claim values: the entries are readable
 * through `GET /api/session/{id}/logs`.
 */
@Injectable()
export class SessionLoggerService {
    private readonly isEnabled: boolean;
    private readonly verbose: boolean;

    constructor(
        private readonly logger: PinoLogger,
        @Inject(SESSION_LOGGING_SETTINGS)
        private readonly settings: SessionLoggingSettings,
        private readonly logStore: SessionLogStoreService,
    ) {
        this.logger.setContext("SessionLoggerService");
        this.isEnabled = this.settings.enabled;
        this.verbose = this.settings.storeMode === "verbose";
    }

    private persistLog(
        context: Pick<AuditLogContext, "sessionId">,
        level: SessionLogLevel,
        message: string,
        stage?: string,
        detail?: Record<string, unknown>,
    ): void {
        this.logStore
            .append(context.sessionId, level, message, stage, detail)
            .catch((error) => this.logStoreFailure(context, error));
    }

    /** The flow goes on without the entry, but its loss must be visible. */
    private logStoreFailure(
        { sessionId }: Pick<AuditLogContext, "sessionId">,
        error: unknown,
    ): void {
        // Only the message: a database error also holds the query's parameters.
        this.logger.warn(
            { sessionId },
            `Could not store an entry of the session log: ${error instanceof Error ? error.message : String(error)}`,
        );
    }

    /**
     * Log one step of a flow with its result, for steps without a method of
     * their own below.
     */
    logStep(
        context: Pick<AuditLogContext, "sessionId" | "tenantId">,
        level: SessionLogLevel,
        stage: string,
        message: string,
        detail?: Record<string, unknown>,
        { refused = false }: FlowErrorOptions = {},
    ) {
        if (!this.shouldLog()) return;

        this.logger[level === "error" && refused ? "warn" : level](
            { ...detail, ...context, stage },
            message,
        );
        this.persistLog(context, level, message, stage, detail);
    }

    /**
     * Log why an authorization for the offer of a session failed. The wallet can
     * start another one, so only the first
     * {@link MAX_FAILED_AUTHORIZATION_ENTRIES} of a session are stored.
     */
    logFailedAuthorization(
        context: Pick<AuditLogContext, "sessionId" | "tenantId">,
        message: string,
    ) {
        if (!this.shouldLog()) return;

        const stage = "authorization_failed";
        this.logger.warn({ ...context, stage }, message);
        this.logStore
            .appendLimited(
                MAX_FAILED_AUTHORIZATION_ENTRIES,
                context.sessionId,
                "error",
                message,
                stage,
            )
            .catch((error) => this.logStoreFailure(context, error));
    }

    /**
     * Store that a check was skipped or its failure tolerated. Not written to
     * the server log: whoever reports it logs it there. A wallet can repeat
     * the request, so only the first {@link MAX_NOTE_ENTRIES} of a session are
     * stored.
     */
    logNote(
        context: Pick<AuditLogContext, "sessionId" | "tenantId">,
        note: string,
    ) {
        if (!this.shouldLog()) return;

        this.logStore
            .appendLimited(
                MAX_NOTE_ENTRIES,
                context.sessionId,
                "warn",
                note,
                "check",
            )
            .catch((error) => this.logStoreFailure(context, error));
    }

    /**
     * Log a wallet request that was refused without changing the session, such
     * as a response that does not decrypt. Whoever knows the request URL can
     * repeat it at will, so only the first
     * {@link MAX_REFUSED_REQUEST_ENTRIES} of a session are stored.
     */
    logRefusedRequest(
        context: AuditLogContext,
        error: Error,
        additionalData?: Record<string, unknown>,
    ) {
        if (!this.shouldLog()) return;

        const message = `[${context.flowType}] Request refused: ${error.message}`;

        this.logger.warn(
            { ...context, event: "request_refused", ...additionalData },
            message,
        );
        this.logStore
            .appendLimited(
                MAX_REFUSED_REQUEST_ENTRIES,
                context.sessionId,
                "error",
                message,
                "request_refused",
                {
                    errorName: error.name,
                    errorMessage: error.message,
                    ...(this.verbose && { errorStack: error.stack }),
                    ...additionalData,
                },
            )
            .catch((error) => this.logStoreFailure(context, error));
    }

    private shouldLog(): boolean {
        return this.isEnabled;
    }

    /**
     * Log session flow start (audit event - persisted to DB)
     */
    logFlowStart(context: AuditLogContext, additionalData?: any) {
        if (!this.shouldLog()) return;

        const message = `[${context.flowType}] Flow started for session ${context.sessionId} in tenant ${context.tenantId}`;

        this.logger.info(
            {
                ...context,
                event: "flow_start",
                stage: "initialization",
                ...additionalData,
            },
            message,
        );
        this.persistLog(
            context,
            "info",
            message,
            "initialization",
            additionalData,
        );
    }

    /**
     * Log session flow completion (audit event - persisted to DB)
     */
    logFlowComplete(context: AuditLogContext, additionalData?: any) {
        if (!this.shouldLog()) return;

        const message = `[${context.flowType}] Flow completed for session ${context.sessionId}`;

        this.logger.info(
            {
                ...context,
                event: "flow_complete",
                stage: "completion",
                ...additionalData,
            },
            message,
        );
        this.persistLog(context, "info", message, "completion", additionalData);
    }

    /**
     * Log session flow error (audit event - persisted to DB)
     */
    logFlowError(
        context: AuditLogContext,
        error: Error,
        additionalData?: any,
        { refused = false }: FlowErrorOptions = {},
    ) {
        if (!this.shouldLog()) return;

        const message = `[${context.flowType}] Flow error for session ${context.sessionId}: ${error.message}`;

        this.logger[refused ? "warn" : "error"](
            {
                ...context,
                event: "flow_error",
                error: {
                    name: error.name,
                    message: error.message,
                    stack: error.stack,
                },
                ...additionalData,
            },
            message,
        );
        this.persistLog(context, "error", message, "error", {
            errorName: error.name,
            errorMessage: error.message,
            ...(this.verbose && { errorStack: error.stack }),
            ...additionalData,
        });
    }

    /**
     * Log credential issuance step (audit event - persisted to DB)
     */
    logCredentialIssuance(
        context: AuditLogContext,
        credentialType: string,
        additionalData?: any,
    ) {
        if (!this.shouldLog()) return;

        const message = `[${context.flowType}] Issuing credential of type ${credentialType} for session ${context.sessionId}`;

        this.logger.info(
            {
                ...context,
                event: "credential_issuance",
                stage: "credential_creation",
                credentialType,
                ...additionalData,
            },
            message,
        );
        this.persistLog(context, "info", message, "credential_creation", {
            credentialType,
            ...additionalData,
        });
    }

    /**
     * Log credential presentation verification (audit event - persisted to DB)
     */
    logCredentialVerification(
        context: AuditLogContext,
        verificationResult: boolean,
        additionalData?: any,
    ) {
        if (!this.shouldLog()) return;

        const message = `[${context.flowType}] Credential verification ${verificationResult ? "succeeded" : "failed"} for session ${context.sessionId}`;
        const level = verificationResult ? "info" : "warn";

        this.logger[level](
            {
                ...context,
                event: "credential_verification",
                stage: "verification",
                verificationResult,
                ...additionalData,
            },
            message,
        );
        this.persistLog(context, level, message, "verification", {
            verificationResult,
            ...additionalData,
        });
    }

    /**
     * Log generic session error (audit event - persisted to DB)
     */
    logError(
        context: AuditLogContext,
        error: Error,
        message: string,
        additionalData?: any,
        { refused = false }: FlowErrorOptions = {},
    ) {
        if (!this.shouldLog()) return;

        const fullMessage = `[${context.flowType}] ${message}: ${error.message}`;

        this.logger[refused ? "warn" : "error"](
            {
                ...context,
                error: {
                    name: error.name,
                    message: error.message,
                    stack: error.stack,
                },
                ...additionalData,
            },
            fullMessage,
        );
        this.persistLog(context, "error", fullMessage, context.stage, {
            errorName: error.name,
            errorMessage: error.message,
            ...(this.verbose && { errorStack: error.stack }),
            ...additionalData,
        });
    }

    /**
     * Log that an operator cancelled a pending session (audit event - persisted to DB)
     */
    logSessionCancelled(
        context: { sessionId: string; tenantId: string },
        detail: { reason?: string; actor?: CancellationActor },
    ) {
        if (!this.shouldLog()) return;

        const message = `Session ${context.sessionId} cancelled`;

        this.logger.info(
            { ...context, event: "session_cancelled", ...detail },
            message,
        );
        this.persistLog(context, "info", message, "cancellation", detail);
    }
}
