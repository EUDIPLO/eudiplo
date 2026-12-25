/*
 * The KMS credential fields and how each is used, shared with the CLI,
 * which checks the secret references of tenant folders offline.
 */
export {
    KMS_CONFIG_KIND,
    KMS_CREDENTIAL_DESTINATIONS,
    kmsCredentialField,
    kmsCredentialFurtherDestinations,
    kmsCredentials,
    kmsCredentialUse,
    kmsSecretRefCredentials,
    matches,
    valueAt,
} from "@eudiplo/config-format/secret-fields.js";

import { kmsSecretRefCredentials as secretRefCredentials } from "@eudiplo/config-format/secret-fields.js";

/** `T` with every `{ "secretRef": … }` alternative removed. */
export type WithoutSecretRefs<T> = T extends { secretRef: string }
    ? never
    : T extends readonly (infer U)[]
      ? WithoutSecretRefs<U>[]
      : T extends object
        ? { [K in keyof T]: WithoutSecretRefs<T[K]> }
        : T;

/**
 * `provider` as an adapter takes it: every credential that named a secret
 * of the tenant was replaced by its value (ReferencedKmsAdapter).
 *
 * @throws Error when a credential still names a secret, which would
 * otherwise be sent as `[object Object]`
 */
export function withoutSecretRefs<T>(provider: T): WithoutSecretRefs<T> {
    const left = secretRefCredentials(provider);
    if (left.length > 0)
        throw new Error(
            `KMS provider credential ${left[0].path.join(".")} still names a secret`,
        );
    return provider as WithoutSecretRefs<T>;
}

/** `provider` with the credential at `path` replaced by `value`. */
export function withCredential<T>(
    provider: T,
    path: (string | number)[],
    value: string,
): T {
    const [key, ...rest] = path;
    if (key === undefined) return value as T;
    if (Array.isArray(provider)) {
        return provider.map((item, index) =>
            index === key ? withCredential(item, rest, value) : item,
        ) as T;
    }
    const node = (provider ?? {}) as Record<string, unknown>;
    return {
        ...node,
        [key]: withCredential(node[key as string], rest, value),
    } as T;
}
