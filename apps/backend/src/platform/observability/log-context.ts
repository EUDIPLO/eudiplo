import { AsyncLocalStorage } from "node:async_hooks";
import { type Span, trace } from "@opentelemetry/api";

/** Span attributes that identify the session a request handles. */
export const SESSION_ID_ATTRIBUTE = "session.id";
export const SESSION_TENANT_ATTRIBUTE = "session.tenantId";

/** Fields added to every log line of a request once it is bound to a session. */
export interface LogContextFields {
    sessionId?: string;
    tenantId?: string;
}

/** Most notes kept for a session that is not known yet. */
const MAX_EARLY_NOTES = 10;

/** Receives what {@link noteForSession} reports. */
export type SessionNoteSink = (note: string) => void;

interface LogContext {
    fields: LogContextFields;
    /** Writes to the session log of the bound session. */
    noteSink?: SessionNoteSink;
    /** Reported before the request was bound to a session. */
    earlyNotes: string[];
    /** The span of the incoming request, i.e. the root of the request's trace. */
    requestSpan?: Span;
}

const storage = new AsyncLocalStorage<LogContext>();

/**
 * Run `fn` with an empty log context. Everything `fn` starts asynchronously
 * shares the context, so a session bound later in the request applies to all
 * following log lines of that request.
 */
export function runWithLogContext<T>(fn: () => T): T {
    return storage.run(
        { fields: {}, earlyNotes: [], requestSpan: trace.getActiveSpan() },
        fn,
    );
}

/**
 * Bind the request to a session: later log lines carry `sessionId` and
 * `tenantId`, and the request span and the current span get `session.id` and
 * `session.tenantId`. A request stays bound to the first session it resolved,
 * e.g. the issuance session of a chained authorization; the current span
 * still gets the session it handles.
 *
 * @param noteSink Receives the notes of the request ({@link noteForSession})
 */
export function bindSessionToLogContext(
    session: {
        id: string;
        tenantId: string;
    },
    noteSink?: SessionNoteSink,
): void {
    const attributes = {
        [SESSION_ID_ATTRIBUTE]: session.id,
        [SESSION_TENANT_ATTRIBUTE]: session.tenantId,
    };
    const context = storage.getStore();
    const activeSpan = trace.getActiveSpan();
    if (context && !context.fields.sessionId) {
        context.fields = { sessionId: session.id, tenantId: session.tenantId };
        context.noteSink = noteSink;
        for (const note of context.earlyNotes.splice(0)) noteSink?.(note);
        context.requestSpan?.setAttributes(attributes);
    }
    if (activeSpan && activeSpan !== context?.requestSpan)
        activeSpan.setAttributes(attributes);
}

/**
 * Report to the session log of the current request's session that a check
 * was not made or its failure tolerated, such as a status list that could not
 * be fetched in best-effort mode: the result alone does not show it. For
 * checks that do not know which session they run for; the caller still logs
 * the condition itself. A note made before the request is bound to a session,
 * such as for the wallet attestation, is kept until then. Does nothing outside
 * a request.
 *
 * @param note For people who may read the session: no secrets, no claim values
 */
export function noteForSession(note: string): void {
    const context = storage.getStore();
    if (!context) return;
    if (context.fields.sessionId) context.noteSink?.(note);
    else if (context.earlyNotes.length < MAX_EARLY_NOTES)
        context.earlyNotes.push(note);
}

/** Pino `mixin`: the session fields of the current request, if bound. */
export function logContextMixin(): LogContextFields {
    return { ...storage.getStore()?.fields };
}

/** The span of the incoming request the current code runs in, if any. */
export function getRequestSpan(): Span | undefined {
    return storage.getStore()?.requestSpan;
}
