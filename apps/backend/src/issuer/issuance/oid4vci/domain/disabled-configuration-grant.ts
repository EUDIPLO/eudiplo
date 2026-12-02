/**
 * Description of the `invalid_grant` that refuses a token request of a
 * session that includes a disabled credential configuration. The published
 * issuer metadata no longer lists a disabled configuration, and an offer may
 * only name listed ones (OID4VCI 1.0 Section 4.1.1), so an offer is not
 * redeemed once a configuration it names is disabled; a refresh would issue
 * new credentials of it. Sessions that already hold an access token keep it.
 */
export function disabledGrantDescription(
    grant: "refresh_token" | "code",
    disabled: readonly string[],
) {
    return `The ${grant === "refresh_token" ? "refresh_token" : "authorization grant"} cannot be used: credential configuration${
        disabled.length > 1 ? "s" : ""
    } ${disabled.map((id) => `'${id}'`).join(", ")} ${
        disabled.length > 1 ? "are" : "is"
    } disabled`;
}
