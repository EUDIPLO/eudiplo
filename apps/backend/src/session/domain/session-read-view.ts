import type { SessionData } from "./session-data.js";

/**
 * Values only the backend uses, which the session API returns to no client:
 * the key that decrypts the wallet's response.
 */
export const INTERNAL_FIELDS = [
    "responseEncryptionPrivateJwk",
] as const satisfies readonly (keyof SessionData)[];

/** A session as the API returns it, without {@link INTERNAL_FIELDS}. */
export type SessionView = Omit<SessionData, (typeof INTERNAL_FIELDS)[number]>;

/**
 * Values with which a wallet redeems an offer or answers a request. Whoever
 * holds them can take over the flow.
 */
export const BEARER_FIELDS = [
    "authorization_code",
    "refresh_token",
    "request_uri",
    "auth_queries",
    "offer",
    "offerUrl",
    "requestUrl",
    "requestObject",
    "vp_nonce",
    "walletNonce",
    "responseUri",
    "responseCode",
] as const satisfies readonly (keyof SessionView)[];

/** The session as every client sees it: without {@link INTERNAL_FIELDS}. */
export function sessionView<T extends SessionData>(
    session: T,
): Omit<T, (typeof INTERNAL_FIELDS)[number]> {
    const view = { ...session };
    for (const field of INTERNAL_FIELDS) {
        delete view[field];
    }
    return view;
}

/**
 * The session as a client sees it that may read but not change it, such as
 * one with only `sessions:read`: without the values of {@link BEARER_FIELDS}
 * and the transaction code of the offer.
 */
export function readOnlySessionView(session: SessionView): SessionView {
    const view: SessionView = { ...session };
    for (const field of BEARER_FIELDS) {
        delete view[field];
    }
    if (view.credentialPayload) {
        const { tx_code: _txCode, ...credentialPayload } =
            view.credentialPayload;
        view.credentialPayload = credentialPayload;
    }
    return view;
}
