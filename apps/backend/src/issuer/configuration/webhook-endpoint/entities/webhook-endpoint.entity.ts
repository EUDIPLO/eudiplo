import {
    ApiProperty,
    ApiPropertyOptional,
    getSchemaPath,
} from "@nestjs/swagger";
import { Column, Entity, ManyToOne, PrimaryColumn } from "typeorm";
import { TenantEntity } from "../../../../auth/tenant/entities/tenant.entity.js";
import { encryptedJsonPaths } from "../../../../platform/data-encryption/encrypted-column.transformer.js";
import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";
import type { StoredWebhookAuth } from "../../../../webhook/domain/webhook-configuration.js";
import {
    WEBHOOK_EVENTS,
    type WebhookEvent,
} from "../../../../webhook/domain/webhook-events.js";
import {
    StoredWebHookAuthConfigHeader,
    WebHookAuthConfigNone,
} from "../../../../webhook/webhook.dto.js";
import { webhookEndpointSidesTransformer } from "./webhook-endpoint-sides.transformer.js";

/**
 * A Webhook Endpoint is a reusable notification target that receives
 * fire-and-forget event callbacks (e.g. credential_accepted / credential_failed),
 * limited to the events listed in `events`.
 *
 * Webhook Endpoints are configured once per tenant and referenced via
 * `webhookEndpointId` by presentation configurations, credential
 * configurations and credential offer requests. Issuance notifications go to
 * the endpoint of the offer; wallet unit revocation, credential status and
 * deferred transaction events go to the one of the credential configuration,
 * or of the offer when the configuration names none.
 */
@Entity()
export class WebhookEndpointEntity {
    @ApiProperty({
        description: "Unique identifier for the webhook endpoint",
    })
    @PrimaryColumn("varchar")
    id!: string;

    @ApiProperty({ description: "Tenant identifier" })
    @Column("varchar", { primary: true })
    tenantId!: string;

    @ManyToOne(() => TenantEntity, { cascade: true, onDelete: "CASCADE" })
    tenant!: TenantEntity;

    @ApiProperty({ description: "Webhook endpoint name" })
    @Column("varchar")
    name!: string;

    @ApiPropertyOptional({ description: "Webhook endpoint description" })
    @Column("varchar", { nullable: true })
    description?: string | null;

    @ApiProperty({ description: "Webhook endpoint URL" })
    @Column("varchar")
    url!: string;

    @ApiProperty({
        oneOf: [
            { $ref: getSchemaPath(WebHookAuthConfigNone) },
            { $ref: getSchemaPath(StoredWebHookAuthConfigHeader) },
        ],
    })
    // The API key is encrypted at rest.
    @Column("json", { transformer: encryptedJsonPaths("config.value") })
    auth!: StoredWebhookAuth;

    @ApiPropertyOptional({
        description:
            "Events sent to this endpoint. When not set, the default events presentation.result, credential.notification, session.cancelled and credentials.revoked.",
        enum: WEBHOOK_EVENTS,
        isArray: true,
        nullable: true,
    })
    @Column("json", { nullable: true })
    events?: WebhookEvent[] | null;

    @ApiProperty({
        description:
            "The sides the endpoint is recorded for. Set by EUDIPLO, not by a request: the side of a creator that holds only one of issuance:manage and presentation:manage, the side of such a caller that changes an endpoint without a side or gives it a new signing secret, and the issuance side once a credential offer names the endpoint, or a refresh token that carries the claims of such an offer is issued or redeemed for an endpoint without a side. A recorded side stays; changing the endpoint needs its manage role.",
        enum: ["issuance", "presentation"],
        isArray: true,
    })
    @Column("varchar", {
        nullable: true,
        transformer: webhookEndpointSidesTransformer,
    })
    sides!: ConfigurationSide[];
}
