import type { WebhookService } from "../../../../webhook/webhook.service.js";
import { DEFAULT_DEFERRED_INTERVAL } from "../domain/credential-claims.js";
import type {
    RemoteCredentialClaims,
    RemoteCredentialClaimsRequest,
} from "../ports/remote-credential-claims.js";

export class WebhookRemoteCredentialClaims implements RemoteCredentialClaims {
    constructor(
        private readonly webhooks: Pick<WebhookService, "sendClaimsWebhook">,
    ) {}

    async fetchClaims(request: RemoteCredentialClaimsRequest) {
        const response = await this.webhooks.sendClaimsWebhook(request);
        // `session` names the session the answer is for; a claims object under
        // a credential configuration named "session" is not one.
        const session =
            typeof response.session === "string" ? response.session : undefined;
        const echo = {
            remote: true,
            ...(session !== undefined && { session }),
        };
        if (response.deferred)
            return {
                deferred: true,
                interval: response.interval ?? DEFAULT_DEFERRED_INTERVAL,
                ...echo,
            };
        return {
            deferred: false,
            ...echo,
            claims: response[request.credentialConfigurationId] as
                | Record<string, unknown>
                | undefined,
        };
    }
}
