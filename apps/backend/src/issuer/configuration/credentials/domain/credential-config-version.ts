import { ConflictError } from "../../../../shared/domain/conflict-error.js";
import { NotFoundError } from "../../../../shared/domain/not-found-error.js";
import type { CredentialConfiguration } from "./credential-configuration.js";
import { DEFAULT_CREDENTIAL_TIME_GRANULARITY_SECONDS } from "./credential-lifetime.js";

/**
 * Fields of a credential configuration that do not make a new version: they
 * change neither what a credential carries nor how or to whom it is issued.
 * Every other field counts, so a field added later is versioned unless it is
 * listed here.
 *
 * - `id`, `tenantId`: identity.
 * - `description`: for operators only.
 * - `disabled`: stops new offers, the configuration itself is unchanged.
 * - `schemaMeta`: TS11 catalogue metadata, published to a registrar, not
 *   issued; the registrar link also updates it.
 * - `webhookEndpointId`: where the wallet unit revocation webhook goes.
 * - `version`: the version number itself.
 */
const UNVERSIONED_CREDENTIAL_CONFIG_FIELDS = [
    "id",
    "tenantId",
    "description",
    "disabled",
    "schemaMeta",
    "webhookEndpointId",
    "version",
] as const;

/** The versioned content of a credential configuration. */
export type CredentialConfigVersionContent = Record<string, unknown>;

/** One stored version of a credential configuration. */
export interface CredentialConfigVersionData {
    tenantId: string;
    credentialConfigId: string;
    version: number;
    content: CredentialConfigVersionContent;
    createdAt: Date;
}

const UNVERSIONED = new Set<string>(UNVERSIONED_CREDENTIAL_CONFIG_FIELDS);

/**
 * Values that mean the same as an unset field: the database defaults of the
 * columns, which a stored configuration carries and a document may leave
 * out, and the granularity that applies without `timeGranularity`.
 */
const DEFAULTS: Readonly<Record<string, unknown>> = {
    keyBinding: false,
    statusManagement: false,
    revokeWithWalletUnit: false,
    sdJwtTrustFormat: "x5c",
    timeGranularity: DEFAULT_CREDENTIAL_TIME_GRANULARITY_SECONDS,
};

/**
 * The versioned content of a configuration: every field except
 * {@link UNVERSIONED_CREDENTIAL_CONFIG_FIELDS}, without unset (null or
 * undefined) ones and without those at their default, so that clearing an
 * unset field or setting a default is no change.
 */
export function credentialConfigVersionContent(
    config: Partial<CredentialConfiguration>,
): CredentialConfigVersionContent {
    const content: CredentialConfigVersionContent = {};
    for (const [key, value] of Object.entries(config)) {
        if (UNVERSIONED.has(key) || value === null || value === undefined)
            continue;
        if (key in DEFAULTS && DEFAULTS[key] === value) continue;
        content[key] = value;
    }
    return content;
}

/**
 * The configuration as a save of `change` leaves it: a field the change
 * leaves undefined keeps its stored value, null clears it.
 */
export function withCredentialConfigChange<T extends object>(
    existing: T,
    change: object,
): T {
    return {
        ...existing,
        ...Object.fromEntries(
            Object.entries(change).filter(([, value]) => value !== undefined),
        ),
    } as T;
}

/** Whether the versioned content differs; key order does not count. */
export function credentialConfigVersionChanged(
    before: Partial<CredentialConfiguration>,
    after: Partial<CredentialConfiguration>,
): boolean {
    return (
        canonical(credentialConfigVersionContent(before)) !==
        canonical(credentialConfigVersionContent(after))
    );
}

/** JSON with sorted keys, without unset object members. */
function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
        return `{${Object.entries(value as Record<string, unknown>)
            .filter(([, item]) => item !== undefined && item !== null)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
            .join(",")}}`;
    }
    return JSON.stringify(value);
}

export class CredentialConfigVersionNotFound extends NotFoundError {
    constructor(
        readonly configurationId: string,
        readonly version?: number,
    ) {
        super(
            version === undefined
                ? `Credential configuration '${configurationId}' has no stored version`
                : `Version ${version} of credential configuration '${configurationId}' not found`,
        );
        this.name = "CredentialConfigVersionNotFound";
    }
}

/** A concurrent change stored the same version first. */
export class CredentialConfigVersionTaken extends ConflictError {
    constructor(
        readonly configurationId: string,
        readonly version: number,
    ) {
        super(
            `Version ${version} of credential configuration '${configurationId}' was stored by a concurrent change; retry`,
        );
        this.name = "CredentialConfigVersionTaken";
    }
}
