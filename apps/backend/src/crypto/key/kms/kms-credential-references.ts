/*
 * The KMS credential fields and how each is used, shared with the CLI,
 * which checks the secret references of tenant folders offline.
 */
export {
    KMS_CONFIG_KIND,
    KMS_CREDENTIAL_DESTINATIONS,
    type KmsCredential,
    kmsCredentials,
    kmsCredentialUse,
    matches,
    valueAt,
} from "@eudiplo/config-format/secret-fields.js";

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
