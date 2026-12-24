import { Inject, Injectable, Logger } from "@nestjs/common";
import type { AuditActionType } from "./audit-action-types.js";
import {
    type AuditLogActor,
    type AuditLogRequestMeta,
    AuditLogService,
} from "./audit-log.service.js";

/** How a recorded read ended. */
type ReadOutcome = "allowed" | "not_found" | "failed";

export interface RecordReadInput {
    tenantId: string;
    actionType: AuditActionType;
    actor: AuditLogActor;
    /** The session read, absent for a read that is not about one session. */
    sessionId?: string;
    outcome: ReadOutcome;
    /** The HTTP status of a read that did not succeed. */
    status?: number;
    requestMeta?: AuditLogRequestMeta;
}

export interface RecordDenialInput {
    tenantId: string;
    actor: AuditLogActor;
    /** 401 or 403. */
    status: number;
    method: string;
    /** The route pattern, such as `/api/session/:id`; never the called URL. */
    route: string;
    reason: string;
    requestMeta?: AuditLogRequestMeta;
}

export interface RecordAuthenticationFailureInput {
    tenantId: string;
    clientId: string;
    reason: string;
}

/** What the audit log records besides changes, read once at startup. */
export interface AuditLogSettings {
    /** `AUDIT_LOG_READS` */
    reads: boolean;
    /** `AUDIT_LOG_DENIALS` */
    denials: boolean;
}

export const AUDIT_LOG_SETTINGS = Symbol("AUDIT_LOG_SETTINGS");

/** Identical denials or reads within this window are recorded once. */
export const REPEAT_WINDOW_MS = 60_000;
/** The most keys kept to suppress repeats, per instance. */
const MAX_TRACKED_ENTRIES = 10_000;
/** Session IDs a caller sends are cut to this length. */
const MAX_ID_LENGTH = 100;
/** Reasons are cut to this length so attacker input cannot bloat the log. */
const MAX_REASON_LENGTH = 200;

/**
 * Records security events in the tenant audit log: reads of sessions, their
 * evidence, the event register and the audit log (with `AUDIT_LOG_READS`),
 * refused management API requests and failed client authentication (unless
 * `AUDIT_LOG_DENIALS` is false).
 *
 * Recording never fails the request: an error is written to the application
 * log instead. Identical denials of one tenant within a minute are recorded
 * once, as are identical reads; the next entry after the window counts the
 * ones left out in `after.suppressed`. Denials count as identical when tenant,
 * actor, status, method and route match; the reason of the first is kept.
 * The count is per instance.
 */
@Injectable()
export class AccessAuditService {
    private readonly logger = new Logger(AccessAuditService.name);
    /** Denial key → end of its window and the repeats left out in it. */
    private readonly recentEntries = new Map<
        string,
        { until: number; suppressed: number }
    >();

    constructor(
        private readonly auditLog: AuditLogService,
        @Inject(AUDIT_LOG_SETTINGS) private readonly settings: AuditLogSettings,
    ) {}

    get readsEnabled(): boolean {
        return this.settings.reads;
    }

    get denialsEnabled(): boolean {
        return this.settings.denials;
    }

    async recordRead(input: RecordReadInput): Promise<void> {
        if (!this.readsEnabled) return;
        // The Web Client polls an open session page: one entry a minute.
        const suppressed = this.admit(
            [
                input.actionType,
                input.tenantId,
                input.actor.type,
                input.actor.id ?? "",
                // Any ID can be tried: an unknown one does not make a new key.
                input.outcome === "allowed" ? (input.sessionId ?? "") : "",
                input.outcome,
                input.status ?? "",
            ].join("\u0000"),
        );
        if (suppressed === undefined) return;
        await this.auditLog.recordSafely({
            tenantId: input.tenantId,
            actionType: input.actionType,
            actor: input.actor,
            after: {
                ...(input.sessionId
                    ? { sessionId: shorten(input.sessionId, MAX_ID_LENGTH) }
                    : {}),
                outcome: input.outcome,
                ...(input.status ? { status: input.status } : {}),
                ...(suppressed > 0 ? { suppressed } : {}),
            },
            requestMeta: input.requestMeta,
        });
    }

    async recordDenial(input: RecordDenialInput): Promise<void> {
        if (!this.denialsEnabled) return;
        const reason = shorten(input.reason);
        const suppressed = this.admit(
            [
                "access_denied",
                input.tenantId,
                input.actor.type,
                input.actor.id ?? "",
                input.status,
                input.method,
                input.route,
                // Not the reason: it can carry request input, such as a
                // configuration ID, and would make every request new.
            ].join("\u0000"),
        );
        if (suppressed === undefined) return;
        await this.auditLog.recordSafely({
            tenantId: input.tenantId,
            actionType: "access_denied",
            actor: input.actor,
            after: {
                status: input.status,
                method: input.method,
                route: input.route,
                reason,
                ...(suppressed > 0 ? { suppressed } : {}),
            },
            requestMeta: input.requestMeta,
        });
    }

    /** A failed client authentication; the secret is never passed here. */
    async recordAuthenticationFailure(
        input: RecordAuthenticationFailureInput,
    ): Promise<void> {
        if (!this.denialsEnabled) return;
        const suppressed = this.admit(
            [
                "client_authentication_failed",
                input.tenantId,
                input.clientId,
            ].join("\u0000"),
        );
        if (suppressed === undefined) return;
        await this.auditLog.recordSafely({
            tenantId: input.tenantId,
            actionType: "client_authentication_failed",
            actor: {
                type: "client",
                id: input.clientId,
                display: input.clientId,
            },
            after: {
                reason: input.reason,
                ...(suppressed > 0 ? { suppressed } : {}),
            },
        });
    }

    /**
     * `undefined` when an identical entry was recorded within the window,
     * otherwise the number of repeats left out since the last one.
     */
    private admit(key: string): number | undefined {
        const now = Date.now();
        const seen = this.recentEntries.get(key);
        if (seen && seen.until > now) {
            seen.suppressed++;
            return undefined;
        }
        this.recentEntries.delete(key);
        if (this.recentEntries.size >= MAX_TRACKED_ENTRIES) {
            this.forgetExpired(now);
        }
        this.recentEntries.set(key, {
            until: now + REPEAT_WINDOW_MS,
            suppressed: 0,
        });
        return seen?.suppressed ?? 0;
    }

    /** Drops ended windows, and the oldest keys while still over the limit. */
    private forgetExpired(now: number): void {
        for (const [key, { until }] of this.recentEntries) {
            if (until <= now) this.recentEntries.delete(key);
        }
        for (const key of this.recentEntries.keys()) {
            if (this.recentEntries.size < MAX_TRACKED_ENTRIES) break;
            this.recentEntries.delete(key);
        }
    }
}

function shorten(text: string, max = MAX_REASON_LENGTH): string {
    return text.length > max ? `${text.slice(0, max)}…` : text;
}
