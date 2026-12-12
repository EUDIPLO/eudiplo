import { type Attributes, SpanStatusCode, trace } from "@opentelemetry/api";
import type { MetricService } from "nestjs-otel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runWithLogContext } from "../../platform/observability/log-context.js";
import { SessionStatus } from "../domain/session-state.js";
import {
    MAX_FAILURE_CODE_LABELS,
    OTHER_FAILURE_CODE,
    OtelSessionTelemetry,
    SESSION_SPAN_ATTRIBUTES,
} from "./otel-session-telemetry.js";

interface RecordedSpan {
    attributes: Attributes;
    events: { name: string; attributes?: Attributes }[];
    status: { code: SpanStatusCode; message?: string };
}

afterEach(() => {
    vi.restoreAllMocks();
});

function setup() {
    const instruments = {
        eudiplo_sessions_created: { add: vi.fn() },
        eudiplo_sessions_finished: { add: vi.fn() },
        eudiplo_session_phase_duration: { record: vi.fn() },
    };
    const metrics = {
        getCounter: vi.fn(
            (name: keyof typeof instruments) => instruments[name],
        ),
        getHistogram: vi.fn(
            (name: keyof typeof instruments) => instruments[name],
        ),
    } as unknown as MetricService;
    return {
        telemetry: new OtelSessionTelemetry(metrics),
        created: instruments.eudiplo_sessions_created.add,
        finished: instruments.eudiplo_sessions_finished.add,
        duration: instruments.eudiplo_session_phase_duration.record,
    };
}

function recordingSpan() {
    const recorded: RecordedSpan = {
        attributes: {},
        events: [],
        status: { code: SpanStatusCode.UNSET },
    };
    const span = {
        setAttributes: (attributes: Attributes) => {
            Object.assign(recorded.attributes, attributes);
            return span;
        },
        addEvent: (name: string, attributes?: Attributes) => {
            recorded.events.push({ name, attributes });
            return span;
        },
        setStatus: (status: RecordedSpan["status"]) => {
            recorded.status = status;
            return span;
        },
    };
    return { recorded, span: span as never };
}

/** Runs `fn` with a recording span as the active span. */
function inSpan(fn: () => void): RecordedSpan {
    const { recorded, span } = recordingSpan();
    const spy = vi.spyOn(trace, "getActiveSpan").mockReturnValue(span);
    fn();
    spy.mockRestore();
    return recorded;
}

const createdAt = new Date("2026-12-01T10:00:00Z");
const base = {
    sessionId: "6a1f6c3e-0000-4000-8000-000000000001",
    tenantId: "tenant-a",
    sessionType: "verification" as const,
    configId: "pid-presentation",
    createdAt,
};

describe("OtelSessionTelemetry", () => {
    it("marks a failed session's span as an error with the failure code", () => {
        const { telemetry, finished, duration } = setup();
        const span = inSpan(() =>
            telemetry.onStatusChanged({
                ...base,
                status: SessionStatus.Failed,
                updatedAt: new Date("2026-12-01T10:00:30Z"),
                failureCode: "access_denied",
            }),
        );
        expect(span.status).toEqual({
            code: SpanStatusCode.ERROR,
            message: "Session failed: access_denied",
        });
        expect(span.events.map((event) => event.name)).toEqual([
            "session.failed",
        ]);
        expect(span.attributes).toMatchObject({
            [SESSION_SPAN_ATTRIBUTES.sessionId]: base.sessionId,
            [SESSION_SPAN_ATTRIBUTES.status]: "failed",
            [SESSION_SPAN_ATTRIBUTES.failureCode]: "access_denied",
            [SESSION_SPAN_ATTRIBUTES.configId]: "pid-presentation",
        });
        expect(finished).toHaveBeenCalledExactlyOnceWith(1, {
            tenant_id: "tenant-a",
            session_type: "verification",
            config_id: "pid-presentation",
            status: "failed",
            failure_code: "access_denied",
        });
        expect(duration).toHaveBeenCalledExactlyOnceWith(30, {
            tenant_id: "tenant-a",
            session_type: "verification",
            config_id: "pid-presentation",
            phase: "created_to_finished",
            status: "failed",
        });
    });

    it("records the fetch phase without counting the session as finished", () => {
        const { telemetry, finished, duration } = setup();
        const span = inSpan(() =>
            telemetry.onStatusChanged({
                ...base,
                status: SessionStatus.Fetched,
                updatedAt: new Date("2026-12-01T10:00:05Z"),
            }),
        );
        expect(span.status.code).toBe(SpanStatusCode.UNSET);
        expect(finished).not.toHaveBeenCalled();
        expect(duration).toHaveBeenCalledExactlyOnceWith(5, {
            tenant_id: "tenant-a",
            session_type: "verification",
            config_id: "pid-presentation",
            phase: "created_to_fetched",
        });
    });

    it("counts created sessions by type and config", () => {
        const { telemetry, created } = setup();
        const span = inSpan(() =>
            telemetry.onCreated({
                sessionId: base.sessionId,
                tenantId: "tenant-a",
                sessionType: "issuance",
                configId: "multiple",
            }),
        );
        expect(created).toHaveBeenCalledExactlyOnceWith(1, {
            tenant_id: "tenant-a",
            session_type: "issuance",
            config_id: "multiple",
        });
        expect(span.events.map((event) => event.name)).toEqual([
            "session.created",
        ]);
    });

    it("reports free-text and surplus failure codes as `other`", () => {
        const { telemetry, finished } = setup();
        const fail = (failureCode: string) =>
            telemetry.onStatusChanged({
                ...base,
                status: SessionStatus.Failed,
                updatedAt: new Date(),
                failureCode,
            });
        fail("Max Mustermann, born 1970");
        expect(finished.mock.lastCall?.[1].failure_code).toBe(
            OTHER_FAILURE_CODE,
        );
        for (let i = 0; i < MAX_FAILURE_CODE_LABELS + 5; i++) fail(`code_${i}`);
        const labels = new Set(
            finished.mock.calls.map(
                ([, attributes]) => attributes.failure_code,
            ),
        );
        expect(labels.size).toBe(MAX_FAILURE_CODE_LABELS + 1);
    });

    it("never throws into the request that changed the status", () => {
        const { telemetry, finished } = setup();
        finished.mockImplementation(() => {
            throw new Error("exporter broken");
        });
        expect(() =>
            telemetry.onStatusChanged({
                ...base,
                status: SessionStatus.Completed,
                updatedAt: new Date(),
            }),
        ).not.toThrow();
    });

    it("writes only allow-listed, non-sensitive span attributes", () => {
        const { telemetry } = setup();
        const allowed = new Set<string>(Object.values(SESSION_SPAN_ATTRIBUTES));
        const sensitive =
            /nonce|token|code_verifier|tx_code|claim|credential(?!_configuration)|secret|password|jwt|key/i;
        const spans = [
            inSpan(() =>
                telemetry.onCreated({
                    sessionId: base.sessionId,
                    tenantId: "tenant-a",
                    sessionType: "issuance",
                    configId: "pid",
                }),
            ),
            ...Object.values(SessionStatus).map((status) =>
                inSpan(() =>
                    telemetry.onStatusChanged({
                        ...base,
                        status,
                        updatedAt: new Date(),
                        failureCode: "invalid_presentation",
                    }),
                ),
            ),
        ];
        for (const span of spans) {
            const keys = [
                ...Object.keys(span.attributes),
                ...span.events.flatMap((event) =>
                    Object.keys(event.attributes ?? {}),
                ),
            ];
            for (const key of keys) {
                expect(allowed).toContain(key);
                expect(key).not.toMatch(sensitive);
            }
        }
    });

    it("still records metrics when no span is active", () => {
        const { telemetry, finished } = setup();
        expect(trace.getActiveSpan()).toBeUndefined();
        telemetry.onStatusChanged({
            ...base,
            status: SessionStatus.Expired,
            updatedAt: new Date(),
        });
        expect(finished).toHaveBeenCalledOnce();
    });

    it("adds only the event to the request span, which keeps its session and status", () => {
        const { telemetry } = setup();
        const request = recordingSpan();
        const business = recordingSpan();
        const spy = vi
            .spyOn(trace, "getActiveSpan")
            .mockReturnValue(request.span);
        runWithLogContext(() => {
            spy.mockReturnValue(business.span);
            telemetry.onStatusChanged({
                ...base,
                status: SessionStatus.Failed,
                updatedAt: new Date(),
                failureCode: "access_denied",
            });
        });
        expect(request.recorded.events.map((event) => event.name)).toEqual([
            "session.failed",
        ]);
        expect(request.recorded.attributes).toEqual({});
        expect(request.recorded.status.code).toBe(SpanStatusCode.UNSET);
        expect(business.recorded.attributes).toMatchObject({
            [SESSION_SPAN_ATTRIBUTES.sessionId]: base.sessionId,
        });
        expect(business.recorded.status.code).toBe(SpanStatusCode.ERROR);
    });

    it.each([
        ["without a creation time", undefined],
        ["created after the change", new Date("2027-01-01T00:00:00Z")],
    ])("records no duration %s but counts the session", (_, created) => {
        const { telemetry, finished, duration } = setup();
        telemetry.onStatusChanged({
            ...base,
            createdAt: created,
            status: SessionStatus.Completed,
            updatedAt: new Date("2026-12-01T10:00:30Z"),
        });
        expect(duration).not.toHaveBeenCalled();
        expect(finished).toHaveBeenCalledOnce();
    });

    it("leaves a request span without business span unmarked, with the code on the event", () => {
        const { telemetry } = setup();
        const request = recordingSpan();
        vi.spyOn(trace, "getActiveSpan").mockReturnValue(request.span);
        runWithLogContext(() =>
            telemetry.onStatusChanged({
                ...base,
                status: SessionStatus.Failed,
                updatedAt: new Date(),
                failureCode: "trust_chain_not_trusted",
            }),
        );
        expect(request.recorded.attributes).toEqual({});
        expect(request.recorded.status.code).toBe(SpanStatusCode.UNSET);
        expect(request.recorded.events).toEqual([
            {
                name: "session.failed",
                attributes: expect.objectContaining({
                    [SESSION_SPAN_ATTRIBUTES.failureCode]:
                        "trust_chain_not_trusted",
                }),
            },
        ]);
    });
});
