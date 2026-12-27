import type { TokenPayload } from "../auth/token.decorator.js";
import {
    readOnlySessionTypes,
    sessionChangeScope,
    sessionConfigLimits,
    sessionReadScope,
} from "../session/session-scope.js";
import type { WebhookEventReader } from "./domain/webhook-event-access.js";

/** Who may read events: as for reading their sessions. */
export function webhookEventReader(token: TokenPayload): WebhookEventReader {
    const scope = sessionReadScope(token);
    return {
        types: scope ? [scope] : ["issuance", "presentation"],
        readOnly: readOnlySessionTypes(token),
        limits: sessionConfigLimits(token),
    };
}

/** Who may redeliver events: as for cancelling their sessions. */
export function webhookEventRedeliverer(
    token: TokenPayload,
): WebhookEventReader {
    const scope = sessionChangeScope(token);
    return {
        types: scope ? [scope] : ["issuance", "presentation"],
        readOnly: [],
        limits: sessionConfigLimits(token),
    };
}
