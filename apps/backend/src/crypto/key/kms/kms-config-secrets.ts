import { isSecretRef } from "../../../platform/secrets/domain/secret-field-value.js";
import {
    KMS_SECRET_PATHS,
    type KmsConfig,
} from "../schemas/kms-config.schema.js";
import {
    KMS_CREDENTIAL_DESTINATIONS,
    kmsCredentialField,
    kmsCredentialFurtherDestinations,
    kmsCredentials,
    kmsSecretRefCredentials,
    matches,
    valueAt,
} from "./kms-credential-references.js";
import { HOLDS_ENV_PLACEHOLDER } from "./kms-tenant-restrictions.js";

/**
 * Value returned instead of a credential. Sent back in an update, it keeps
 * the stored credential of the same provider.
 */
export const KMS_REDACTED_SECRET = "<redacted>";

const ENV_PLACEHOLDER = /^\$\{[A-Z0-9_]+\}$/;

/** A redacted credential was sent for a provider that has no stored value. */
export class KmsSecretNotStoredError extends Error {
    constructor(path: string) {
        super(
            `${path} is '${KMS_REDACTED_SECRET}' but the tenant KMS configuration stores no value for it; send the credential`,
        );
        this.name = "KmsSecretNotStoredError";
    }
}

/** A redacted credential was sent for a provider whose destination changes. */
export class KmsSecretDestinationChangedError extends Error {
    constructor(path: string, destination: string) {
        super(
            `${path} is '${KMS_REDACTED_SECRET}' but ${destination} changes; send the credential again, a stored credential is not sent to a new address`,
        );
        this.name = "KmsSecretDestinationChangedError";
    }
}

/** An update holds a `${VAR}` placeholder the API does not accept. */
export class KmsPlaceholderRefusedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "KmsPlaceholderRefusedError";
    }
}

/**
 * The first setting that names where the credentials of `provider` are sent
 * ({@link KMS_CREDENTIAL_DESTINATIONS}, every one of its type) and differs
 * from the stored provider's, or undefined when all are the same.
 */
function changedDestination(
    provider: { type: string },
    storedProvider: unknown,
): string | undefined {
    const destinations = new Set(
        Object.values(KMS_CREDENTIAL_DESTINATIONS[provider.type] ?? {}).flat(),
    );
    for (const destination of destinations) {
        const destinationPath = destination.split(".");
        if (
            valueAt(provider, destinationPath) !==
            valueAt(storedProvider, destinationPath)
        )
            return destination;
    }
    return undefined;
}

/**
 * How `value` at `fieldPath` of `provider` differs from what the stored
 * configuration holds: `"new"` when the stored provider with the same `id`
 * has another `type` or another value there, the setting that changed when
 * it holds the value but the provider's credentials would go to another
 * address ({@link changedDestination}), and undefined when it is kept as
 * stored.
 */
function notKeptAsStored(
    provider: { type: string },
    storedProvider: { type: string } | undefined,
    fieldPath: (string | number)[],
    value: string,
): "new" | { destination: string } | undefined {
    if (
        storedProvider?.type !== provider.type ||
        valueAt(storedProvider, fieldPath) !== value
    )
        return "new";
    const destination = changedDestination(provider, storedProvider);
    return destination === undefined ? undefined : { destination };
}

function isSecretPath(path: (string | number)[]): boolean {
    return KMS_SECRET_PATHS.some((pattern) => matches(pattern, path));
}

/** Replace the value of every credential field of `value` using `replace`. */
function mapSecrets(
    value: unknown,
    replace: (secret: unknown, path: (string | number)[]) => unknown,
    path: (string | number)[] = [],
): unknown {
    if (Array.isArray(value)) {
        return value.map((item, index) =>
            mapSecrets(item, replace, [...path, index]),
        );
    }
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
        Object.entries(value).map(([key, item]) => {
            const itemPath = [...path, key];
            return [
                key,
                isSecretPath(itemPath) && item !== undefined
                    ? replace(item, itemPath)
                    : mapSecrets(item, replace, itemPath),
            ];
        }),
    );
}

/**
 * Redact the credentials of a KMS configuration for an API response. A
 * credential that names a secret of the tenant (`{ "secretRef": … }`) is
 * kept: it holds the secret's ID, not its value.
 *
 * @param keepEnvPlaceholders keep `${ENV_VAR}` placeholders, which name a
 * secret without containing it. Only use it for the stored, unresolved
 * configuration.
 */
export function redactKmsConfig(
    config: KmsConfig,
    {
        keepEnvPlaceholders,
        shown = () => false,
    }: {
        keepEnvPlaceholders: boolean;
        /** True for a secret reference, which is no secret and kept. */
        shown?: (value: string) => boolean;
    },
): KmsConfig {
    return mapSecrets(config, (secret) =>
        isSecretRef(secret) ||
        (typeof secret === "string" &&
            ((keepEnvPlaceholders && ENV_PLACEHOLDER.test(secret)) ||
                shown(secret)))
            ? secret
            : KMS_REDACTED_SECRET,
    ) as KmsConfig;
}

/**
 * Replace {@link KMS_REDACTED_SECRET} in an updated configuration with the
 * stored credential at the same place of the provider with the same `id`
 * and `type`.
 *
 * @throws KmsSecretNotStoredError when there is no stored credential.
 * @throws KmsSecretDestinationChangedError when the setting that names where
 * the credential is sent changes ({@link KMS_CREDENTIAL_DESTINATIONS}). A
 * stored credential that names a secret of the tenant is kept regardless:
 * the secret's `destinations` decide where it may go.
 */
export function restoreKmsSecrets(
    update: KmsConfig,
    stored: KmsConfig | null,
): KmsConfig {
    const storedProviders = new Map(
        (stored?.providers ?? []).map((provider) => [provider.id, provider]),
    );
    return mapSecrets(update, (secret, path) => {
        if (secret !== KMS_REDACTED_SECRET) return secret;
        // path = ["providers", <index>, ...field path]
        const provider = update.providers[path[1] as number];
        const storedProvider = storedProviders.get(provider.id);
        const fieldPath = path.slice(2);
        const label = `providers[${path[1]}] ('${provider.id}').${fieldPath.join(".")}`;
        const storedSecret =
            storedProvider?.type === provider.type
                ? valueAt(storedProvider, fieldPath)
                : undefined;
        if (
            storedSecret === undefined ||
            storedSecret === KMS_REDACTED_SECRET
        ) {
            throw new KmsSecretNotStoredError(label);
        }
        // A named secret holds no value here: its destinations are checked
        // when the configuration is stored, wherever it is sent.
        if (isSecretRef(storedSecret)) return storedSecret;
        const destinations = Object.entries(
            KMS_CREDENTIAL_DESTINATIONS[provider.type] ?? {},
        ).find(([pattern]) => matches(pattern, fieldPath))?.[1];
        for (const destination of destinations ?? []) {
            const destinationPath = destination.split(".");
            if (
                valueAt(provider, destinationPath) !==
                valueAt(storedProvider, destinationPath)
            ) {
                throw new KmsSecretDestinationChangedError(label, destination);
            }
        }
        return storedSecret;
    }) as KmsConfig;
}

/**
 * Refuse the `${VAR}` placeholders an update of the tenant configuration
 * brings in, anywhere in a value. A placeholder makes the backend read a
 * variable of its own environment, so only the operator, who writes the
 * tenant's `kms.json` as a file, decides which ones a tenant uses.
 *
 * A value the stored configuration already holds at the same place of the
 * provider with the same `id` and `type` is kept, as long as every setting
 * that names where the provider's credentials are sent
 * ({@link KMS_CREDENTIAL_DESTINATIONS}) stays the same.
 *
 * @throws KmsPlaceholderRefusedError
 */
export function assertNoNewKmsPlaceholders(
    update: KmsConfig,
    stored: KmsConfig | null,
): void {
    const storedProviders = new Map(
        (stored?.providers ?? []).map((provider) => [provider.id, provider]),
    );
    const refuse = (label: string): never => {
        throw new KmsPlaceholderRefusedError(
            `${label} holds a \${VAR} placeholder. The API does not accept placeholders in a tenant KMS configuration; send the value, or have the operator write the placeholder to the tenant's kms.json`,
        );
    };
    const visit = (value: unknown, path: (string | number)[]): void => {
        if (Array.isArray(value)) {
            value.forEach((item, index) => visit(item, [...path, index]));
            return;
        }
        if (value && typeof value === "object") {
            for (const [key, item] of Object.entries(value)) {
                visit(item, [...path, key]);
            }
            return;
        }
        if (typeof value !== "string" || !HOLDS_ENV_PLACEHOLDER.test(value)) {
            return;
        }
        if (path[0] !== "providers" || typeof path[1] !== "number") {
            if (valueAt(stored, path) !== value) refuse(path.join("."));
            return;
        }
        // path = ["providers", <index>, ...field path]
        const provider = update.providers[path[1]];
        const storedProvider = storedProviders.get(provider.id);
        const fieldPath = path.slice(2);
        const label = `providers[${path[1]}] ('${provider.id}').${fieldPath.join(".")}`;
        const change = notKeptAsStored(
            provider,
            storedProvider,
            fieldPath,
            value,
        );
        if (change === "new") return refuse(label);
        if (change) {
            throw new KmsPlaceholderRefusedError(
                `${label} keeps a stored \${VAR} placeholder but ${change.destination} changes; send the value, a stored placeholder is not sent to a new address`,
            );
        }
    };
    visit(update, []);
}

/** A credential that names a secret, and an address its token would go to. */
export interface KmsTokenDestination {
    /** The `id` of the provider. */
    providerId: string;
    /** The credential, for messages. */
    label: string;
    path: (string | number)[];
    /** The credential as written: a string or `{ "secretRef": … }`. */
    credential: string | { secretRef: string };
    /** The setting of the provider that names the address. */
    setting: string;
}

/** The ID of the secret `value` names, or `value` itself. */
const namedBy = (value: unknown) =>
    isSecretRef(value) ? `secretRef:${value.secretRef}` : value;

/**
 * The addresses that would receive what a provider obtains with a
 * credential of `update`, for the credentials an update brings in or sends
 * to another address ({@link kmsCredentialFurtherDestinations}): the access
 * token of an OAuth client secret goes to the provider's `baseUrl`. The
 * caller checks each against the policy and the secret's `destinations`,
 * as it does for the address the credential itself is sent to.
 *
 * A credential the stored configuration holds at the same place of the
 * provider with the same `id` and `type` is left out while every address of
 * the provider stays the same ({@link changedDestination}): it was stored
 * before these addresses were checked, and keeping it sends nothing
 * anywhere new.
 */
export function newKmsTokenDestinations(
    update: Pick<KmsConfig, "providers">,
    stored: Pick<KmsConfig, "providers"> | null,
): KmsTokenDestination[] {
    const storedProviders = new Map(
        (stored?.providers ?? []).map((provider) => [provider.id, provider]),
    );
    return update.providers.flatMap((provider, index) => {
        const storedProvider = storedProviders.get(provider.id);
        const credentials = [
            ...kmsCredentials(provider).map(({ path, value }) => ({
                path,
                credential: value as string | { secretRef: string },
            })),
            ...kmsSecretRefCredentials(provider).map(({ path, secretRef }) => ({
                path,
                credential: { secretRef },
            })),
        ];
        return credentials.flatMap(({ path, credential }) => {
            const kept =
                storedProvider?.type === provider.type &&
                namedBy(valueAt(storedProvider, path)) ===
                    namedBy(credential) &&
                changedDestination(provider, storedProvider) === undefined;
            return kept
                ? []
                : kmsCredentialFurtherDestinations(provider, path).map(
                      (setting) => ({
                          providerId: provider.id,
                          label: `providers[${index}] ('${provider.id}').${path.join(".")}`,
                          path,
                          credential,
                          setting,
                      }),
                  );
        });
    });
}

/**
 * Why an update of the tenant configuration may not bring one of the
 * tenant's own secret references (`${env:EUDIPLO_<TENANT>__…}`,
 * `${vault:<mount>/eudiplo/<tenant>/…}`) into a provider credential, or
 * undefined when it brings none in. For a writer that does not manage the
 * tenant's secrets (`secrets:manage`).
 *
 * A provider of the tenant's own sends its credential to an address the same
 * configuration names, so whoever writes the configuration could otherwise
 * name any secret among the tenant's own references, such as the variable a
 * client's secret is read from, and have its value sent to a server of its
 * choice. Where such a value may go is decided by `secrets:manage`: the
 * writer names a secret of the tenant (`{ "secretRef": … }`), whose `uses`
 * and `destinations` a client with that role set.
 *
 * A reference the stored configuration already holds at the same place of
 * the provider with the same `id` and `type` is kept, as long as every
 * setting that names where the provider's credentials are sent
 * ({@link KMS_CREDENTIAL_DESTINATIONS}) stays the same.
 *
 * @param isOwn whether a credential is one of the tenant's own references
 */
export function newKmsOwnReferenceRefusal(
    update: Pick<KmsConfig, "providers">,
    stored: Pick<KmsConfig, "providers"> | null,
    isOwn: (value: string) => boolean,
): string | undefined {
    const storedProviders = new Map(
        (stored?.providers ?? []).map((provider) => [provider.id, provider]),
    );
    for (const [index, provider] of update.providers.entries()) {
        // A provider of another shape is refused by the schema.
        if (!provider || typeof provider !== "object") continue;
        for (const { path, value } of kmsCredentials(provider)) {
            if (!isOwn(value)) continue;
            const label = `providers[${index}] ('${provider.id}').${path.join(".")}`;
            const change = notKeptAsStored(
                provider,
                storedProviders.get(provider.id),
                path,
                value,
            );
            if (change === "new")
                return `${label} names one of the tenant's own secret references, which only a caller with the secrets:manage role brings into a KMS provider credential. Name a secret of the tenant that lists ${kmsCredentialField(path)} in its uses and the origin of the address the credential is sent to in its destinations ({ "secretRef": "<id>" }), or send the request with a client that has secrets:manage`;
            if (change)
                return `${label} keeps a stored secret reference but ${change.destination} changes; only a caller with the secrets:manage role sends a secret reference of the tenant to a new address`;
        }
    }
    return undefined;
}
