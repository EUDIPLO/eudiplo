import type { EventOutcome } from "@eudiplo/config-format/event-register.js";
import type { EventReason } from "../domain/event-reasons.js";
import type { EventType } from "../domain/event-types.js";

/** What a caller records; the register adds ID, sequence, time and hashes. */
export interface RecordEventInput {
    tenantId: string;
    type: EventType;
    /** Defaults to `success`. */
    outcome?: EventOutcome;
    sessionId?: string | null;
    /** The session's caller reference (`Session.reference`). */
    reference?: string | null;
    /**
     * Why the step failed. The register keeps it forever, so it is a fixed
     * text; what came with the request goes to `diagnosis`.
     */
    reason?: EventReason | null;
    /** JSON values only; identifiers, outcomes and digests (see `EVENT_TYPES`). */
    details?: Record<string, unknown> | null;
    /**
     * What the operator needs to understand a failure and the register does
     * not keep, such as the message of the error or the trust list URL that
     * did not load. Not recorded; only the listeners of
     * {@link EVENT_RECORDED} get it. The session log is off by default, so
     * whoever sets it makes sure that the server log or a stored record,
     * such as the session, has the cause too.
     */
    diagnosis?: string;
}

/**
 * Emitted with the {@link RecordEventInput} once the event is stored, so not
 * for failures beyond the register's limit per session.
 */
export const EVENT_RECORDED = "event-register.recorded";

/**
 * Appends events to a tenant's event register. `record` resolves once the
 * event is stored and rejects when it could not be: callers on the success
 * path let that fail their step, so no credential leaves without its
 * evidence. `recordQuietly` is for failure paths, where the original error
 * must not be replaced by a register error; it logs instead.
 */
export interface EventRecorder {
    record(input: RecordEventInput): Promise<void>;
    recordQuietly(input: RecordEventInput): Promise<void>;
    /**
     * `hmac-sha-256:` and the hex HMAC of a value's RFC 8785 JSON under a key
     * derived from the instance's encryption key, scoped to the tenant. For
     * content with guessable values, such as claims: the operator can
     * recompute it from the content, a reader of the register cannot test
     * guesses against it.
     */
    keyedDigest(tenantId: string, value: unknown): Promise<string>;
}

export const EVENT_RECORDER = Symbol("EVENT_RECORDER");

/** Records nothing; the default of classes that tests construct directly. */
export const NO_EVENTS: EventRecorder = {
    record: () => Promise.resolve(),
    recordQuietly: () => Promise.resolve(),
    keyedDigest: () => Promise.resolve(""),
};
