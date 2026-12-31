import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { CodedErrorBody } from "../../../../shared/common/coded-error-body.dto.js";
import {
    WEBHOOK_ENDPOINT_REFERENCE_SIDES,
    type WebhookEndpointReferenceKind,
} from "../domain/webhook-endpoint-reference.js";

/** A configuration of the tenant that names the webhook endpoint. */
export class WebhookEndpointReferenceDto {
    @ApiProperty({
        enum: Object.keys(WEBHOOK_ENDPOINT_REFERENCE_SIDES),
        description: "Kind of configuration that names the webhook endpoint.",
    })
    kind!: WebhookEndpointReferenceKind;

    @ApiProperty({
        description: "ID of the presentation or credential config.",
    })
    id!: string;

    @ApiPropertyOptional({ description: "Description of the configuration." })
    description?: string;
}

/** Body of the 409 response when a webhook endpoint that is still named is deleted. */
export class WebhookEndpointInUseDto extends CodedErrorBody({
    code: "WEBHOOK_ENDPOINT_IN_USE",
    description: "Configurations still name the webhook endpoint.",
    path: "/api/issuer/webhook-endpoints/membership-results",
    timestamp: "2026-12-31T12:00:00.000Z",
}) {
    @ApiProperty({
        description: "Names the configurations that use the webhook endpoint.",
        example:
            'Webhook endpoint "membership-results" is still used by 1 presentation config ("membership-check"). Remove these references before deleting the webhook endpoint.',
    })
    message!: string;

    @ApiProperty({ type: [WebhookEndpointReferenceDto] })
    references!: WebhookEndpointReferenceDto[];
}
