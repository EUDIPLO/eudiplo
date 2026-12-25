import type { Repository } from "typeorm";
import type { WebhookEndpointOfferUseEntity } from "../entities/webhook-endpoint-offer-use.entity.js";
import type { WebhookEndpointOfferUse } from "../ports/webhook-endpoint-offer-use.js";

export class TypeOrmWebhookEndpointOfferUse implements WebhookEndpointOfferUse {
    constructor(
        private readonly uses: Repository<WebhookEndpointOfferUseEntity>,
    ) {}

    async mark(tenantId: string, endpointId: string): Promise<void> {
        await this.uses
            .createQueryBuilder()
            .insert()
            .values({ tenantId, endpointId })
            .orIgnore()
            .execute();
    }

    isMarked(tenantId: string, endpointId: string): Promise<boolean> {
        return this.uses.existsBy({ tenantId, endpointId });
    }
}
