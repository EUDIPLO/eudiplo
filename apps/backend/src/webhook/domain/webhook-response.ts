/**
 * Response from a webhook to receive credentials.
 * Can include claims data for immediate issuance or a deferred flag for deferred issuance.
 */
export interface WebhookResponse {
    /**
     * Redirect URI for OAuth-style redirects.
     */
    redirectUri?: string;
    /**
     * When true, indicates that the credential issuance should be deferred.
     * The wallet will receive a transaction_id to poll later.
     */
    deferred?: boolean;
    /**
     * Recommended polling interval in seconds for deferred issuance.
     * Defaults to 5 seconds if not specified.
     */
    interval?: number;
    /**
     * Session ID the answer is for. An answer naming another session than
     * the request is refused; required when the credential configuration has
     * a subject-binding rule.
     */
    session?: string;
    /**
     * When the source retrieved the data, as an RFC 3339 date-time. Used by
     * the `maxAgeSeconds` of claim source rules; without it, the data counts
     * as retrieved when the answer arrived.
     */
    retrieved_at?: string;
    /**
     * When the data stops being valid, as an RFC 3339 date-time: the
     * credential expires then at the latest.
     */
    valid_until?: string;
    /**
     * Claims data keyed by credential configuration ID.
     * Allows dynamic keys for credential configuration IDs.
     */
    [credentialConfigurationId: string]:
        | Record<string, any>
        | string
        | boolean
        | number
        | undefined;
}
