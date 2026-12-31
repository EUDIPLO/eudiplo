import { UNSAFE_REDIRECT_SCHEMES } from "../../../shared/domain/unsafe-redirect-schemes.js";

/** The placeholder as written, and as an encoded URI contains it. */
const SESSION_ID_PLACEHOLDER = /(?:\{|%7[Bb])sessionId(?:\}|%7[Dd])/g;

/** A percent sign that encodes nothing, which strict URI parsers refuse. */
const STRAY_PERCENT = /%(?![0-9A-Fa-f]{2})/g;

/** Stands in for the session ID while a URI is checked before a session exists. */
const EXAMPLE_SESSION_ID = "00000000-0000-4000-8000-000000000000";

/** Where the wallet sends the user, or why the URI cannot be used. */
export type PresentationRedirect = { uri: string } | { problem: string };

/**
 * The redirect after a presentation: `redirectUri` with the session ID in
 * place of `{sessionId}` and `params` added to its query. The rest of the URI
 * keeps its meaning: encoded characters stay encoded, a percent sign that
 * encodes nothing becomes `%25`, and a fragment stays last. App schemes and
 * `http:` are allowed.
 *
 * Never throws: the URI may come from a webhook or from a configuration
 * stored before it was checked, and the presentation is already decided. The
 * problem does not repeat the URI, which may carry personal data.
 */
export function presentationRedirect(
    redirectUri: unknown,
    sessionId: string,
    params: Record<string, string>,
): PresentationRedirect {
    if (typeof redirectUri !== "string") return { problem: "must be a string" };
    let url: URL;
    try {
        url = new URL(
            redirectUri.replace(SESSION_ID_PLACEHOLDER, () =>
                encodeURIComponent(sessionId),
            ),
        );
    } catch {
        return { problem: "must be an absolute URI" };
    }
    if (UNSAFE_REDIRECT_SCHEMES.has(url.protocol)) {
        return { problem: `must not use the scheme ${url.protocol}` };
    }
    // Appended as text: `url.searchParams` would rewrite the existing query.
    const added = new URLSearchParams(params).toString().replaceAll("+", "%20");
    if (added) url.search = url.search ? `${url.search}&${added}` : added;
    return { uri: url.href.replace(STRAY_PERCENT, "%25") };
}

/** Why `redirectUri` cannot be used after a presentation, or undefined when it can. */
export function presentationRedirectProblem(
    redirectUri: string,
): string | undefined {
    const redirect = presentationRedirect(redirectUri, EXAMPLE_SESSION_ID, {});
    return "problem" in redirect ? redirect.problem : undefined;
}
