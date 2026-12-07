/**
 * The OpenAPI description of the `400` of a create or update whose URL and
 * API key are checked before they are stored: webhook endpoints and
 * attribute providers.
 */
export const OUTBOUND_API_KEY_REFUSED_DESCRIPTION =
    "The request is invalid, the URL is refused by the outbound URL policy, or the API key names a secret (`secretRef`) or secret reference that this field may not use for this URL. The message names the reason.";
