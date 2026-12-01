import { HttpService } from "@nestjs/axios";
import { Inject, Injectable } from "@nestjs/common";
import {
    AxiosError,
    type AxiosRequestConfig,
    type AxiosResponse,
    isAxiosError,
} from "axios";
import { PinoLogger } from "nestjs-pino";
import { firstValueFrom } from "rxjs";
import {
    SECRET_REFERENCES,
    type SecretReferences,
} from "../platform/secrets/application/secret-references.js";
import type {
    Notification,
    SessionData as Session,
} from "../session/domain/session-data.js";
import type { SessionOutcome } from "../session/domain/session-outcome.js";
import { SessionStatus } from "../session/domain/session-state.js";
import {
    storedWebhookSecretUse,
    type WebhookConfiguration,
} from "./domain/webhook-configuration.js";
import { WebhookEvent, wantsWebhookEvent } from "./domain/webhook-events.js";
import { OutboundUrlPolicyService } from "./outbound-url-policy.service.js";
import { extractRawTokenFromSubmission } from "./webhook.utils.js";

/**
 * Response from a webhook to receive credentials.
 * Can include claims data for immediate issuance or a deferred flag for deferred issuance.
 */
export interface WebhookResponse {
    /**
     * Redirect URI for OAuth-style redirects.
     */
    redirectUri?: string;
    /**
     * When true, indicates that the credential issuance should be deferred.
     * The wallet will receive a transaction_id to poll later.
     */
    deferred?: boolean;
    /**
     * Recommended polling interval in seconds for deferred issuance.
     * Defaults to 5 seconds if not specified.
     */
    interval?: number;
    /**
     * Claims data keyed by credential configuration ID.
     * Allows dynamic keys for credential configuration IDs.
     */
    [credentialConfigurationId: string]:
        | Record<string, any>
        | string
        | boolean
        | number
        | undefined;
}

/**
 * Terminal status and structured outcome of a presentation, sent with every
 * presentation webhook (`completed` with credentials, `failed` without).
 */
interface PresentationWebhookResult {
    status: string;
    outcome: SessionOutcome;
}

/**
 * Limits for every webhook delivery, redirects included. Webhooks often
 * answer within a wallet's request, so a receiver that never finishes must
 * not hold it open, and the response is buffered in memory.
 */
const WEBHOOK_TIMEOUT_MS = 60_000;
const WEBHOOK_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const WEBHOOK_MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** The caller reference of the session, only when one was set. */
function referenceOf(session: { reference?: string | null }) {
    return session.reference ? { reference: session.reference } : {};
}

/**
 * The API key of a webhook could not be read from its secret source. The
 * message may reach a wallet and names no reference; the log has the cause.
 */
class WebhookSecretError extends Error {
    constructor(cause: unknown) {
        super("the API key of the webhook could not be read", { cause });
    }
}

/**
 * A redirect that is not followed. The message never contains the target,
 * which only the log shows.
 */
class WebhookRedirectError extends Error {
    constructor(
        message: string,
        readonly redirectTarget?: string,
    ) {
        super(message);
    }
}

/**
 * Why a delivery failed, in words that may reach a wallet: the message of a
 * claims webhook error ends up in its error response. Network errors name
 * hosts and addresses, so they are only described here; the log keeps them.
 */
function deliveryError(err: unknown): string {
    if (err instanceof WebhookRedirectError) return err.message;
    if (err instanceof WebhookSecretError) return err.message;
    if (isAxiosError(err)) {
        // Only the deadline signal of deliver() cancels a delivery.
        if (err.code === AxiosError.ERR_CANCELED) {
            return `the webhook did not answer within ${WEBHOOK_TIMEOUT_MS / 1000} seconds`;
        }
        if (err.message.startsWith("maxContentLength")) {
            return `the webhook answer exceeds ${WEBHOOK_MAX_RESPONSE_BYTES / 1024 / 1024} MiB`;
        }
        if (err.response) {
            return `the webhook answered with HTTP ${err.response.status}`;
        }
    }
    return "the webhook could not be reached";
}

/**
 * Service for handling webhooks in the application.
 * HTTP calls are auto-instrumented by OpenTelemetry for distributed tracing.
 */
@Injectable()
export class WebhookService {
    constructor(
        private readonly httpService: HttpService,
        private readonly outboundUrlPolicyService: OutboundUrlPolicyService,
        private readonly logger: PinoLogger,
        @Inject(SECRET_REFERENCES)
        private readonly secrets: SecretReferences,
    ) {
        this.logger.setContext("WebhookService");
    }

    /**
     * The API key header of the webhook, when it uses one. The key of a
     * stored webhook endpoint or attribute provider may be a secret
     * reference, resolved for the webhook's URL under the tenant's policy;
     * the key of a webhook from a request is always sent as written.
     */
    private async authHeaders(
        webhook: WebhookConfiguration,
    ): Promise<Record<string, string>> {
        if (webhook.auth?.type !== "apiKey") return {};
        const { headerName, value } = webhook.auth.config;
        if (!webhook.storedAs) return { [headerName]: value };
        const secret = await this.secrets
            .valueOf(
                value,
                storedWebhookSecretUse(webhook.storedAs, webhook.url),
            )
            .catch((error: unknown) => {
                throw new WebhookSecretError(error);
            });
        return { [headerName]: secret.reveal() };
    }

    /**
     * POSTs to a webhook whose URL passed the outbound URL policy. Redirects
     * are followed here instead of by axios, so that every target passes the
     * policy as well: 307 and 308 repeat the POST, the others continue with a
     * GET without body. The API key header only goes to the webhook's own
     * origin.
     */
    private async deliver(
        webhook: WebhookConfiguration,
        payload: unknown,
    ): Promise<AxiosResponse> {
        const origin = new URL(webhook.url).origin;
        const auth = await this.authHeaders(webhook);
        // One deadline for all hops, body included; axios' `timeout` would
        // end when the response headers arrive.
        const signal = AbortSignal.timeout(WEBHOOK_TIMEOUT_MS);
        let url = webhook.url;
        let post = true;
        for (let redirects = 0; ; redirects++) {
            const options: AxiosRequestConfig = {
                headers: new URL(url).origin === origin ? auth : {},
                lookup: this.outboundUrlPolicyService.safeLookup as never,
                // No connection pooling, so safeLookup checks every connection
                // instead of a socket opened by an earlier request being reused.
                httpAgent: false,
                httpsAgent: false,
                maxRedirects: 0,
                signal,
                maxContentLength: WEBHOOK_MAX_RESPONSE_BYTES,
                validateStatus: (status) =>
                    (status >= 200 && status < 300) ||
                    REDIRECT_STATUSES.has(status),
            };
            const response: AxiosResponse = await firstValueFrom(
                post
                    ? this.httpService.post(url, payload, options)
                    : this.httpService.get(url, options),
            );
            if (!REDIRECT_STATUSES.has(response.status)) return response;

            const location = response.headers?.location;
            if (typeof location !== "string") {
                throw new WebhookRedirectError(
                    `the webhook answered with a redirect (HTTP ${response.status}) without a location`,
                );
            }
            const target = URL.parse(location, url)?.toString();
            if (target === undefined) {
                throw new WebhookRedirectError(
                    "the webhook redirected to an invalid location",
                    location,
                );
            }
            if (redirects === WEBHOOK_MAX_REDIRECTS) {
                throw new WebhookRedirectError(
                    `the webhook redirected more than ${WEBHOOK_MAX_REDIRECTS} times`,
                    target,
                );
            }
            await this.outboundUrlPolicyService
                .assertSafeUrl(target)
                .catch((error: Error) => {
                    throw new WebhookRedirectError(
                        `the webhook redirected to a URL that the outbound URL policy blocks: ${error.message}`,
                        target,
                    );
                });
            url = target;
            post &&= response.status === 307 || response.status === 308;
        }
    }

    /** Logs a failed delivery and returns the error to throw. */
    private deliveryFailure(
        err: unknown,
        webhookUrl: string,
        description: string,
        errorPrefix: string,
    ): Error {
        this.logger.error(
            {
                webhookUrl,
                error: err instanceof Error ? err.message : String(err),
                ...(err instanceof WebhookRedirectError && err.redirectTarget
                    ? { redirectTarget: err.redirectTarget }
                    : {}),
                ...(err instanceof WebhookSecretError
                    ? {
                          secretError:
                              err.cause instanceof Error
                                  ? err.cause.message
                                  : String(err.cause),
                      }
                    : {}),
            },
            `Error sending ${description}`,
        );
        return new Error(`${errorPrefix}: ${deliveryError(err)}`);
    }

    /**
     * Sends a presentation result (`type: "presentation.result"`) with the
     * optional credentials and returns the response data. `result` adds
     * `status` and `outcome`. A webhook whose `events` leave out
     * `presentation.result` gets nothing, and the answer is empty.
     * @returns WebhookResponse containing claims data or deferred issuance indicator
     */
    sendWebhook(values: {
        webhook: WebhookConfiguration;
        session: Session;
        credentials?: any[];
        rawPresentationPayload?: any;
        result?: PresentationWebhookResult;
    }): Promise<WebhookResponse> {
        if (
            !wantsWebhookEvent(values.webhook, WebhookEvent.PresentationResult)
        ) {
            return Promise.resolve({});
        }
        return this.outboundUrlPolicyService
            .assertSafeUrl(values.webhook.url)
            .then(() => this.sendWebhookInternal(values));
    }

    private sendWebhookInternal(values: {
        webhook: WebhookConfiguration;
        session: Session;
        credentials?: any[];
        rawPresentationPayload?: any;
        result?: PresentationWebhookResult;
    }): Promise<WebhookResponse> {
        let payloadCredentials = values.credentials;

        if (
            payloadCredentials &&
            values.webhook.includeRawTokensFor?.length &&
            values.rawPresentationPayload
        ) {
            const requestedIds = values.webhook.includeRawTokensFor;
            const rawPayload = values.rawPresentationPayload;

            payloadCredentials = payloadCredentials.map((cred) => {
                if (requestedIds.includes(cred.id)) {
                    const rawToken = extractRawTokenFromSubmission(
                        cred.id,
                        rawPayload,
                    );
                    return {
                        ...cred,
                        rawToken,
                    };
                }
                return cred;
            });
        }

        this.logger.debug(
            { webhookUrl: values.webhook.url, sessionId: values.session.id },
            "Sending webhook",
        );

        return this.deliver(values.webhook, {
            type: WebhookEvent.PresentationResult,
            ...(values.result
                ? {
                      status: values.result.status,
                      outcome: values.result.outcome,
                  }
                : {}),
            credentials: payloadCredentials,
            session: values.session.id,
            ...referenceOf(values.session),
            transaction_data: values.session.transaction_data,
        }).then(
            (webhookResponse) => webhookResponse.data,
            (err) => {
                throw this.deliveryFailure(
                    err,
                    values.webhook.url,
                    "webhook",
                    "Error sending webhook",
                );
            },
        );
    }

    /**
     * Sends a wallet's OID4VCI notification for a session
     * (`type: "credential.notification"`).
     * @param webhook The webhook configuration
     * @param session The session
     * @param notification The notification payload
     */
    sendWebhookNotification(
        webhook: WebhookConfiguration,
        session: Session,
        notification: Notification,
    ) {
        return this.postSessionEvent(
            webhook,
            session.id,
            WebhookEvent.CredentialNotification,
            { notification, session: session.id, ...referenceOf(session) },
            "webhook notification",
        );
    }

    /**
     * Tells the session webhook that an operator cancelled the offer, with
     * `status: "cancelled"` like the status of a presentation result.
     * @param webhook The webhook configuration
     * @param session The cancelled session
     * @param reason Why the offer was cancelled, when given
     */
    sendSessionCancelledWebhook(
        webhook: WebhookConfiguration,
        session: Session,
        reason?: string,
    ) {
        return this.postSessionEvent(
            webhook,
            session.id,
            WebhookEvent.SessionCancelled,
            {
                status: SessionStatus.Cancelled,
                session: session.id,
                ...referenceOf(session),
                ...(reason ? { reason } : {}),
            },
            "session cancelled webhook",
        );
    }

    /**
     * Tells a webhook that credentials were revoked because the wallet unit
     * they were bound to was revoked, with `status: "revoked"`. The issuance
     * session may already be deleted, so the payload is built by the caller.
     * @param webhook The webhook configuration
     * @param payload The event: `session`, `credentialConfigurationId`,
     * `statusEntries` and, while the session exists, `reference`
     * @throws Error when the URL is blocked or the delivery failed
     */
    sendCredentialsRevokedWebhook(
        webhook: WebhookConfiguration,
        payload: {
            session: string;
            reference?: string;
            credentialConfigurationId: string;
            statusEntries: { uri: string; idx: number }[];
        },
    ): Promise<void> {
        return this.postSessionEvent(
            webhook,
            payload.session,
            WebhookEvent.CredentialsRevoked,
            { status: "revoked", reason: "wallet_unit_revoked", ...payload },
            "credentials revoked webhook",
        );
    }

    /**
     * Tells a webhook that the status of issued credentials changed
     * (`type: "credentials.status_changed"`). The issuance session may
     * already be deleted, so the payload is built by the caller. Only sent
     * when the webhook lists the event.
     * @param webhook The webhook configuration
     * @param payload The event, see the webhook events reference
     * @throws Error when the URL is blocked or the delivery failed
     */
    sendCredentialStatusChangedWebhook(
        webhook: WebhookConfiguration,
        payload: {
            session: string;
            reference?: string;
            credentialConfigurationId: string;
            status: number;
            previousStatus: number[];
            reason?: string;
            cause: string;
            statusEntries: { uri: string; idx: number }[];
            changedAt: string;
            publishedAt?: string;
            bulkRevocationId?: string;
        },
    ): Promise<void> {
        return this.postSessionEvent(
            webhook,
            payload.session,
            WebhookEvent.CredentialsStatusChanged,
            payload,
            "credential status changed webhook",
        );
    }

    /**
     * Tells the session webhook that a wallet fetched the offer or request
     * (`type: "session.fetched"`) or that the session expired
     * (`type: "session.expired"`), with the new `status`. Only sent when the
     * webhook lists the event.
     * @param webhook The webhook configuration
     * @param session The session
     * @param status The new status, `fetched` or `expired`
     * @param updatedAt When the status changed
     * @throws Error when the URL is blocked or the delivery failed
     */
    sendSessionStatusWebhook(
        webhook: WebhookConfiguration,
        session: Session,
        status: SessionStatus.Fetched | SessionStatus.Expired,
        updatedAt: Date,
    ): Promise<void> {
        return this.postSessionEvent(
            webhook,
            session.id,
            status === SessionStatus.Fetched
                ? WebhookEvent.SessionFetched
                : WebhookEvent.SessionExpired,
            {
                status,
                session: session.id,
                ...referenceOf(session),
                updatedAt: updatedAt.toISOString(),
            },
            `session ${status} webhook`,
        );
    }

    /**
     * Posts a session event, with its `type`, whose response body is
     * ignored. Nothing is sent when the webhook does not list the event.
     * @throws Error when the URL is blocked or the delivery failed
     */
    private async postSessionEvent(
        webhook: WebhookConfiguration,
        sessionId: string,
        event: WebhookEvent,
        payload: Record<string, unknown>,
        description: string,
    ): Promise<void> {
        if (!wantsWebhookEvent(webhook, event)) return;
        await this.outboundUrlPolicyService.assertSafeUrl(webhook.url);

        this.logger.debug(
            { webhookUrl: webhook.url, sessionId },
            `Sending ${description}`,
        );

        await this.deliver(webhook, { type: event, ...payload }).catch(
            (err) => {
                throw this.deliveryFailure(
                    err,
                    webhook.url,
                    description,
                    "Error sending webhook",
                );
            },
        );
    }

    /**
     * Unified webhook for fetching claims.
     * Sends a consistent payload regardless of AS type (internal or external).
     *
     * @param values.webhook The webhook configuration
     * @param values.session The session ID
     * @param values.credentialConfigurationId The credential configuration being requested
     * @param values.identity Optional identity context from authorization
     * @param values.credentials Optional presented credentials (for presentation flows)
     * @returns WebhookResponse containing claims data or deferred issuance indicator
     */
    async sendClaimsWebhook(values: {
        webhook: WebhookConfiguration;
        session: string;
        reference?: string;
        credentialConfigurationId: string;
        identity?: {
            iss: string;
            sub: string;
            token_claims: Record<string, unknown>;
        };
        credentials?: any[];
    }): Promise<WebhookResponse> {
        await this.outboundUrlPolicyService.assertSafeUrl(values.webhook.url);

        this.logger.debug(
            {
                webhookUrl: values.webhook.url,
                sessionId: values.session,
                credentialConfigurationId: values.credentialConfigurationId,
            },
            "Sending claims webhook",
        );

        const payload: Record<string, unknown> = {
            session: values.session,
            ...(values.reference ? { reference: values.reference } : {}),
            credential_configuration_id: values.credentialConfigurationId,
        };

        if (values.identity) {
            payload.identity = values.identity;
        }

        if (values.credentials?.length) {
            payload.credentials = values.credentials;
        }

        return this.deliver(values.webhook, payload).then(
            (webhookResponse) => {
                return webhookResponse.data;
            },
            (err) => {
                throw this.deliveryFailure(
                    err,
                    values.webhook.url,
                    "claims webhook",
                    "Error sending claims webhook",
                );
            },
        );
    }
}
