/** The redirection endpoint of the authentic source authorization step. */
export type AuthenticSourceCallbackUrl = (tenantId: string) => string;

export const AUTHENTIC_SOURCE_CALLBACK_URL = Symbol(
    "AUTHENTIC_SOURCE_CALLBACK_URL",
);

export function authenticSourceCallbackUrl(
    publicUrl: string,
): AuthenticSourceCallbackUrl {
    const base = publicUrl.replace(/\/+$/, "");
    return (tenantId) =>
        `${base}/issuers/${encodeURIComponent(tenantId)}/authorize/authentic-sources/callback`;
}
