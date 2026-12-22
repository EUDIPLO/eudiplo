/** The latest refused credential request of an issuance session. */
export interface IssuanceError {
    /** Credential configuration the wallet requested. */
    credentialConfigurationId: string;
    /** Error code the wallet received. */
    error: string;
    /** Why, without claim values or internals. */
    message: string;
    /** Time of the request (ISO 8601). */
    occurredAt: string;
}
