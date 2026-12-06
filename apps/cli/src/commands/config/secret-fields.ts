import {
    acceptsBareConfigFile,
    type ConfigResourceKind,
    isConfigDocument,
} from "@eudiplo/config-format/config-format.js";
import {
    type SecretFieldPlaceholderIssue,
    secretFieldReferences,
} from "@eudiplo/config-format/secret-fields.js";
import type { SecretScope } from "@eudiplo/config-format/secret-policy.js";

/*
 * How the CLI reads the secret fields of a file, shared by `config
 * validate`, `config secret-policy suggest` and the bundles of `config
 * plan` and `config import`.
 */

export const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value);

/** The spec of a document, or a bare file as it is. */
export const specOf = (value: unknown): unknown =>
    isObject(value) && "$schema" in value && "spec" in value
        ? value.spec
        : value;

/**
 * A file's payload with each whole `${NAME}` in a secret field read as the
 * secret reference `${env:NAME}`, as the backend reads it: in the spec of a
 * document, and in a bare `kms.json`, whose credentials are secret fields
 * too. Such a reference is read when it is used, so it is neither filled in
 * from the environment nor reported as an unresolved placeholder.
 *
 * @returns the payload, rewritten, and the secret fields with a default,
 * which a reference does not have (paths relative to the spec)
 */
export function readSecretFieldPlaceholders(
    kind: ConfigResourceKind | undefined,
    payload: unknown,
    scope: SecretScope,
): { payload: unknown; issues: SecretFieldPlaceholderIssue[] } {
    if (isConfigDocument(payload)) {
        const read = secretFieldReferences(kind, payload.spec, scope);
        return {
            payload:
                read.spec === payload.spec
                    ? payload
                    : { ...payload, spec: read.spec },
            issues: read.issues,
        };
    }
    if (kind && acceptsBareConfigFile(kind) && isObject(payload)) {
        const read = secretFieldReferences(kind, payload, scope);
        return { payload: read.spec, issues: read.issues };
    }
    return { payload, issues: [] };
}

/**
 * The JSON pointer of the value at `at` of a file's spec, from the root of
 * the file (`/spec/auth/config/value` in a document, `/providers/0/pin` in
 * a bare `kms.json`), as every issue of the CLI writes its path.
 */
export function filePointer(
    payload: unknown,
    at: readonly (string | number)[],
): string {
    return [...(isConfigDocument(payload) ? ["spec"] : []), ...at]
        .map(
            (segment) =>
                `/${String(segment).replaceAll("~", "~0").replaceAll("/", "~1")}`,
        )
        .join("");
}
