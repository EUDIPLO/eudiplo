import { ConflictError } from "../../../../shared/domain/conflict-error.js";
import type { SecretField } from "../../domain/secret-fields.js";

/**
 * Where the value of a tenant's secret comes from: stored encrypted in the
 * database, a variable of the backend's environment, or a key of a Vault KV
 * secret. A stored value is no part of this type: it is written, never
 * read back.
 */
export type TenantSecretSource =
    | { type: "stored" }
    | { type: "env"; name: string }
    | {
          type: "vault";
          mount: string;
          path: string;
          key: string;
          version?: number;
      };

/** What a tenant's secret says about itself, without any value. */
export interface TenantSecretSpec {
    description?: string | null;
    source: TenantSecretSource;
    /** The fields that may use it. */
    uses: SecretField[];
    /**
     * The origins its value may be sent to. A secret without them is sent
     * nowhere, unless {@link allowAnyDestination} is set.
     */
    destinations?: string[] | null;
    /**
     * Lets the value go to any address the outbound URL policy allows,
     * which whoever writes a field that names the secret then chooses.
     */
    allowAnyDestination?: boolean;
}

/** A secret a tenant defined. It never carries the value. */
export interface TenantSecret extends TenantSecretSpec {
    id: string;
    tenantId: string;
    /** When the stored value was last written; null for other sources. */
    valueUpdatedAt?: Date | null;
    /** Counts the changes; a replace names the one it read. */
    revision: number;
    createdAt: Date;
    updatedAt: Date;
}

/** The secret was changed by another request since it was read. */
export class TenantSecretChanged extends ConflictError {
    constructor(id: string) {
        super(
            `Secret '${id}' was changed by another request. Read it again and repeat the change.`,
        );
        this.name = "TenantSecretChanged";
    }
}

/**
 * The secret reference that reads `source`, or undefined for a stored
 * value. The text is checked by whoever parses it: a source with a
 * character outside the reference syntax gives no valid reference.
 */
export function sourceReference(
    source: TenantSecretSource,
): string | undefined {
    switch (source.type) {
        case "stored":
            return undefined;
        case "env":
            return `\${env:${source.name}}`;
        case "vault": {
            const version =
                source.version === undefined ? "" : `@${source.version}`;
            return `\${vault:${source.mount}/${source.path}#${source.key}${version}}`;
        }
    }
}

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

/**
 * Whether `next` lets the value go where `stored` did not: a field more, an
 * origin more, or any address where the origins were limited before.
 */
export function widens(stored: Reach, next: Reach) {
    if (next.uses.some((field) => !stored.uses.includes(field))) return true;
    if (stored.allowAnyDestination) return false;
    if (next.allowAnyDestination) return true;
    const before = stored.destinations ?? [];
    return (next.destinations ?? []).some((origin) => !before.includes(origin));
}

type Reach = Pick<
    TenantSecretSpec,
    "uses" | "destinations" | "allowAnyDestination"
>;

/** A field names a secret the tenant does not have. */
export class TenantSecretUnknown extends Error {
    constructor(readonly id: string) {
        super(`the tenant has no secret '${id}'`);
        this.name = "TenantSecretUnknown";
    }
}

/** The secret is not meant for this field or this address. */
export class TenantSecretRefused extends Error {
    constructor(
        readonly id: string,
        reason: string,
    ) {
        super(`secret '${id}' is refused: ${reason}`);
        this.name = "TenantSecretRefused";
    }
}

/**
 * Why `field` may not use the secret for a value sent to `destination`, or
 * undefined when it may: the field must be one of `uses`, and the address
 * must have one of the origins in `destinations`, unless the secret allows
 * any destination. A secret with neither is sent nowhere.
 */
export function useRefusal(
    secret: Reach,
    field: string,
    destination: string | undefined,
): string | undefined {
    if (!(secret.uses as readonly string[]).includes(field))
        return `its uses do not list ${field}`;
    if (secret.allowAnyDestination) return undefined;
    const allowed = secret.destinations ?? [];
    if (allowed.length === 0)
        return "it lists no destinations and does not allow any destination";
    let origin: string | undefined;
    try {
        origin = destination ? new URL(destination).origin : undefined;
    } catch {
        origin = undefined;
    }
    if (origin !== undefined && allowed.includes(origin)) return undefined;
    return `it may be sent only to ${allowed.join(", ")}${origin ? `, not to ${origin}` : ""}`;
}

/** The secret is named by resources of the tenant and cannot be deleted. */
export class TenantSecretInUse extends ConflictError {
    constructor(id: string, usedBy: readonly string[]) {
        super(
            `Secret '${id}' is used by ${usedBy.join(", ")}. Change these first, then delete the secret.`,
        );
        this.name = "TenantSecretInUse";
    }
}
