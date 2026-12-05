import { z } from "zod";
import { SecretRefSchema } from "../platform/secrets/tenant-secrets/schemas/secret-ref.schema.js";
import { WebhookAuthType } from "./domain/webhook-configuration.js";
import { WEBHOOK_EVENTS } from "./domain/webhook-events.js";

export const ApiKeyConfigSchema = z
    .object({
        headerName: z
            .string()
            .min(1)
            .describe("The header name used to send the API key."),
        value: z.string().min(1).describe("The API key value."),
    })
    .describe("Configuration for API key authentication.")
    .strict();

export const WebHookAuthConfigHeaderSchema = z
    .object({
        type: z
            .literal(WebhookAuthType.API_KEY)
            .describe("Use API key authentication."),
        config: ApiKeyConfigSchema.describe("API key authentication settings."),
    })
    .describe("Webhook API key authentication variant.")
    .strict();

/** The API key authentication of a stored endpoint, which may name a secret. */
export const StoredWebHookAuthConfigHeaderSchema = z
    .object({
        type: z
            .literal(WebhookAuthType.API_KEY)
            .describe("Use API key authentication."),
        config: z
            .object({
                headerName: z
                    .string()
                    .min(1)
                    .describe("The header name used to send the API key."),
                value: z
                    .union([z.string().min(1), SecretRefSchema])
                    .describe(
                        'The API key: `<redacted>` for a stored value, or `{ "secretRef": "<id>" }` for a secret of the tenant.',
                    ),
            })
            .strict()
            .describe("API key authentication settings."),
    })
    .describe("API key authentication of a stored endpoint.")
    .strict();

export const WebHookAuthConfigNoneSchema = z
    .object({
        type: z
            .literal(WebhookAuthType.NONE)
            .describe("Disable authentication."),
    })
    .describe("Webhook no-authentication variant.")
    .strict();

export const WebHookAuthConfigSchema = z
    .discriminatedUnion("type", [
        WebHookAuthConfigNoneSchema,
        WebHookAuthConfigHeaderSchema,
    ])
    .describe("Webhook authentication configuration.");

export const WebhookConfigSchema = z
    .object({
        url: z
            .string()
            .min(1)
            .describe("The URL to which the webhook will send notifications."),
        auth: WebHookAuthConfigSchema.describe(
            "Webhook authentication strategy.",
        ),
        includeRawTokensFor: z
            .array(z.string())
            .optional()
            .describe(
                "List of credential IDs to include raw tokens for (for example ['sca_credential']).",
            ),
    })
    .describe("Webhook configuration used in issuance and presentation flows.")
    .strict();

/**
 * The events a session webhook receives. Each delivery names its event in
 * `type`.
 */
export const WebhookEventsSchema = z
    .array(z.enum(WEBHOOK_EVENTS))
    .min(1)
    .max(WEBHOOK_EVENTS.length)
    .refine((events) => new Set(events).size === events.length, {
        message: "Each event may be listed only once.",
    })
    .describe(
        "Events sent to this webhook: presentation.result, credential.notification, session.cancelled, credentials.revoked, session.fetched, session.expired, credentials.status_changed. When omitted, all except session.fetched, session.expired and credentials.status_changed. Without presentation.result, the result of a presentation is not sent and the wallet gets no redirect URI from it.",
    );

/**
 * A webhook passed with a presentation request: it receives the events of
 * its session, and may choose them.
 */
export const SessionWebhookConfigSchema = WebhookConfigSchema.extend({
    events: WebhookEventsSchema.optional(),
})
    .describe(
        "Webhook of a presentation request: receives the result and the other events of its session.",
    )
    .strict();
