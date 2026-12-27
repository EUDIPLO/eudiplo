import type { Repository } from "typeorm";
import type { WebhookEndpointEntity } from "../entities/webhook-endpoint.entity.js";
import type { WebhookEndpointOfferUseEntity } from "../entities/webhook-endpoint-offer-use.entity.js";
import type { WebhookEndpointOfferUse } from "../ports/webhook-endpoint-offer-use.js";

export class TypeOrmWebhookEndpointOfferUse implements WebhookEndpointOfferUse {
    constructor(
        private readonly uses: Repository<WebhookEndpointOfferUseEntity>,
        private readonly endpoints: Repository<WebhookEndpointEntity>,
    ) {}

    async mark(tenantId: string, endpointId: string): Promise<boolean> {
        if (await this.isMarked(tenantId, endpointId)) return true;
        if (!(await this.endpoints.existsBy({ tenantId, id: endpointId })))
            return false;
        await this.uses
            .createQueryBuilder()
            .insert()
            .values({ tenantId, endpointId })
            .orIgnore()
            .execute();
        return true;
    }

    isMarked(tenantId: string, endpointId: string): Promise<boolean> {
        return this.uses.existsBy({ tenantId, endpointId });
    }
}
