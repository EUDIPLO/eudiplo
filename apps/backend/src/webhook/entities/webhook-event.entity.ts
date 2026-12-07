import {
    Column,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    PrimaryColumn,
} from "typeorm";
import { TenantEntity } from "../../auth/tenant/entities/tenant.entity.js";
import { epochMilliseconds } from "../../database/epoch-milliseconds.transformer.js";
import { WebhookEndpointEntity } from "../../issuer/configuration/webhook-endpoint/entities/webhook-endpoint.entity.js";
import {
    EncryptedJsonTransformer,
    EncryptedStringTransformer,
} from "../../platform/data-encryption/encrypted-column.transformer.js";
import type { SessionType } from "../../session/domain/session-list.js";
import type { WebhookConfiguration } from "../domain/webhook-configuration.js";
import type { WebhookDeliveryStatus } from "../domain/webhook-event.js";
import type { WebhookEvent } from "../domain/webhook-events.js";

/**
 * An event in the webhook outbox, with its delivery state. The body may
 * hold presented credentials and is encrypted at rest, like the webhook of
 * a presentation request with its API key.
 */
@Entity("webhook_event")
@Index("IDX_webhook_event_sequence", ["tenantId", "sequence"], {
    unique: true,
})
@Index("IDX_webhook_event_target", ["tenantId", "targetKey", "status"])
@Index("IDX_webhook_event_due", ["status", "nextAttemptAt"])
@Index("IDX_webhook_event_expires", ["expiresAt"])
export class WebhookEventEntity {
    /** The `event_id`. */
    @PrimaryColumn("varchar")
    id!: string;

    @Column("varchar")
    tenantId!: string;

    @ManyToOne(() => TenantEntity, { onDelete: "CASCADE" })
    tenant!: TenantEntity;

    /** Monotonic per tenant. */
    @Column("integer")
    sequence!: number;

    @Column("varchar")
    type!: WebhookEvent;

    @Column({ type: "bigint", transformer: epochMilliseconds })
    occurredAt!: Date;

    @Column("varchar", { nullable: true })
    sessionId!: string | null;

    /** `issuance` or `presentation`, for the readers of the event API. */
    @Column("varchar")
    sessionType!: SessionType;

    /** Presentation configuration of a presentation session. */
    @Column("varchar", { nullable: true })
    requestId!: string | null;

    /** Credential configurations of an issuance session. */
    @Column("json", { nullable: true })
    credentialConfigurationIds!: string[] | null;

    /** The body without the envelope fields. */
    @Column("text", { transformer: EncryptedJsonTransformer })
    payload!: Record<string, unknown>;

    /** The stored endpoint the event goes to. */
    @Column("varchar", { nullable: true })
    webhookEndpointId!: string | null;

    /** The webhook of a presentation request the event goes to. */
    @Column("text", {
        nullable: true,
        transformer: EncryptedJsonTransformer,
    })
    inlineWebhook!: WebhookConfiguration | null;

    /** Events of one key are delivered in sequence order. */
    @Column("varchar")
    targetKey!: string;

    @Column("varchar")
    status!: WebhookDeliveryStatus;

    @Column("integer", { default: 0 })
    attempts!: number;

    @Column({ type: "bigint", transformer: epochMilliseconds })
    nextAttemptAt!: Date;

    @Column({ type: "bigint", transformer: epochMilliseconds })
    retryUntil!: Date;

    /** Set while an attempt runs; another instance waits until then. */
    @Column({ type: "bigint", nullable: true, transformer: epochMilliseconds })
    leaseUntil!: Date | null;

    @Column({ type: "bigint", nullable: true, transformer: epochMilliseconds })
    lastAttemptAt!: Date | null;

    @Column("varchar", { nullable: true })
    lastError!: string | null;

    @Column({ type: "bigint", nullable: true, transformer: epochMilliseconds })
    deliveredAt!: Date | null;

    @Column({ type: "bigint", transformer: epochMilliseconds })
    expiresAt!: Date;
}

/** The last sequence a tenant's webhook events used. */
@Entity("webhook_event_sequence")
export class WebhookEventSequenceEntity {
    @PrimaryColumn("varchar")
    tenantId!: string;

    @ManyToOne(() => TenantEntity, { onDelete: "CASCADE" })
    tenant!: TenantEntity;

    @Column("integer", { default: 0 })
    lastSequence!: number;
}

/**
 * Delivery settings of a webhook endpoint that are no configuration: the
 * signing secret EUDIPLO generated, encrypted at rest, and the pause after
 * a delivery that failed for the whole retry window.
 */
@Entity("webhook_endpoint_delivery")
export class WebhookEndpointDeliveryEntity {
    @PrimaryColumn("varchar")
    tenantId!: string;

    @PrimaryColumn("varchar")
    endpointId!: string;

    /** Deleted with the endpoint, so a new one of the same ID starts afresh. */
    @ManyToOne(() => WebhookEndpointEntity, { onDelete: "CASCADE" })
    @JoinColumn([
        { name: "endpointId", referencedColumnName: "id" },
        { name: "tenantId", referencedColumnName: "tenantId" },
    ])
    endpoint!: WebhookEndpointEntity;

    @Column("text", {
        nullable: true,
        transformer: EncryptedStringTransformer,
    })
    signingSecret!: string | null;

    @Column({ type: "bigint", nullable: true, transformer: epochMilliseconds })
    pausedAt!: Date | null;

    @Column("varchar", { nullable: true })
    pauseReason!: string | null;
}
