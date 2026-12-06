/*
 * The `destinations` of a tenant's secret: the origins its value may be sent
 * to. Shared by the backend, which refuses a secret with an entry that is no
 * origin, and the CLI, which checks secret documents of a tenant folder
 * offline.
 */

/**
 * The origin `text` names, as `URL` writes it (lowercase host, no default
 * port), or undefined when it names more than an origin: a path, a query,
 * a fragment or credentials.
 */
function originOf(text: string): string | undefined {
    let url: URL;
    try {
        url = new URL(text);
    } catch {
        return undefined;
    }
    const onlyOrigin =
        (url.protocol === "https:" || url.protocol === "http:") &&
        url.pathname === "/" &&
        url.username === "" &&
        url.password === "" &&
        // Also an empty query or fragment, which URL reads as none.
        !/[?#]/.test(text);
    return onlyOrigin ? url.origin : undefined;
}

/**
 * `destinations` as origins without duplicates, or the entries that are no
 * origin (scheme, host and port only, `http` or `https`).
 */
export function readDestinations(
    destinations: readonly string[],
): { origins: string[] } | { invalid: string[] } {
    const origins = new Set<string>();
    const invalid: string[] = [];
    for (const destination of destinations) {
        const origin = originOf(destination);
        if (origin === undefined) invalid.push(destination);
        else origins.add(origin);
    }
    return invalid.length > 0 ? { invalid } : { origins: [...origins] };
}

/** Why the entries `invalid` of `destinations` are refused. */
export function invalidDestinationsMessage(invalid: readonly string[]): string {
    return `${invalid.map((entry) => `'${entry}'`).join(", ")} is no origin; write scheme, host and port only, for example https://crm.example`;
}
