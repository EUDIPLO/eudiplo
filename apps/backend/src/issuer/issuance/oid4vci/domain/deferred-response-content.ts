/**
 * What a Deferred Credential Response carries (OpenID4VCI 1.0 Section 9.2):
 * the issued credential (HTTP 200), or the `transaction_id` and `interval` of
 * a transaction that is still pending (HTTP 202).
 */
export type DeferredResponseContent =
    | { kind: "ready"; credential: string }
    | { kind: "pending"; transactionId: string; interval: number };
