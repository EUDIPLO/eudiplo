import { Injectable } from "@nestjs/common";
import { SessionStatus } from "../session/domain/session-state.js";
import { WebhookEventsService } from "./application/webhook-events.service.js";
import type {
    PresentationResult,
    PresentationResultPublication,
    PresentationResultPublisher,
} from "./ports/presentation-result-publisher.js";

@Injectable()
export class WebhookPresentationResultPublisher
    implements PresentationResultPublisher
{
    constructor(private readonly webhooks: WebhookEventsService) {}

    async publish(
        values: PresentationResultPublication,
    ): Promise<PresentationResult> {
        const response = await this.webhooks.sendWebhook({
            webhook: values.webhook,
            session: values.session,
            result: { status: values.status, outcome: values.outcome },
            // Failure results never carry credentials or raw tokens.
            ...(values.status === SessionStatus.Completed
                ? {
                      credentials: values.credentials as any[] | undefined,
                      rawPresentationPayload: values.rawPresentationPayload as
                          | Record<string, unknown>
                          | undefined,
                  }
                : {}),
        });
        return response?.redirectUri
            ? { redirectUri: response.redirectUri }
            : {};
    }
}
