import { Module } from "@nestjs/common";
import { CredentialConfigModule } from "../issuer/configuration/credentials/credential-config.module.js";
import { WebhookEndpointModule } from "../issuer/configuration/webhook-endpoint/webhook-endpoint.module.js";
import { SessionModule } from "../session/session.module.js";
import { CredentialStatusWebhookListener } from "./credential-status-webhook.listener.js";
import { DeferredTransactionWebhookListener } from "./deferred-transaction-webhook.listener.js";
import { WebhookModule } from "./webhook.module.js";

/**
 * Sends `credentials.status_changed` and the `deferred.*` events. A module
 * of its own because it needs the credential configurations, which the webhook module cannot import
 * without a cycle; composed in the application module.
 */
@Module({
    imports: [
        WebhookModule,
        SessionModule,
        WebhookEndpointModule,
        CredentialConfigModule,
    ],
    providers: [
        CredentialStatusWebhookListener,
        DeferredTransactionWebhookListener,
    ],
})
export class CredentialStatusWebhookModule {}
