import { Injectable } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import type { EventType } from "../../event-register/domain/event-types.js";
import {
    EVENT_RECORDED,
    type RecordEventInput,
} from "../../event-register/ports/event-recorder.js";
import type { SessionLogLevel } from "../entities/session-log-entry.entity.js";
import { SessionLoggerService } from "./session-logger.service.js";

/** How the session log words a recorded event. */
interface SessionLogStep {
    stage: string;
    success: string;
    failure?: string;
    /**
     * Level of a failure, `error` by default; `warn` for one the issuance can
     * go on after.
     */
    failureLevel?: SessionLogLevel;
    /** The failure is a refusal, not a failure of the server or a service. */
    refusal?: boolean;
    /** Events the session log has from elsewhere. */
    skip?: (event: RecordEventInput) => boolean;
}

/**
 * Which events of the register belong in the session log. Complete, so that a
 * new event type is decided here: a step a person following the session needs,
 * or `null` for evidence and for steps the flow services log themselves.
 */
const SESSION_LOG_STEPS: Record<EventType, SessionLogStep | null> = {
    "offer.created": { stage: "offer", success: "Credential offer created" },
    "authorization.completed": {
        stage: "authorization",
        success: "Authorization completed",
    },
    "presentation.verified": {
        stage: "authorization",
        success: "Presentation for the authorization verified",
        failure: "Presentation for the authorization refused",
        refusal: true,
    },
    "wallet_attestation.checked": {
        stage: "wallet_attestation",
        success: "Wallet attestation accepted",
        failure: "Wallet attestation refused",
        refusal: true,
    },
    "token.issued": { stage: "token", success: "Access token issued" },
    "key_attestation.checked": {
        stage: "key_attestation",
        success: "Key attestation accepted",
        failure: "Key attestation refused",
        refusal: true,
    },
    "claim_source.called": {
        stage: "claims",
        success: "Claim source called",
        failure: "Claim source failed",
        failureLevel: "warn",
    },
    "authentic_source.authorized": {
        stage: "authorization",
        success: "Signed in at the authentic source",
        failure: "Sign-in at the authentic source failed",
    },
    "subject_binding.checked": {
        stage: "claims",
        success: "Claims belong to the presented person",
        failure: "Claims do not match the presented person",
        failureLevel: "warn",
    },
    "deferred.pending": { stage: "deferred", success: "Issuance deferred" },
    "deferred.completed": {
        stage: "deferred",
        success: "Deferred credential ready for the wallet",
    },
    "deferred.failed": {
        stage: "deferred",
        success: "Deferred issuance failed",
        failure: "Deferred issuance failed",
    },
    "deferred.approved": {
        stage: "deferred",
        success: "Deferred issuance approved",
    },
    "deferred.rejected": {
        stage: "deferred",
        success: "Deferred issuance rejected",
        failure: "Deferred issuance rejected",
        refusal: true,
    },
    "deferred.delivered": {
        stage: "deferred",
        success: "Deferred credential delivered",
    },
    "notification.received": {
        stage: "notification",
        success: "Wallet notification received",
    },
    "issuance.rejected": {
        stage: "token",
        success: "Token request refused",
        failure: "Token request refused",
        refusal: true,
        // The credential endpoint logs its refusals with the internal reason.
        skip: (event) => event.details?.endpoint !== "token",
    },
    "credential.status_changed": {
        stage: "status",
        success: "Credential status changed",
    },
    // The verifier logs its requests, their results and failed webhooks.
    "presentation.requested": null,
    "presentation.accepted": null,
    "presentation.rejected": null,
    "presentation.result_delivered": null,
    // The credential endpoint logs the start and end of each request, and
    // each credential it issues.
    "credential.requested": null,
    "credential.delivered": null,
    // Digests, keys and algorithms: evidence for an audit.
    "credential.prepared": null,
    "credential.signed": null,
    // About a status list, not a session.
    "status_list.published": null,
    "status_list.pushed": null,
    "status_list.reconciled": null,
};

/**
 * Writes the steps recorded in the event register to the log of their
 * session, so that a step is recorded in one place and shows in both. The
 * details of an event hold no secrets and no claim values, as the register
 * requires.
 */
@Injectable()
export class RegisterEventSessionLog {
    constructor(private readonly sessionLog: SessionLoggerService) {}

    @OnEvent(EVENT_RECORDED)
    onRecorded(event: RecordEventInput): void {
        const step = SESSION_LOG_STEPS[event.type];
        if (!event.sessionId || !step || step.skip?.(event)) return;

        const failed = event.outcome === "failure";
        const text = failed ? (step.failure ?? step.success) : step.success;
        const reason = event.diagnosis ?? event.reason;
        this.sessionLog.logStep(
            { sessionId: event.sessionId, tenantId: event.tenantId },
            failed ? (step.failureLevel ?? "error") : "info",
            step.stage,
            reason ? `${text}: ${reason}` : text,
            { ...event.details },
            {
                refused:
                    failed &&
                    step.refusal === true &&
                    event.details?.error !== "server_error",
            },
        );
    }
}
