import { ApiExtraModels, ApiProperty, getSchemaPath } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import type { WebhookConfiguration } from "./domain/webhook-configuration.js";
import { WebhookAuthType as AuthConfig } from "./domain/webhook-configuration.js";
import { WEBHOOK_EVENTS, type WebhookEvent } from "./domain/webhook-events.js";
import {
    ApiKeyConfigSchema,
    SessionWebhookConfigSchema,
    StoredWebHookAuthConfigHeaderSchema,
    WebHookAuthConfigHeaderSchema,
    WebHookAuthConfigNoneSchema,
    WebHookAuthConfigSchema,
    WebhookConfigSchema,
} from "./webhook.schema.js";

export {
    WebHookAuthConfigSchema,
    WebhookConfigSchema,
} from "./webhook.schema.js";

/**
 * Configuration for API key authentication in webhooks.
 */
// Field descriptions come from webhook.schema.ts. Field comments here would
// replace them in OpenAPI (the Swagger plugin reads comments), so the classes
// only declare the types.

export class ApiKeyConfig extends createZodDto(ApiKeyConfigSchema) {
    headerName!: string;
    value!: string;
}

/**
 * Enum for the type of authentication used in webhooks.
 */
export { WebhookAuthType as AuthConfig } from "./domain/webhook-configuration.js";

/**
 * Configuration for webhook authentication.
 */
class WebHookAuthConfigHeader extends createZodDto(
    WebHookAuthConfigHeaderSchema,
) {
    type!: typeof AuthConfig.API_KEY;
    config!: ApiKeyConfig;
}

/** API key authentication of a stored endpoint, which may name a secret. */
export class StoredWebHookAuthConfigHeader extends createZodDto(
    StoredWebHookAuthConfigHeaderSchema,
) {}

export class WebHookAuthConfigNone extends createZodDto(
    WebHookAuthConfigNoneSchema,
) {
    type!: typeof AuthConfig.NONE;
}

/**
 * Configuration for webhooks used in various services.
 */
@ApiExtraModels(
    WebHookAuthConfigNone,
    WebHookAuthConfigHeader,
    StoredWebHookAuthConfigHeader,
)
export class WebhookConfig
    extends createZodDto(WebhookConfigSchema)
    implements WebhookConfiguration
{
    url!: string;

    @ApiProperty({
        oneOf: [
            { $ref: getSchemaPath(WebHookAuthConfigNone) },
            { $ref: getSchemaPath(WebHookAuthConfigHeader) },
        ],
    })
    auth!: z.infer<typeof WebHookAuthConfigSchema>;

    @ApiProperty({ required: false, type: [String] })
    includeRawTokensFor?: string[];
}

/**
 * Webhook of a presentation request, which may choose the events of its
 * session it receives.
 */
@ApiExtraModels(WebHookAuthConfigNone, WebHookAuthConfigHeader)
export class SessionWebhookConfig
    extends createZodDto(SessionWebhookConfigSchema)
    implements WebhookConfiguration
{
    url!: string;

    @ApiProperty({
        oneOf: [
            { $ref: getSchemaPath(WebHookAuthConfigNone) },
            { $ref: getSchemaPath(WebHookAuthConfigHeader) },
        ],
    })
    auth!: z.infer<typeof WebHookAuthConfigSchema>;

    @ApiProperty({ required: false, type: [String] })
    includeRawTokensFor?: string[];

    @ApiProperty({ required: false, enum: WEBHOOK_EVENTS, isArray: true })
    events?: WebhookEvent[];
}
