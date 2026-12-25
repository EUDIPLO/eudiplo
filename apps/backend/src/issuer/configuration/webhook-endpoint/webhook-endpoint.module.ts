import { Module } from "@nestjs/common";
import { getRepositoryToken, TypeOrmModule } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import { AuditLogModule } from "../../../audit-log/audit-log.module.js";
import { AuditLogService } from "../../../audit-log/audit-log.service.js";
import { SecretsModule } from "../../../platform/secrets/secrets.module.js";
import { TenantSecretModule } from "../../../platform/secrets/tenant-secrets/tenant-secret.module.js";
import { OutboundUrlPolicyModule } from "../../../webhook/outbound-url-policy.module.js";
import { AuditedWebhookEndpointSides } from "./adapters/audited-webhook-endpoint-sides.js";
import { TypeOrmWebhookEndpointRepository } from "./adapters/typeorm-webhook-endpoint.repository.js";
import { WebhookEndpointSides } from "./application/webhook-endpoint-sides.js";
import { WebhookEndpointUsers } from "./application/webhook-endpoint-users.js";
import { WebhookEndpointEntity } from "./entities/webhook-endpoint.entity.js";
import {
    WEBHOOK_ENDPOINT_REPOSITORY,
    type WebhookEndpointRepository,
} from "./ports/webhook-endpoint.repository.js";
import { WebhookEndpointController } from "./webhook-endpoint.controller.js";
import { WebhookEndpointService } from "./webhook-endpoint.service.js";

@Module({
    imports: [
        TypeOrmModule.forFeature([WebhookEndpointEntity]),
        AuditLogModule,
        OutboundUrlPolicyModule,
        SecretsModule,
        TenantSecretModule,
    ],
    controllers: [WebhookEndpointController],
    providers: [
        WebhookEndpointService,
        WebhookEndpointUsers,
        {
            provide: WEBHOOK_ENDPOINT_REPOSITORY,
            inject: [getRepositoryToken(WebhookEndpointEntity)],
            useFactory: (repository: Repository<WebhookEndpointEntity>) =>
                new TypeOrmWebhookEndpointRepository(repository),
        },
        {
            provide: WebhookEndpointSides,
            inject: [WEBHOOK_ENDPOINT_REPOSITORY, AuditLogService],
            useFactory: (
                repository: WebhookEndpointRepository,
                auditLog: AuditLogService,
            ) =>
                new WebhookEndpointSides(
                    repository,
                    new AuditedWebhookEndpointSides(auditLog),
                ),
        },
    ],
    exports: [
        WebhookEndpointService,
        WebhookEndpointSides,
        WebhookEndpointUsers,
        WEBHOOK_ENDPOINT_REPOSITORY,
    ],
})
export class WebhookEndpointModule {}
