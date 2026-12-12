import type { SessionStatus, SessionType } from "../domain/session-state.js";

export const SESSION_EVENT_PUBLISHER = Symbol("SESSION_EVENT_PUBLISHER");
export const SESSION_STATUS_CHANGED = "session.status.changed";

export interface SessionStatusChangedEvent {
    sessionId: string;
    tenantId: string;
    status: SessionStatus;
    updatedAt: Date;
    /** Classification for telemetry, see `sessionTelemetryLabels`. */
    sessionType: SessionType;
    configId?: string;
    /** When the session was created, if the caller knew it. */
    createdAt?: Date;
    /** Machine-readable failure code of a failed session. */
    failureCode?: string;
}

export interface SessionEventPublisher {
    publishStatusChanged(event: SessionStatusChangedEvent): void;
}

export const SESSION_CREATION_PUBLISHER = Symbol("SESSION_CREATION_PUBLISHER");
export const SESSION_CREATED = "session.created";

/** A session was persisted (an offer or a presentation request). */
export interface SessionCreatedEvent {
    sessionId: string;
    tenantId: string;
    sessionType: SessionType;
    configId?: string;
}

export interface SessionCreationPublisher {
    publishCreated(event: SessionCreatedEvent): void;
}

export const SESSION_CANCELLATION_PUBLISHER = Symbol(
    "SESSION_CANCELLATION_PUBLISHER",
);
export const SESSION_CANCELLED = "session.cancelled";

/** An operator cancelled a pending session, published after it was persisted. */
export interface SessionCancelledEvent {
    sessionId: string;
    tenantId: string;
    reason?: string;
}

export interface SessionCancellationPublisher {
    publishCancelled(event: SessionCancelledEvent): void;
}
