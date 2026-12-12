import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import {
    type Attributes,
    type Counter,
    type Histogram,
    type Span,
    SpanStatusCode,
    trace,
} from "@opentelemetry/api";
import { MetricService } from "nestjs-otel";
import {
    getRequestSpan,
    SESSION_ID_ATTRIBUTE,
    SESSION_TENANT_ATTRIBUTE,
} from "../../platform/observability/log-context.js";
import { isTerminalStatus, SessionStatus } from "../domain/session-state.js";
import {
    SESSION_CREATED,
    SESSION_STATUS_CHANGED,
    type SessionCreatedEvent,
    type SessionStatusChangedEvent,
} from "../ports/session-event-publisher.js";

/**
 * Span attributes this adapter writes. Only ids of the session, tenant and
 * configuration, the status and a machine-readable failure code: never
 * claims, credentials, nonces, codes or tokens. The privacy test of this
 * adapter checks every attribute against this list.
 */
export const SESSION_SPAN_ATTRIBUTES = {
    sessionId: SESSION_ID_ATTRIBUTE,
    tenantId: SESSION_TENANT_ATTRIBUTE,
    type: "eudiplo.session.type",
    configId: "eudiplo.config.id",
    status: "eudiplo.session.status",
    failureCode: "eudiplo.failure.code",
} as const;

/** Buckets for the phase durations: one second to one day. */
const PHASE_DURATION_BUCKETS_SECONDS = [
    1, 2, 5, 10, 30, 60, 120, 300, 600, 1800, 3600, 7200, 21600, 86400,
];

/**
 * At most this many distinct failure codes become metric labels per process;
 * later ones are reported as `other`. Wallets choose their error codes, so
 * an unbounded set would let a wallet create arbitrarily many series.
 */
export const MAX_FAILURE_CODE_LABELS = 50;
const FAILURE_CODE_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
export const OTHER_FAILURE_CODE = "other";

/**
 * Records the session lifecycle in OpenTelemetry:
 *
 * - every status change as a span event (`session.fetched`,
 *   `session.completed`, ...) on the current span and the request span, with
 *   the status, config id and failure code as attributes; a failed session
 *   marks the current span as an error, also when the wallet sent the error;
 * - counters for created and finished sessions and a histogram of the time
 *   from creation to fetch and to the final status.
 *
 * Handlers run synchronously in the request that changed the status, so the
 * request's spans are still active. They never throw: telemetry must not
 * change the outcome of a wallet request.
 */
@Injectable()
export class OtelSessionTelemetry {
    private readonly logger = new Logger(OtelSessionTelemetry.name);
    private readonly created: Counter;
    private readonly finished: Counter;
    private readonly phaseDuration: Histogram;
    private readonly failureCodes = new Set<string>();

    constructor(metrics: MetricService) {
        this.created = metrics.getCounter("eudiplo_sessions_created", {
            description:
                "Sessions created (credential offers and presentation requests)",
        });
        this.finished = metrics.getCounter("eudiplo_sessions_finished", {
            description:
                "Sessions that reached a final status (completed, failed, expired, cancelled)",
        });
        this.phaseDuration = metrics.getHistogram(
            "eudiplo_session_phase_duration",
            {
                description:
                    "Time from the creation of a session until the wallet fetched it (created_to_fetched) or until its final status (created_to_finished)",
                unit: "s",
                advice: {
                    explicitBucketBoundaries: PHASE_DURATION_BUCKETS_SECONDS,
                },
            },
        );
    }

    @OnEvent(SESSION_CREATED)
    onCreated(event: SessionCreatedEvent): void {
        this.safely(() => {
            this.created.add(1, {
                tenant_id: event.tenantId,
                session_type: event.sessionType,
                config_id: event.configId ?? "",
            });
            this.annotate("session.created", {
                [SESSION_SPAN_ATTRIBUTES.sessionId]: event.sessionId,
                [SESSION_SPAN_ATTRIBUTES.tenantId]: event.tenantId,
                [SESSION_SPAN_ATTRIBUTES.type]: event.sessionType,
                ...(event.configId
                    ? { [SESSION_SPAN_ATTRIBUTES.configId]: event.configId }
                    : {}),
                [SESSION_SPAN_ATTRIBUTES.status]: SessionStatus.Active,
            });
        });
    }

    @OnEvent(SESSION_STATUS_CHANGED)
    onStatusChanged(event: SessionStatusChangedEvent): void {
        this.safely(() => {
            const failureCode =
                event.status === SessionStatus.Failed
                    ? spanFailureCode(event.failureCode)
                    : undefined;
            let errorMessage: string | undefined;
            if (event.status === SessionStatus.Failed) {
                errorMessage = failureCode
                    ? `Session failed: ${failureCode}`
                    : "Session failed";
            }
            this.annotate(
                `session.${event.status}`,
                {
                    [SESSION_SPAN_ATTRIBUTES.sessionId]: event.sessionId,
                    [SESSION_SPAN_ATTRIBUTES.tenantId]: event.tenantId,
                    [SESSION_SPAN_ATTRIBUTES.type]: event.sessionType,
                    ...(event.configId
                        ? { [SESSION_SPAN_ATTRIBUTES.configId]: event.configId }
                        : {}),
                    [SESSION_SPAN_ATTRIBUTES.status]: event.status,
                    ...(failureCode
                        ? { [SESSION_SPAN_ATTRIBUTES.failureCode]: failureCode }
                        : {}),
                },
                errorMessage,
            );
            this.record(event, failureCode);
        });
    }

    private record(
        event: SessionStatusChangedEvent,
        failureCode: string | undefined,
    ): void {
        const labels = {
            tenant_id: event.tenantId,
            session_type: event.sessionType,
            config_id: event.configId ?? "",
        };
        const terminal = isTerminalStatus(event.status);
        if (terminal) {
            this.finished.add(1, {
                ...labels,
                status: event.status,
                failure_code: failureCode ? this.failureLabel(failureCode) : "",
            });
        }
        if (!event.createdAt) return;
        const seconds =
            (event.updatedAt.getTime() - event.createdAt.getTime()) / 1000;
        if (Number.isNaN(seconds) || seconds < 0) return;
        if (event.status === SessionStatus.Fetched) {
            this.phaseDuration.record(seconds, {
                ...labels,
                phase: "created_to_fetched",
            });
        } else if (terminal) {
            this.phaseDuration.record(seconds, {
                ...labels,
                phase: "created_to_finished",
                status: event.status,
            });
        }
    }

    /** Bounds the number of distinct failure-code label values. */
    private failureLabel(code: string): string {
        if (code === OTHER_FAILURE_CODE || this.failureCodes.has(code))
            return code;
        if (this.failureCodes.size >= MAX_FAILURE_CODE_LABELS)
            return OTHER_FAILURE_CODE;
        this.failureCodes.add(code);
        return code;
    }

    /**
     * Adds the lifecycle event to the span that made the change and to its
     * request span, so a search for the request finds the outcome. Only a
     * business span below the request span gets the attributes and the
     * error status: one request can handle several sessions (an issuance
     * that starts a presentation), and the request span stays bound to the
     * first one (`bindSessionToLogContext`); its status stays the one the
     * HTTP instrumentation derives from the response code.
     */
    private annotate(
        name: string,
        attributes: Attributes,
        errorMessage?: string,
    ): void {
        const active = trace.getActiveSpan();
        const request = getRequestSpan();
        const business = active && active !== request ? active : undefined;
        business?.setAttributes(attributes);
        for (const span of new Set<Span | undefined>([business, request]))
            span?.addEvent(name, attributes);
        if (errorMessage)
            business?.setStatus({
                code: SpanStatusCode.ERROR,
                message: errorMessage,
            });
    }

    private safely(fn: () => void): void {
        try {
            fn();
        } catch (error) {
            this.logger.warn(
                `Failed to record session telemetry: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }
}

/**
 * A failure code as it may appear in telemetry: a short machine-readable
 * token. Anything else (free text a wallet put in its error code) is
 * reported as `other`.
 */
function spanFailureCode(code: string | undefined): string | undefined {
    if (!code) return undefined;
    return FAILURE_CODE_PATTERN.test(code) ? code : OTHER_FAILURE_CODE;
}
