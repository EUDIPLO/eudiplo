import { hasUserInfo, validateHttpUrl } from "./url.js";

export const defaultClientUrl = "http://localhost:4200";

/** Where the web client of a Compose deployment is served. */
export interface ClientLocation {
    /** The URL users open, with a trailing slash after a path. */
    url: string;
    /** `CLIENT_BASE_HREF`: the path, starting and ending with `/`. */
    baseHref: string;
    /** `scheme://host[:port]` of the client, for `CORS_ORIGINS`. */
    origin: string;
    /** True for localhost and loopback addresses. */
    loopback: boolean;
}

// The client container accepts only these characters in CLIENT_BASE_HREF.
const basePathPattern = /^[A-Za-z0-9_\-/]+$/;

/**
 * Reads the URL the web client is served at: its own host
 * (`https://console.example.com`) or a path on the backend's host
 * (`https://eudiplo.example.com/console/`). With `publicUrl`, a client URL
 * that is the backend's own address is refused; leave it out for the
 * default, which the user did not choose.
 */
export function resolveClientLocation(
    value: string,
    publicUrl?: string,
): ClientLocation {
    validateHttpUrl(value, "Web client URL");
    if (hasUserInfo(value)) {
        throw new Error("Web client URL cannot contain user info.");
    }
    const url = new URL(value);
    if (url.search !== "" || url.hash !== "") {
        throw new Error("Web client URL cannot contain a query or a fragment.");
    }
    if (!basePathPattern.test(url.pathname)) {
        throw new Error(
            "The path of the web client URL may only contain letters, digits, -, _ and /.",
        );
    }

    const segments = url.pathname.split("/").filter(Boolean);
    const baseHref = segments.length > 0 ? `/${segments.join("/")}/` : "/";
    url.pathname = baseHref;

    if (
        publicUrl !== undefined &&
        baseHref === "/" &&
        url.origin === new URL(publicUrl).origin
    ) {
        throw new Error(
            `The web client cannot share the backend's address ${url.origin}. Give it its own host or a path, for example ${url.origin}/console/.`,
        );
    }

    return {
        url: baseHref === "/" ? url.origin : url.href,
        baseHref,
        origin: url.origin,
        loopback: isLoopbackHost(url.hostname),
    };
}

function isLoopbackHost(hostname: string): boolean {
    return (
        hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        hostname === "[::1]" ||
        /^127(\.\d{1,3}){3}$/.test(hostname)
    );
}
