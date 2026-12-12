/** Reading and writing claim values by object path, for the claim source rules. */

export type ClaimPath = readonly string[];

/** Stable key of a claim path. */
export function claimPathKey(path: ClaimPath): string {
    return JSON.stringify(path);
}

/** Dotted path, for evidence and messages. */
export function dottedClaimPath(path: ClaimPath): string {
    return path.join(".");
}

const FORBIDDEN = new Set(["__proto__", "prototype", "constructor"]);

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value at `path`, own properties only; undefined when absent. */
export function readClaim(root: unknown, path: ClaimPath): unknown {
    let current: unknown = root;
    for (const segment of path) {
        if (!isRecord(current) || !Object.hasOwn(current, segment))
            return undefined;
        current = current[segment];
    }
    return current;
}

/** Sets the value at `path`, creating objects on the way. */
export function writeClaim(
    target: Record<string, unknown>,
    path: ClaimPath,
    value: unknown,
): void {
    let current = target;
    path.forEach((segment, index) => {
        if (FORBIDDEN.has(segment))
            throw new Error(`claim path segment "${segment}" is not allowed`);
        if (index === path.length - 1) {
            current[segment] = value;
            return;
        }
        const next = Object.hasOwn(current, segment)
            ? current[segment]
            : undefined;
        if (!isRecord(next)) current[segment] = {};
        current = current[segment] as Record<string, unknown>;
    });
}

/** Removes the value at `path`, if any. */
export function removeClaim(
    target: Record<string, unknown>,
    path: ClaimPath,
): void {
    const parent = readClaim(target, path.slice(0, -1));
    const last = path.at(-1);
    if (isRecord(parent) && last !== undefined && Object.hasOwn(parent, last))
        delete parent[last];
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
    return isRecord(value);
}
