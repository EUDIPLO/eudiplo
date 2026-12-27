import type { ConfigResourceKind } from "./config-format.js";
import { parseSecretReference, type SecretReference } from "./config-values.js";
import {
    fieldKind,
    type SecretScope,
    type SecretUse,
    secretIdentity,
} from "./secret-policy.js";

/*
 * The secret fields of configuration resources: the fields that may hold a
 * secret reference (`${env:…}`, `${vault:…}`), and how each is used (its
 * `<Kind>:<path>` field and the address its value is sent to), which the
 * secret policy's grants decide on. Shared by the backend, which checks a
 * reference before it stores or sends it, and the CLI, which checks tenant
 * folders offline.
 */

/** The kind of the fields that hold KMS provider credentials. */
export const KMS_CONFIG_KIND = "KmsConfig";

/**
 * Credential fields of a KMS configuration. The backend derives the same
 * list from its schema (`KMS_SECRET_PATHS`), and a test keeps both equal.
 */
export const KMS_CREDENTIAL_PATHS: readonly string[] = [
    "providers.*.vaultToken",
    "providers.*.secretAccessKey",
    "providers.*.pin",
    "providers.*.auth.token",
    "providers.*.auth.clientSecret",
    "providers.*.clientSecret",
    "providers.*.sad",
    "providers.*.authorizeAuthData.*.value",
];

/**
 * Settings that name where a credential is sent, by provider type and
 * credential path (relative to the provider, `*` for any array index). A
 * credential kept as `<redacted>` must keep these, and a secret reference
 * bound to origins is checked against them.
 *
 * `aws-kms` is not listed: the secret access key only signs requests to AWS
 * and is never sent ({@link kmsCredentialUse} names the region's endpoint).
 *
 * The access token obtained with an OAuth client secret goes elsewhere: see
 * {@link KMS_CREDENTIAL_TOKEN_SETTINGS}.
 */
export const KMS_CREDENTIAL_DESTINATIONS: Record<
    string,
    Record<string, string[]>
> = {
    vault: { vaultToken: ["vaultUrl"] },
    pkcs11: { pin: ["library"] },
    http: {
        "auth.token": ["baseUrl"],
        "auth.clientSecret": ["auth.tokenUrl"],
    },
    csc: {
        clientSecret: ["tokenUrl"],
        sad: ["baseUrl"],
        "authorizeAuthData.*.value": ["baseUrl"],
    },
};

/**
 * Settings that decide where the access token obtained with an OAuth client
 * secret is sent, and what it allows, by provider type and credential path
 * as in {@link KMS_CREDENTIAL_DESTINATIONS}. A stored client secret is kept
 * only while these stay the same too: whoever gets the token can sign at the
 * tenant's KMS as with the secret.
 *
 * They are no destinations, because the secret itself is not sent there: the
 * `destinations` of a secret and the grants of the secret policy are checked
 * against the token endpoint only ({@link kmsCredentialUse}).
 */
export const KMS_CREDENTIAL_TOKEN_SETTINGS: Record<
    string,
    Record<string, string[]>
> = {
    http: { "auth.clientSecret": ["baseUrl", "auth.scope"] },
    csc: { clientSecret: ["baseUrl", "scope"] },
};

/** The field of a client secret in grants of the secret policy. */
export const CLIENT_SECRET_FIELD = "Client:secret";

/** The field of the secret access key of a status list publication target. */
export const STATUS_LIST_PUBLICATION_SECRET_FIELD =
    "Tenant:statusListPublication.secretAccessKey";

/**
 * The fields of the private key of an imported key chain: the root (or only)
 * key, and the active key of an internal chain. Read once when the key chain
 * is imported; the key is then stored as before.
 */
export const KEY_CHAIN_PRIVATE_KEY_FIELDS = {
    jwk: "KeyChain:keySource.jwk.d",
    activeJwk: "KeyChain:keySource.activeJwk.d",
} as const;

/** The field of the upstream client secret of a chained authorization server. */
export const UPSTREAM_CLIENT_SECRET_FIELD =
    "IssuanceConfig:authorizationServers.*.upstream.clientSecret";

/**
 * The field of the value of a stored secret of a tenant. A reference in it
 * is read once, when the document is applied; the value is then stored
 * encrypted. It is never sent anywhere.
 */
export const SECRET_VALUE_FIELD = "Secret:source.value";

/** The kinds whose stored webhook may send a referenced API key. */
export type StoredWebhookKind = "WebhookEndpoint" | "AttributeProvider";

/** The field of the API key of a stored webhook of `kind`. */
export const storedWebhookSecretField = (kind: StoredWebhookKind) =>
    `${kind}:auth.config.value`;

/** An AWS region name, such as `eu-central-1` or `us-gov-west-1`. */
const AWS_REGION = /^[a-z]{2}(?:-[a-z0-9]+)+-\d$/;

/** A credential of a provider: its path below the provider, and its value. */
export interface KmsCredential {
    path: (string | number)[];
    value: string;
}

/** Whether `path` matches `pattern`, `*` standing for one segment. */
export function matches(pattern: string, path: (string | number)[]): boolean {
    const parts = pattern.split(".");
    return (
        parts.length === path.length &&
        parts.every((part, index) => part === "*" || part === `${path[index]}`)
    );
}

/** The value at `path` of `node`, or undefined. */
export function valueAt(node: unknown, path: (string | number)[]): unknown {
    return path.reduce<unknown>(
        (current, key) =>
            current && typeof current === "object"
                ? (current as Record<string, unknown>)[key]
                : undefined,
        node,
    );
}

/** A credential of a provider that names a secret of the tenant. */
export interface KmsSecretRefCredential {
    path: (string | number)[];
    /** The ID of the secret. */
    secretRef: string;
}

/** `{ "secretRef": "<id>" }`, the form of a field that names a secret. */
const isSecretRefValue = (
    value: unknown,
): value is { secretRef: string } =>
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { secretRef?: unknown }).secretRef === "string";

/**
 * Calls `found` for every credential field of `provider` that holds a value
 * ({@link KMS_CREDENTIAL_PATHS}), with its path below the provider.
 */
function visitKmsCredentials(
    provider: unknown,
    found: (path: (string | number)[], value: unknown) => void,
): void {
    const visit = (node: unknown, path: (string | number)[]): void => {
        if (
            path.length > 0 &&
            KMS_CREDENTIAL_PATHS.some((pattern) =>
                matches(pattern, ["providers", 0, ...path]),
            )
        ) {
            found(path, node);
            return;
        }
        if (Array.isArray(node)) {
            node.forEach((item, index) => visit(item, [...path, index]));
            return;
        }
        if (node && typeof node === "object")
            for (const [key, item] of Object.entries(node))
                visit(item, [...path, key]);
    };
    visit(provider, []);
}

/** Every credential of `provider` that holds a string ({@link KMS_CREDENTIAL_PATHS}). */
export function kmsCredentials(provider: unknown): KmsCredential[] {
    const found: KmsCredential[] = [];
    visitKmsCredentials(provider, (path, value) => {
        if (typeof value === "string") found.push({ path, value });
    });
    return found;
}

/**
 * Every credential of `provider` that names a secret of the tenant
 * (`{ "secretRef": "<id>" }`). Only a tenant's own provider may hold one.
 */
export function kmsSecretRefCredentials(
    provider: unknown,
): KmsSecretRefCredential[] {
    const found: KmsSecretRefCredential[] = [];
    visitKmsCredentials(provider, (path, value) => {
        if (isSecretRefValue(value))
            found.push({ path, secretRef: value.secretRef });
    });
    return found;
}

/**
 * The field of the credential at `path` of a provider, as `<Kind>:<path>`
 * with `*` for the provider and for every position in a list, such as
 * `KmsConfig:providers.*.vaultToken`.
 */
export const kmsCredentialField = (path: readonly (string | number)[]) =>
    `${KMS_CONFIG_KIND}:providers.*.${path
        .map((part) => (typeof part === "number" ? "*" : part))
        .join(".")}`;

/**
 * How the credential at `path` of a provider is used: by the tenant whose
 * `kms.json` holds it, or the instance for the global file, sent to the
 * address its destination setting names.
 *
 * The field names no provider: positions in lists are `*`, and a provider's
 * `id` is not part of it. A tenant chooses both for the providers it
 * writes, so neither could tie a grant to a provider; the grant is tied to
 * the kind of credential (its path) and the server it is sent to.
 */
export function kmsCredentialUse(
    scope: SecretScope,
    provider: { readonly type: string },
    path: (string | number)[],
): SecretUse {
    const destinationPath = Object.entries(
        KMS_CREDENTIAL_DESTINATIONS[provider.type] ?? {},
    ).find(([pattern]) => matches(pattern, path))?.[1]?.[0];
    const region = (provider as { region?: unknown }).region;
    const destination =
        provider.type === "aws-kms"
            ? // Only a region name: other text could make the policy see
              // another origin than the one the SDK calls.
              typeof region === "string" && AWS_REGION.test(region)
                ? `https://kms.${region}.amazonaws.com`
                : undefined
            : destinationPath
              ? valueAt(provider, destinationPath.split("."))
              : undefined;
    return {
        scope,
        field: kmsCredentialField(path),
        ...(typeof destination === "string" ? { destination } : {}),
    };
}

/** A secret field of a resource that holds a string. */
export interface SecretFieldValue {
    /** Where it is in the spec, such as `providers[0].clientSecret`. */
    path: string;
    /** The same, as keys and indexes. */
    at: (string | number)[];
    value: string;
    /** How the backend checks a reference in it before storing it. */
    use: SecretUse;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value);

/**
 * `path` as messages write it, such as `providers[0].auth.token`: indexes in
 * brackets.
 */
export const pathText = (path: readonly (string | number)[]) =>
    path
        .map((part, index) =>
            typeof part === "number"
                ? `[${part}]`
                : index === 0
                  ? part
                  : `.${part}`,
        )
        .join("");

/**
 * The secret fields of a resource's spec that hold a string, with the use
 * the backend checks when it stores the resource:
 *
 * - `KmsConfig`: the provider credentials, sent to their destination
 *   setting (`scope` is the instance for the global `kms.json`).
 * - `IssuanceConfig`: the upstream client secret of a chained authorization
 *   server, sent to its `issuer`.
 * - `WebhookEndpoint`, `AttributeProvider`: the API key, sent to `url`.
 * - `Client`: the client secret, which is never sent.
 * - `Secret`: the value of a stored secret of the tenant, read once when the
 *   document is applied and never sent.
 * - `Tenant`: the secret access key of the status list publication target,
 *   sent to its `endpoint`.
 * - `KeyChain`: the private key `d` of `keySource.jwk` and, for an internal
 *   chain, of `keySource.activeJwk`, read once at import.
 */
export function secretFieldValues(
    kind: ConfigResourceKind | undefined,
    spec: unknown,
    scope: SecretScope,
): SecretFieldValue[] {
    if (!isObject(spec)) return [];
    switch (kind) {
        case "KmsConfig": {
            const providers = Array.isArray(spec.providers)
                ? spec.providers
                : [];
            return providers.flatMap((provider, index) =>
                isObject(provider) && typeof provider.type === "string"
                    ? kmsCredentials(provider).map((credential) => ({
                          path: pathText([
                              "providers",
                              index,
                              ...credential.path,
                          ]),
                          at: ["providers", index, ...credential.path],
                          value: credential.value,
                          use: kmsCredentialUse(
                              scope,
                              provider as { type: string },
                              credential.path,
                          ),
                      }))
                    : [],
            );
        }
        case "IssuanceConfig": {
            const servers = Array.isArray(spec.authorizationServers)
                ? spec.authorizationServers
                : [];
            return servers.flatMap((server, index) => {
                if (!isObject(server) || server.type !== "chained") return [];
                const upstream = isObject(server.upstream)
                    ? server.upstream
                    : {};
                const secret = upstream.clientSecret;
                if (typeof secret !== "string" || secret === "") return [];
                return [
                    {
                        path: `authorizationServers[${index}].upstream.clientSecret`,
                        at: [
                            "authorizationServers",
                            index,
                            "upstream",
                            "clientSecret",
                        ],
                        value: secret,
                        use: {
                            scope,
                            field: UPSTREAM_CLIENT_SECRET_FIELD,
                            destination:
                                typeof upstream.issuer === "string"
                                    ? upstream.issuer
                                    : "",
                        },
                    },
                ];
            });
        }
        case "WebhookEndpoint":
        case "AttributeProvider": {
            const auth = spec.auth;
            if (!isObject(auth) || auth.type !== "apiKey") return [];
            const value = isObject(auth.config) ? auth.config.value : undefined;
            if (typeof value !== "string") return [];
            return [
                {
                    path: "auth.config.value",
                    at: ["auth", "config", "value"],
                    value,
                    use: {
                        scope,
                        field: storedWebhookSecretField(kind),
                        ...(typeof spec.url === "string"
                            ? { destination: spec.url }
                            : {}),
                    },
                },
            ];
        }
        case "Tenant": {
            const target = spec.statusListPublication;
            if (!isObject(target) || typeof target.secretAccessKey !== "string")
                return [];
            return [
                {
                    path: "statusListPublication.secretAccessKey",
                    at: ["statusListPublication", "secretAccessKey"],
                    value: target.secretAccessKey,
                    use: {
                        scope,
                        field: STATUS_LIST_PUBLICATION_SECRET_FIELD,
                        ...(typeof target.endpoint === "string"
                            ? { destination: target.endpoint }
                            : {}),
                    },
                },
            ];
        }
        case "KeyChain": {
            const source = isObject(spec.keySource) ? spec.keySource : {};
            return (["jwk", "activeJwk"] as const).flatMap((key) => {
                const jwk = source[key];
                if (!isObject(jwk) || typeof jwk.d !== "string") return [];
                return [
                    {
                        path: `keySource.${key}.d`,
                        at: ["keySource", key, "d"],
                        value: jwk.d,
                        use: { scope, field: KEY_CHAIN_PRIVATE_KEY_FIELDS[key] },
                    },
                ];
            });
        }
        case "Secret": {
            const source = spec.source;
            if (
                !isObject(source) ||
                source.type !== "stored" ||
                typeof source.value !== "string"
            )
                return [];
            return [
                {
                    path: "source.value",
                    at: ["source", "value"],
                    value: source.value,
                    use: { scope, field: SECRET_VALUE_FIELD },
                },
            ];
        }
        case "Client":
            return typeof spec.secret === "string"
                ? [
                      {
                          path: "secret",
                          at: ["secret"],
                          value: spec.secret,
                          use: { scope, field: CLIENT_SECRET_FIELD },
                      },
                  ]
                : [];
        default:
            return [];
    }
}

/** A whole value that is one `${NAME}` placeholder, with or without default. */
const WHOLE_PLACEHOLDER = /^\$\{([A-Z0-9_]+)(:[^}]*)?\}$/;

/** A placeholder in a secret field that cannot become a reference. */
export interface SecretFieldPlaceholderIssue {
    /** Where it is in the spec, such as `auth.config.value`. */
    path: string;
    /** The same, as keys and indexes. */
    at: (string | number)[];
    message: string;
}

/**
 * Reads the `${NAME}` placeholders of secret fields as secret references, so
 * that a file writes one syntax: a whole value `${NAME}` in a secret field
 * becomes `${env:NAME}`, read when it is used and never stored, while
 * `${NAME}` in any other field stays a placeholder, read once at import. A
 * secret field has no default: `${NAME:default}` there is an issue and stays
 * as it is. A value that only contains a placeholder is text, as before.
 *
 * The same holds for the credentials of a `kms.json`, the instance's
 * global one included (`scope`).
 *
 * @returns a copy of `spec` with the placeholders rewritten, or `spec`
 * itself when none was.
 */
export function secretFieldReferences(
    kind: ConfigResourceKind | undefined,
    spec: unknown,
    scope: SecretScope,
): { spec: unknown; issues: SecretFieldPlaceholderIssue[] } {
    const issues: SecretFieldPlaceholderIssue[] = [];
    let copy: unknown;
    for (const field of secretFieldValues(kind, spec, scope)) {
        const match = WHOLE_PLACEHOLDER.exec(field.value);
        if (!match) continue;
        if (match[2] !== undefined) {
            issues.push({
                path: field.path,
                at: field.at,
                message: `\${${match[1]}} in a secret field is read when it is used and has no default; set ${match[1]} instead of a default, or write the value`,
            });
            continue;
        }
        copy ??= structuredClone(spec);
        const parent = valueAt(copy, field.at.slice(0, -1)) as Record<
            string | number,
            unknown
        >;
        parent[field.at.at(-1) as string | number] = `\${env:${match[1]}}`;
    }
    return { spec: copy ?? spec, issues };
}

/** The variables `value` names, in both placeholder forms. */
export const placeholderNames = (value: string) => [
    ...new Set(
        [...value.matchAll(/\$\{([A-Z0-9_]+)[:}]/g)].map((match) => match[1]),
    ),
];

/** The secrets a credential value names: references and placeholders. */
function namedSecrets(value: string): string[] {
    const parsed = parseSecretReference(value);
    if (parsed?.ok) return [secretIdentity(parsed.reference)];
    // A placeholder, `${VAR}` or `${VAR:default}`, reads the same variable
    // as ${env:VAR}.
    return placeholderNames(value).map((name) => `env:${name}`);
}

/**
 * The secrets the provider credentials of a tenant's `kms.json` name
 * ({@link secretIdentity}), as references or placeholders: `spec` is the
 * file's spec before placeholders are resolved.
 */
export function kmsNamedSecrets(spec: unknown): Set<string> {
    const providers =
        isObject(spec) && Array.isArray(spec.providers) ? spec.providers : [];
    return new Set(
        providers.flatMap((provider) =>
            kmsCredentials(provider).flatMap(({ value }) =>
                namedSecrets(value),
            ),
        ),
    );
}

/**
 * The kind that keeps `reference` to itself in a tenant's scope: KmsConfig
 * when the tenant's `kms.json` names the secret (`named`, from
 * {@link kmsNamedSecrets}), so that a client that may write another field,
 * such as a webhook's API key, cannot get the value of a KMS credential.
 * Undefined for a use in the fields of KmsConfig itself and for the
 * instance.
 */
export function kmsReservedFor(
    named: ReadonlySet<string>,
    reference: SecretReference,
    { scope, field }: SecretUse,
): string | undefined {
    if (scope.type !== "tenant" || fieldKind(field) === KMS_CONFIG_KIND)
        return undefined;
    return named.has(secretIdentity(reference)) ? KMS_CONFIG_KIND : undefined;
}
