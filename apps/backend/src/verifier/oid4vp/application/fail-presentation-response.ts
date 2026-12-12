import type { ChangeSessionState } from "../../../session/application/change-session-state.js";
import type { SessionStore } from "../../../session/application/session-store.js";
import type { SessionData } from "../../../session/domain/session-data.js";
import type {
    SessionOutcome,
    SessionOutcomeCredential,
    SessionOutcomeSource,
} from "../../../session/domain/session-outcome.js";
import { SessionStatus } from "../../../session/domain/session-state.js";
import type { WebhookConfiguration } from "../../../webhook/domain/webhook-configuration.js";
import type { PresentationResultPublisher } from "../../../webhook/ports/presentation-result-publisher.js";

export interface FailPresentationResponseInput {
    tenantId: string;
    sessionId: string;
    /** Classifies the session for metrics (verification sessions carry one). */
    requestId?: string | null;
    /** When the session was created, for the phase duration metric. */
    createdAt?: Date;
    message: string;
    code?: string;
    /** Who decided the failure. */
    source: SessionOutcomeSource;
    /** The wallet's own text, for wallet errors. */
    description?: string;
    /** Per-credential failure details for the outcome. */
    credentials?: SessionOutcomeCredential[];
    /** Reports the failure to this webhook (best effort, never with credentials). */
    publish?: { webhook: WebhookConfiguration; session: SessionData };
}

export interface FailPresentationResult {
    /** False when no session was updated (missing, finished or expired). */
    failed: boolean;
    /** Redirect override returned by the webhook, if any. */
    redirectUri?: string;
    publicationFailed: boolean;
    publicationError?: unknown;
}

/**
 * Error codes a wallet may send in an authorization error response: OAuth 2.0
 * (RFC 6749, section 4.1.2.1) and OpenID4VP 1.0 (section 8.5).
 */
const REGISTERED_WALLET_ERRORS: ReadonlySet<string> = new Set([
    "invalid_request",
    "unauthorized_client",
    "access_denied",
    "unsupported_response_type",
    "invalid_scope",
    "server_error",
    "temporarily_unavailable",
    "invalid_client",
    "vp_formats_not_supported",
    "invalid_request_uri_method",
    "invalid_transaction_data",
    "wallet_unavailable",
]);

/** Telemetry code of a wallet error the specifications do not define. */
const UNREGISTERED_WALLET_ERROR = "wallet_other";

/**
 * The failure code for telemetry. A wallet chooses its error code, so only
 * registered codes pass; others would let a wallet create metric series at
 * will. The session keeps the wallet's own code.
 */
function telemetryFailureCode(
    source: SessionOutcomeSource,
    code: string | undefined,
): string | undefined {
    if (!code || source !== "wallet") return code;
    return REGISTERED_WALLET_ERRORS.has(code)
        ? code
        : UNREGISTERED_WALLET_ERROR;
}

/** Records a failed presentation, then reports it, preserving best-effort delivery. */
export class FailPresentationResponse {
    constructor(
        private readonly sessions: Pick<SessionStore, "updateIfUnconsumed">,
        private readonly state: Pick<ChangeSessionState, "announce">,
        private readonly publisher: PresentationResultPublisher,
    ) {}

    async execute(
        input: FailPresentationResponseInput,
    ): Promise<FailPresentationResult> {
        const outcome: SessionOutcome = {
            result: "failed",
            source: input.source,
            ...(input.code ? { error: input.code } : {}),
            message: input.message,
            ...(input.description ? { description: input.description } : {}),
            ...(input.credentials?.length
                ? { credentials: input.credentials }
                : {}),
        };
        const update = {
            status: SessionStatus.Failed,
            errorReason: input.message,
            responseEncryptionPrivateJwk: null,
            ...(input.code ? { failureCode: input.code } : {}),
            outcome,
        };
        // Conditional like the completion: a session another response
        // completed, or one that expired meanwhile, keeps its final state.
        const failed = await this.sessions.updateIfUnconsumed(
            input.tenantId,
            input.sessionId,
            update,
        );
        if (!failed) {
            return { failed: false, publicationFailed: false };
        }
        this.state.announce(
            {
                id: input.sessionId,
                tenantId: input.tenantId,
                requestId: input.requestId,
                createdAt: input.createdAt,
            },
            SessionStatus.Failed,
            telemetryFailureCode(input.source, input.code),
        );

        if (!input.publish) {
            return { failed: true, publicationFailed: false };
        }
        try {
            const response = await this.publisher.publish({
                webhook: input.publish.webhook,
                session: input.publish.session,
                status: SessionStatus.Failed,
                outcome,
            });
            return {
                failed: true,
                redirectUri: response?.redirectUri || undefined,
                publicationFailed: false,
            };
        } catch (publicationError) {
            return { failed: true, publicationFailed: true, publicationError };
        }
    }
}
