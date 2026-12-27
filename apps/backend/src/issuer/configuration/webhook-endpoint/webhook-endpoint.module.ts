import { Module } from "@nestjs/common";
import { getRepositoryToken, TypeOrmModule } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { AuditLogModule } from "../../../audit-log/audit-log.module.js";
import { SecretsModule } from "../../../platform/secrets/secrets.module.js";
import { TenantSecretModule } from "../../../platform/secrets/tenant-secrets/tenant-secret.module.js";
import { OutboundUrlPolicyModule } from "../../../webhook/outbound-url-policy.module.js";
import { TypeOrmWebhookEndpointRepository } from "./adapters/typeorm-webhook-endpoint.repository.js";
import { TypeOrmWebhookEndpointOfferUse } from "./adapters/typeorm-webhook-endpoint-offer-use.js";
import { WebhookEndpointReferences } from "./application/webhook-endpoint-references.js";
import { WebhookEndpointEntity } from "./entities/webhook-endpoint.entity.js";
import { WebhookEndpointOfferUseEntity } from "./entities/webhook-endpoint-offer-use.entity.js";
import { WEBHOOK_ENDPOINT_REPOSITORY } from "./ports/webhook-endpoint.repository.js";
import {
    WEBHOOK_ENDPOINT_OFFER_USE,
    type WebhookEndpointOfferUse,
} from "./ports/webhook-endpoint-offer-use.js";
import { WebhookEndpointController } from "./webhook-endpoint.controller.js";
import { WebhookEndpointService } from "./webhook-endpoint.service.js";

@Module({
    imports: [
        TypeOrmModule.forFeature([
            WebhookEndpointEntity,
            WebhookEndpointOfferUseEntity,
        ]),
        AuditLogModule,
        OutboundUrlPolicyModule,
        SecretsModule,
        TenantSecretModule,
    ],
    controllers: [WebhookEndpointController],
    providers: [
        WebhookEndpointService,
        {
            provide: WEBHOOK_ENDPOINT_OFFER_USE,
            inject: [
                getRepositoryToken(WebhookEndpointOfferUseEntity),
                getRepositoryToken(WebhookEndpointEntity),
            ],
            useFactory: (
                uses: Repository<WebhookEndpointOfferUseEntity>,
                endpoints: Repository<WebhookEndpointEntity>,
            ) => new TypeOrmWebhookEndpointOfferUse(uses, endpoints),
        },
        {
            provide: WebhookEndpointReferences,
            inject: [WEBHOOK_ENDPOINT_OFFER_USE],
            useFactory: (offers: WebhookEndpointOfferUse) => {
                const references = new WebhookEndpointReferences();
                references.register(async (tenantId, endpointId) =>
                    (await offers.isMarked(tenantId, endpointId))
                        ? ["issuance"]
                        : [],
                );
                return references;
            },
        },
        {
            provide: WEBHOOK_ENDPOINT_REPOSITORY,
            inject: [getRepositoryToken(WebhookEndpointEntity)],
            useFactory: (repository: Repository<WebhookEndpointEntity>) =>
                new TypeOrmWebhookEndpointRepository(repository),
        },
    ],
    exports: [
        WebhookEndpointService,
        WebhookEndpointReferences,
        WEBHOOK_ENDPOINT_OFFER_USE,
        WEBHOOK_ENDPOINT_REPOSITORY,
    ],
})
export class WebhookEndpointModule {}
