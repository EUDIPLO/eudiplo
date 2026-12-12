import type {
    AuthenticSourceAuthorization,
    AuthenticSourceToken,
    AuthorizationRequestSecrets,
} from "../domain/authentic-source-authorization.js";

/** An authorization request waiting for the authorization server's callback. */
export interface PendingAuthenticSourceAuthorization {
    id: string;
    tenantId: string;
    sessionId: string;
    sourceId: string;
    authSession: string;
    request: AuthorizationRequestSecrets;
}

/** Persistence of authorizations at authentic sources, per session. */
export interface AuthenticSourceAuthorizations {
    createPending(
        pending: Omit<PendingAuthenticSourceAuthorization, "id"> & {
            stateHash: string;
            browserHash: string;
            expiresAt: Date;
        },
    ): Promise<void>;
    /**
     * Takes the pending request of this state and browser, once: a second
     * callback with the same state, another browser or an expired request
     * gets undefined.
     */
    consumePending(
        tenantId: string,
        stateHash: string,
        browserHash: string,
        now: Date,
    ): Promise<PendingAuthenticSourceAuthorization | undefined>;
    /** Stores the token; earlier authorizations of the session at the source go. */
    saveToken(
        id: string,
        token: AuthenticSourceToken,
        expiresAt: Date,
    ): Promise<void>;
    /** The unexpired authorization of the session at the source. */
    findAuthorized(
        tenantId: string,
        sessionId: string,
        sourceId: string,
        now: Date,
    ): Promise<AuthenticSourceAuthorization | undefined>;
    /** Keeps the DPoP nonce the resource server sent last. */
    updateToken(id: string, token: AuthenticSourceToken): Promise<void>;
}

export const AUTHENTIC_SOURCE_AUTHORIZATIONS = Symbol(
    "AUTHENTIC_SOURCE_AUTHORIZATIONS",
);
