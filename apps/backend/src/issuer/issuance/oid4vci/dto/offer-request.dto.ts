import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { createZodDto } from "nestjs-zod";
import type { SessionOfferRequest } from "../../../../session/domain/session-data.js";
import type { ResponseTypeValue } from "../../../../verifier/oid4vp/dto/presentation-request.dto.js";
import type { WebhookConfig } from "../../../../webhook/webhook.dto.js";
import { type FlowType, OfferRequestSchema } from "./offer-request.schema.js";

export { FlowType } from "./offer-request.schema.js";

/**
 * Inline claims source - claims provided directly in the request.
 */
class InlineClaimsSource {
    type!: "inline";

    claims!: Record<string, any>;
}

interface OfferRequestData {
    response_type: ResponseTypeValue;
    flow: FlowType;
    tx_code?: string;
    tx_code_description?: string;
    credentialConfigurationIds: string[];
    authorization_server?: string;
    credentialClaims?: Record<string, ClaimsSource>;
    webhookEndpointId?: string;
    offerLifetimeSeconds?: number;
    credentialLifetimeSeconds?: Record<string, number>;
    reference?: string;
}

type OfferRequestConstructor = new () => OfferRequestData;

const OfferRequestBase: OfferRequestConstructor = createZodDto(
    OfferRequestSchema,
) as OfferRequestConstructor;

class AttributeProviderClaimsSource {
    type!: "attributeProvider";

    attributeProviderId!: string;
}

class WebhookClaimsSource {
    type!: "webhook";

    webhook!: WebhookConfig;
}

/**
 * Union type for all claims source types.
 */
export type ClaimsSource =
    InlineClaimsSource | AttributeProviderClaimsSource | WebhookClaimsSource;

export class OfferRequestDto
    extends OfferRequestBase
    implements SessionOfferRequest
{
    @ApiProperty({
        examples: [
            {
                value: "qrcode",
            },
        ],
        description: "The type of response expected for the offer request.",
    })
    response_type!: ResponseTypeValue;

    /**
     * The flow type for the offer request.
     */
    flow!: FlowType;

    /**
     * Transaction code the user must enter, for the pre-authorized code flow
     * only: refused with the authorization code flow, which asks for no
     * transaction code. Must not be empty.
     */
    tx_code?: string;

    /**
     * Description for the transaction code (e.g., "Please enter the PIN sent to your email").
     * Pre-authorized code flow only.
     */
    tx_code_description?: string;

    /**
     * List of credential configuration ids to be included in the offer.
     */
    credentialConfigurationIds!: string[];

    /**
     * Optional authorization server id to be used for this issuance flow.
     */
    @ApiPropertyOptional({
        description:
            "Authorization server id from issuer configuration. If omitted, the first enabled server that every offered credential configuration allows (authorizationServers) is used, or the built-in one with flow pre_authorized_code: only that server redeems pre-authorized codes. A server that an offered configuration does not allow is refused.",
        example: "issuer-built-in",
    })
    authorization_server?: string;

    /**
     * Credential claims configuration per credential.
     * Each credential can have claims provided inline or fetched via webhook.
     * Keys must be a subset of credentialConfigurationIds.
     */
    @ApiProperty({
        description:
            "Credential claims configuration per credential. Keys must match credentialConfigurationIds.",
        type: "object",
        additionalProperties: {
            oneOf: [
                {
                    type: "object",
                    properties: {
                        type: { type: "string", enum: ["inline"] },
                        claims: {
                            type: "object",
                            additionalProperties: true,
                        },
                    },
                    required: ["type", "claims"],
                },
                {
                    type: "object",
                    properties: {
                        type: {
                            type: "string",
                            enum: ["attributeProvider"],
                        },
                        attributeProviderId: { type: "string" },
                    },
                    required: ["type", "attributeProviderId"],
                },
                {
                    type: "object",
                    properties: {
                        type: {
                            type: "string",
                            enum: ["webhook"],
                        },
                        webhook: {
                            type: "object",
                            properties: {
                                url: { type: "string" },
                                auth: { type: "object" },
                            },
                            required: ["url"],
                        },
                    },
                    required: ["type", "webhook"],
                },
            ],
        },
        example: {
            citizen: {
                type: "inline",
                claims: { given_name: "John", family_name: "Doe" },
            },
        },
    })
    credentialClaims?: Record<string, ClaimsSource>;

    /**
     * ID of the webhook endpoint to notify about the status of the issuance process. The offer records the issuance side on the endpoint (`sides`); an endpoint recorded for the presentation side alone needs presentation:manage as well.
     */
    webhookEndpointId?: string;

    /**
     * Lifetime of this offer in seconds, overriding `offerLifetimeSeconds` of
     * the issuance configuration.
     */
    @ApiPropertyOptional({
        description:
            "Lifetime of this offer in seconds. Overrides offerLifetimeSeconds of the issuance configuration. Without both, the offer does not expire.",
        minimum: 1,
        example: 600,
    })
    offerLifetimeSeconds?: number;

    /**
     * Credential lifetime in seconds per credential configuration ID. It can
     * only shorten the configured lifetime.
     */
    @ApiPropertyOptional({
        description:
            "Credential lifetime in seconds per credential configuration ID; keys must appear in credentialConfigurationIds. At most 3153600000 (100 years). It can only shorten the lifetime: a value longer than the configuration's lifeTime (one year for an mDOC without lifeTime) or its issuance policy's maxCredentialLifetimeSeconds is refused with 400. Applies to every credential of the session, also batch, deferred and refreshed ones, counted from when each is signed.",
        type: "object",
        additionalProperties: {
            type: "integer",
            minimum: 1,
            maximum: 3153600000,
        },
        example: { citizen: 86400 },
    })
    credentialLifetimeSeconds?: Record<string, number>;

    /**
     * Caller reference stored with the session, e.g. an order or case id.
     */
    @ApiPropertyOptional({
        description:
            "Your own reference for this offer, e.g. an order or case id. Stored in plaintext, searchable in the session list, included in webhooks and kept when the session is anonymized. Must not contain personal data.",
        maxLength: 255,
        example: "order-4711",
    })
    reference?: string;
}

export class OfferResponse {
    uri!: string;
    /** URI for cross-device flows (no redirect after completion) */
    crossDeviceUri?: string;
    session!: string;
}
