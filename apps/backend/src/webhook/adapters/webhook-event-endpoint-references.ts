import type { Repository } from "typeorm";
import type { WebhookEndpointReferenceSource } from "../../issuer/configuration/webhook-endpoint/ports/webhook-endpoint-reference-source.js";
import type { ConfigurationSide } from "../../shared/domain/configuration-side.js";
import type { WebhookEventEntity } from "../entities/webhook-event.entity.js";

const SIDES: readonly ConfigurationSide[] = ["issuance", "presentation"];

/** Stored events of the endpoint, delivered ones too: a redelivery sends them to its current URL. */
export const storedEventEndpointReferences =
    (events: Repository<WebhookEventEntity>): WebhookEndpointReferenceSource =>
    async (tenantId, webhookEndpointId) => {
        const stored = await Promise.all(
            SIDES.map((sessionType) =>
                events.existsBy({ tenantId, webhookEndpointId, sessionType }),
            ),
        );
        return SIDES.filter((_, index) => stored[index]);
    };
