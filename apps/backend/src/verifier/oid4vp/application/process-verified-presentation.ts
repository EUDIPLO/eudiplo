import type { SessionData } from "../../../session/domain/session-data.js";
import type { VerificationProvenance } from "../../../session/domain/session-outcome.js";
import { SessionStatus } from "../../../session/domain/session-state.js";
import type { WebhookConfiguration } from "../../../webhook/domain/webhook-configuration.js";
import type { PresentationResultPublisher } from "../../../webhook/ports/presentation-result-publisher.js";
import type { AuthResponseData } from "../../presentations/domain/auth-response.js";
import { presentationRequestState } from "../domain/presentation-request-state.js";
import type { CompletePresentationResponse } from "./complete-presentation-response.js";
import type { ParseAuthorizationResponse } from "./parse-authorization-response.js";

/** Completes verified responses before publishing, preserving best-effort delivery. */
export class ProcessVerifiedPresentation {
    constructor(
        private readonly state: Pick<
            ParseAuthorizationResponse,
            "validateState"
        >,
        private readonly complete: Pick<
            CompletePresentationResponse,
            "execute"
        >,
        private readonly publisher: PresentationResultPublisher,
    ) {}
    async execute(input: {
        response: AuthResponseData;
        session: SessionData;
        credentials?: unknown[];
        /** Trusted issuer per credential query, for the session outcome. */
        trust?: Record<string, VerificationProvenance>;
        responseCode: string;
        webhook?: WebhookConfiguration;
        rawPresentationPayload?: unknown;
    }): Promise<{
        redirectUri?: string | null;
        publicationFailed: boolean;
        publicationError?: unknown;
    }> {
        const { session } = input;
        this.state.validateState(
            input.response,
            presentationRequestState(session),
        );
        const outcome = await this.complete.execute({
            tenantId: session.tenantId,
            sessionId: session.id,
            requestId: session.requestId,
            createdAt: session.createdAt,
            credentials: input.credentials ?? [],
            trust: input.trust,
            responseCode: input.responseCode,
        });
        if (input.webhook) {
            try {
                const response = await this.publisher.publish({
                    webhook: input.webhook,
                    session,
                    status: SessionStatus.Completed,
                    outcome,
                    credentials: input.credentials,
                    rawPresentationPayload: input.rawPresentationPayload,
                });
                return {
                    redirectUri: response?.redirectUri || session.redirectUri,
                    publicationFailed: false,
                };
            } catch (publicationError) {
                return {
                    redirectUri: session.redirectUri,
                    publicationFailed: true,
                    publicationError,
                };
            }
        }
        return { redirectUri: session.redirectUri, publicationFailed: false };
    }
}
