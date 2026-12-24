import { Inject, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { isSpanContextValid, TraceFlags, trace } from "@opentelemetry/api";
import { Repository } from "typeorm";
import {
    SessionLogEntry,
    SessionLogLevel,
} from "../entities/session-log-entry.entity.js";
import {
    SESSION_LOGGING_SETTINGS,
    type SessionLoggingSettings,
    type SessionStoreMode,
} from "./session-logging-settings.js";

/**
 * ID of the trace the current request belongs to, for the link from an entry
 * to its trace. None without OpenTelemetry or when the trace is not sampled:
 * the link would lead nowhere.
 */
function exportedTraceId(): string | undefined {
    const span = trace.getActiveSpan()?.spanContext();
    if (!span || !isSpanContextValid(span)) return undefined;
    const sampled =
        (span.traceFlags & TraceFlags.SAMPLED) === TraceFlags.SAMPLED;
    return sampled ? span.traceId : undefined;
}

@Injectable()
export class SessionLogStoreService {
    private readonly mode: SessionStoreMode;
    private lastTimestamp = 0;

    constructor(
        @InjectRepository(SessionLogEntry)
        private readonly logRepository: Repository<SessionLogEntry>,
        @Inject(SESSION_LOGGING_SETTINGS)
        private readonly settings: SessionLoggingSettings,
    ) {
        this.mode = this.settings.storeMode;
    }

    /**
     * Append a log entry to the database if the store mode allows it.
     */
    async append(
        sessionId: string,
        level: SessionLogLevel,
        message: string,
        stage?: string,
        detail?: Record<string, unknown>,
    ): Promise<void> {
        if (!this.stores(sessionId, level)) return;
        await this.logRepository.save(
            this.entry(sessionId, level, message, stage, detail),
        );
    }

    /**
     * {@link append}, unless the session has `limit` entries of this stage
     * already. A soft limit: concurrent requests may pass it by a few.
     */
    async appendLimited(
        limit: number,
        sessionId: string,
        level: SessionLogLevel,
        message: string,
        stage: string,
        detail?: Record<string, unknown>,
    ): Promise<void> {
        if (!this.stores(sessionId, level)) return;
        // Timed before the count, during which later steps may be appended.
        const entry = this.entry(sessionId, level, message, stage, detail);
        const stored = await this.logRepository.count({
            where: { sessionId, stage },
        });
        if (stored >= limit) return;
        await this.logRepository.save(entry);
    }

    /** With "verbose", the loggers also add errorStack to error entries. */
    private stores(sessionId: string, level: SessionLogLevel): boolean {
        if (!sessionId || this.mode === "off") return false;
        return this.mode !== "errors" || level !== "info";
    }

    /** The entry as of now, in the current trace. */
    private entry(
        sessionId: string,
        level: SessionLogLevel,
        message: string,
        stage?: string,
        detail?: Record<string, unknown>,
    ) {
        const traceId = exportedTraceId();
        return {
            sessionId,
            level,
            message,
            stage,
            detail: traceId ? { ...detail, traceId } : detail,
            timestamp: this.nextTimestamp(),
        };
    }

    /**
     * Now, but later than the entry before, so that steps keep their order.
     * The database default has a resolution of one second on SQLite, too
     * coarse to order the steps of one request.
     */
    private nextTimestamp(): Date {
        this.lastTimestamp = Math.max(Date.now(), this.lastTimestamp + 1);
        return new Date(this.lastTimestamp);
    }

    /**
     * Retrieve all log entries for a session, ordered by timestamp.
     */
    findBySessionId(sessionId: string): Promise<SessionLogEntry[]> {
        return this.logRepository.find({
            where: { sessionId },
            order: { timestamp: "ASC" },
        });
    }

    /**
     * Delete all log entries for a session.
     */
    deleteBySessionId(sessionId: string): Promise<void> {
        return this.logRepository.delete({ sessionId }).then(() => undefined);
    }
}
