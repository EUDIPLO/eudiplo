import type { WebhookService } from "../../../../webhook/webhook.service.js";
import {
    CredentialClaimsSourceFailed,
    DEFAULT_DEFERRED_INTERVAL,
    type RemoteCredentialClaimsResult,
} from "../domain/credential-claims.js";
import type {
    RemoteCredentialClaims,
    RemoteCredentialClaimsRequest,
} from "../ports/remote-credential-claims.js";

export class WebhookRemoteCredentialClaims implements RemoteCredentialClaims {
    constructor(
        private readonly webhooks: Pick<WebhookService, "sendClaimsWebhook">,
    ) {}

    async fetchClaims(
        request: RemoteCredentialClaimsRequest,
    ): Promise<RemoteCredentialClaimsResult> {
        const response = await this.webhooks
            .sendClaimsWebhook(request)
            .catch((error: unknown) => {
                throw new CredentialClaimsSourceFailed(
                    error instanceof Error ? error.message : String(error),
                    { cause: error },
                );
            });
        // `session` names the session the answer is for; a claims object under
        // a credential configuration named "session" is not one.
        const session =
            typeof response.session === "string" ? response.session : undefined;
        const retrieved = retrievedAtOf(response.retrieved_at);
        const echo = {
            remote: true,
            ...(session !== undefined && { session }),
            raw: response,
            ...retrieved,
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

/** RFC 3339 date-time with a time zone, as `retrieved_at` must be. */
const RFC3339 =
    /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;

/**
 * The optional `retrieved_at` of an answer: when the source retrieved the
 * data. Absent, it is left out; a value that is not an RFC 3339 time is
 * reported, so that a rule with `maxAgeSeconds` does not take the data as
 * current.
 */
function retrievedAtOf(
    value: unknown,
): Pick<RemoteCredentialClaimsResult, "retrievedAt" | "invalidRetrievedAt"> {
    if (value === undefined) return {};
    if (typeof value !== "string" || !RFC3339.test(value))
        return { invalidRetrievedAt: true };
    const [year, month, day] = value.slice(0, 10).split("-").map(Number);
    const calendarDay = new Date(Date.UTC(year, month - 1, day));
    const date = new Date(value);
    // Date rolls an impossible day over (2026-02-30 to March 2).
    if (
        Number.isNaN(date.getTime()) ||
        calendarDay.getUTCMonth() !== month - 1 ||
        calendarDay.getUTCDate() !== day
    )
        return { invalidRetrievedAt: true };
    return { retrievedAt: date };
}
