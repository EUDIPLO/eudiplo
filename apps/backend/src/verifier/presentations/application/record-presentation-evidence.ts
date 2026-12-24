import { EVENT_REASONS } from "../../../event-register/domain/event-reasons.js";
import {
    type EventRecorder,
    NO_EVENTS,
} from "../../../event-register/ports/event-recorder.js";
import {
    configurationContent,
    describeRequestedClaims,
    type EvidenceConfig,
    type EvidenceCredentialQuery,
    presentationChecks,
    rejectionCode,
    requesterOf,
} from "../domain/presentation-evidence.js";

export type PresentationProtocol = "openid4vp" | "iso-18013-7";

interface PresentationEvidence {
    tenantId: string;
    sessionId: string;
    /** `createdBy` of the session; without it nothing is recorded. */
    createdBy: string | null | undefined;
}

export interface RequestEvidence extends PresentationEvidence {
    protocol: PresentationProtocol;
    /** The configuration as stored, without resolved placeholders. */
    config: EvidenceConfig;
    /** The queries of the request, when it does not send all of them. */
    queries?: readonly EvidenceCredentialQuery[];
}

export interface RejectionEvidence extends PresentationEvidence {
    presentationConfigId: string | null | undefined;
    /** Who decided the failure. */
    source: "wallet" | "verifier";
    code?: string;
}

/** A browser without an account can start these, as often as it likes. */
const ANONYMOUS_REQUESTER = "oidc_client";

/**
 * Records in the event register which data a presentation asked for, on
 * whose behalf, and how it ended. The session's `reference` stays out: the
 * events are found by `sessionId`.
 *
 * Presentations of an authorization of an issuance have no `createdBy` and
 * are left out here: the authorization records them. Of an OpenID Connect
 * sign-in only the accepted presentation is recorded, so that nobody can
 * grow the register, which is never pruned, by starting sign-ins.
 */
export class RecordPresentationEvidence {
    constructor(
        private readonly events: EventRecorder = NO_EVENTS,
        /** Logs why an event lacks its configuration digest. */
        private readonly warn: (message: string) => void = () => undefined,
    ) {}

    /** Before the request is handed out. @throws when it cannot be recorded */
    async requested(input: RequestEvidence): Promise<void> {
        const requestedBy = requesterOf(input.createdBy);
        if (!requestedBy || requestedBy.type === ANONYMOUS_REQUESTER) return;
        await this.events.record({
            tenantId: input.tenantId,
            type: "presentation.requested",
            sessionId: input.sessionId,
            details: {
                presentationConfigId: input.config.id,
                configurationDigest: await this.digest(input),
                protocol: input.protocol,
                requestedBy,
                ...describeRequestedClaims(queriesOf(input)),
            },
        });
    }

    /** Once the session is completed, before its result is sent. Never throws. */
    async accepted(input: RequestEvidence): Promise<void> {
        const requestedBy = requesterOf(input.createdBy);
        if (!requestedBy) return;
        const queries = queriesOf(input);
        await this.events.recordQuietly({
            tenantId: input.tenantId,
            type: "presentation.accepted",
            sessionId: input.sessionId,
            details: {
                presentationConfigId: input.config.id,
                // The session is completed: without the digest, the event is
                // still the evidence that the data was received.
                configurationDigest: await this.digest(input).catch(
                    (error: unknown) => {
                        this.warn(
                            `[${input.tenantId}] Recording the presentation of session ${input.sessionId} without its configuration digest: ${error instanceof Error ? error.message : String(error)}`,
                        );
                        return null;
                    },
                ),
                protocol: input.protocol,
                requestedBy,
                ...describeRequestedClaims(queries),
                checks: presentationChecks(input.config, queries),
            },
        });
    }

    /** Once the session has failed; at most once per session. Never throws. */
    async rejected(input: RejectionEvidence): Promise<void> {
        const requestedBy = requesterOf(input.createdBy);
        if (!requestedBy || requestedBy.type === ANONYMOUS_REQUESTER) return;
        await this.events.recordQuietly({
            tenantId: input.tenantId,
            type: "presentation.rejected",
            outcome: "failure",
            sessionId: input.sessionId,
            reason:
                input.source === "wallet"
                    ? EVENT_REASONS.walletError
                    : EVENT_REASONS.presentationNotVerified,
            details: {
                presentationConfigId: input.presentationConfigId ?? null,
                source: input.source,
                error: rejectionCode(input.source, input.code),
            },
        });
    }

    /**
     * Keyed: the configuration can hold values a claim must have and
     * transaction data, which could be guessed.
     */
    private digest({ tenantId, config }: RequestEvidence): Promise<string> {
        return this.events.keyedDigest(tenantId, configurationContent(config));
    }
}

const queriesOf = ({ config, queries }: RequestEvidence) =>
    queries ?? config.dcql_query.credentials;
