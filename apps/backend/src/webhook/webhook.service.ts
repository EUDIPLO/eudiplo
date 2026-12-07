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
    SECRET_FIELD_VALUES,
    type SecretFieldValues,
} from "../platform/secrets/tenant-secrets/application/secret-field-values.js";
import {
    storedWebhookSecretUse,
    type WebhookConfiguration,
} from "./domain/webhook-configuration.js";
import { OutboundUrlPolicyService } from "./outbound-url-policy.service.js";
import type { WebhookTransport } from "./ports/webhook-transport.js";

export type { WebhookResponse } from "./domain/webhook-response.js";

import type { WebhookResponse } from "./domain/webhook-response.js";

/**
 * Limits for every webhook delivery, redirects included. Webhooks often
 * answer within a wallet's request, so a receiver that never finishes must
 * not hold it open, and the response is buffered in memory.
 */
export const WEBHOOK_TIMEOUT_MS = 60_000;
const WEBHOOK_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const WEBHOOK_MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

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
export class WebhookService implements WebhookTransport {
    constructor(
        private readonly httpService: HttpService,
        private readonly outboundUrlPolicyService: OutboundUrlPolicyService,
        private readonly logger: PinoLogger,
        @Inject(SECRET_FIELD_VALUES)
        private readonly secrets: SecretFieldValues,
    ) {
        this.logger.setContext("WebhookService");
    }

    /**
     * The API key header of the webhook, when it uses one. A stored webhook
     * endpoint or attribute provider may name a secret of its tenant
     * (`storedAs.secretRef`) or hold a secret reference; both are resolved
     * for the webhook's URL when it is sent. The key of a webhook from a
     * request is always sent as written.
     */
    private async authHeaders(
        webhook: WebhookConfiguration,
    ): Promise<Record<string, string>> {
        if (webhook.auth?.type !== "apiKey") return {};
        const { headerName, value } = webhook.auth.config;
        if (!webhook.storedAs) return { [headerName]: value };
        const { secretRef } = webhook.storedAs;
        const secret = await this.secrets
            .valueOf(
                secretRef === undefined ? value : { secretRef },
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
        headers: Record<string, string> = {},
    ): Promise<AxiosResponse> {
        const origin = new URL(webhook.url).origin;
        const auth = { ...headers, ...(await this.authHeaders(webhook)) };
        // One deadline for all hops, body included; axios' `timeout` would
        // end when the response headers arrive.
        const signal = AbortSignal.timeout(WEBHOOK_TIMEOUT_MS);
        let url = webhook.url;
        let post = true;
        for (let redirects = 0; ; redirects++) {
            const options: AxiosRequestConfig = {
                headers: {
                    // A string body is JSON the outbox serialized and signed.
                    ...(typeof payload === "string"
                        ? { "content-type": "application/json" }
                        : {}),
                    ...(new URL(url).origin === origin ? auth : {}),
                },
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
     * Posts an event body of the outbox, exactly as given, with the
     * `webhook-*` headers. The headers and the API key only go to the
     * webhook's own origin.
     * @returns the data of the receiver's answer
     * @throws Error when the URL is blocked or the delivery failed; the
     * message names no host or address
     */
    async post(
        webhook: WebhookConfiguration,
        body: string,
        headers: Record<string, string>,
    ): Promise<unknown> {
        await this.outboundUrlPolicyService.assertSafeUrl(webhook.url);
        this.logger.debug({ webhookUrl: webhook.url }, "Sending webhook event");
        return this.deliver(webhook, body, headers).then(
            (response) => response.data,
            (err) => {
                const failure = this.deliveryFailure(
                    err,
                    webhook.url,
                    "webhook event",
                    "Error sending webhook",
                );
                throw new Error(deliveryError(err), { cause: failure });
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
