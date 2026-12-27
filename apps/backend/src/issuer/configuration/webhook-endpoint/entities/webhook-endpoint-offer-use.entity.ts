import { Entity, ManyToOne, PrimaryColumn } from "typeorm";
import { TenantEntity } from "../../../../auth/tenant/entities/tenant.entity.js";

/**
 * The ID of a webhook endpoint that a credential offer has named, so the
 * issuance side uses it. An ID without an endpoint is not marked, and no
 * sealed refresh token carries it. Kept for as long as the tenant exists: wallets redeem offers
 * and renew with sealed refresh tokens, which carry the ID, after the session
 * is gone. Not tied to the endpoint's row on purpose, so that an endpoint
 * created again under the ID stays with issuance.
 *
 * Server state: no part of the endpoint's configuration, of exports or of
 * responses.
 */
@Entity("webhook_endpoint_offer_use")
export class WebhookEndpointOfferUseEntity {
    @PrimaryColumn("varchar")
    tenantId!: string;

    @PrimaryColumn("varchar")
    endpointId!: string;

    @ManyToOne(() => TenantEntity, { onDelete: "CASCADE" })
    tenant!: TenantEntity;
}
