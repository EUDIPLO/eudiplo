import { parseSecretReference } from "@eudiplo/config-format/config-values.js";
import {
    kmsReservedFor,
    type SecretFieldValue,
} from "@eudiplo/config-format/secret-fields.js";
import type { TenantVariableNamespaces } from "@eudiplo/config-format/secret-policy.js";
import {
    SecretPolicy,
    SecretPolicyError,
    secretIdentity,
    secretSourceRefusal,
} from "@eudiplo/config-format/secret-policy.js";
import { parseSecretPolicyFile } from "@eudiplo/config-format/secret-policy-file.js";
import {
    EnvSecretRules,
    parseVaultMounts,
    VaultSecretRules,
} from "@eudiplo/config-format/secret-sources.js";
import type { ValidationIssue } from "./types.js";

/** A secret policy file as the CLI checks tenant folders against it. */
export interface CliSecretPolicy {
    /** The grants, with the rules of the sources the file configures. */
    policy: SecretPolicy;
}

/**
 * Reads a secret policy file as the backend does at startup: its bound
 * grants over the instance's sources, with the rules the backend applies
 * (`@eudiplo/config-format/secret-policy.js`). The CLI does not know the
 * settings of EUDIPLO itself, so it cannot refuse a reference that names
 * one; the backend does. It needs no Vault credentials: the KV mounts come
 * from SECRET_VAULT_MOUNTS of `env`, as the backend's do, and without them
 * every Vault reference is refused, as on a backend without Vault.
 *
 * @param namespaces the prefix of each tenant's variables; the CLI knows
 * the tenant folders it checks (TenantVariableNamespaceRegistry), so that two
 * folders whose IDs map to one prefix get none, as on the backend
 * @throws Error naming every problem of the file or of SECRET_VAULT_MOUNTS,
 * never the file's text
 */
export function readSecretPolicy(
    text: string,
    namespaces?: TenantVariableNamespaces,
    env: Readonly<Record<string, string | undefined>> = {},
): CliSecretPolicy {
    try {
        const { grants } = parseSecretPolicyFile(text);
        let mounts: ReturnType<typeof parseVaultMounts> | undefined;
        if (env.SECRET_VAULT_MOUNTS) {
            try {
                mounts = parseVaultMounts(env.SECRET_VAULT_MOUNTS);
            } catch (error) {
                throw new Error(
                    `SECRET_VAULT_MOUNTS: ${(error as Error).message}`,
                );
            }
        }
        const sources = [
            new EnvSecretRules(new Map()),
            ...(mounts ? [new VaultSecretRules(mounts)] : []),
        ];
        return { policy: SecretPolicy.create(grants, sources, namespaces) };
    } catch (error) {
        if (error instanceof SecretPolicyError)
            throw new Error(error.issues.join("; "));
        throw error;
    }
}

/** A secret field of a file, for {@link secretReferenceIssues}. */
export interface FileSecretField {
    file: string;
    /** JSON pointer of the field from the root of the file. */
    path: string;
    field: SecretFieldValue;
}

/**
 * The secret references in `fields` that the backend refuses when it
 * stores the resources, with its reasons: malformed references, and those
 * the policy does not grant to the field's scope. `kmsSecrets` are the
 * secrets the tenant's `kms.json` names, which no other field of the
 * tenant may name. `secretSources` maps the identity of each source a
 * secret document of the folder reads (`secretIdentity`) to the secret's
 * ID: a field can use that source only by naming the secret. A literal
 * value is not checked. Messages name the reference only when it is
 * well-formed, never a value.
 */
export function secretReferenceIssues(
    fields: readonly FileSecretField[],
    policy: SecretPolicy,
    kmsSecrets: ReadonlySet<string>,
    secretSources: ReadonlyMap<string, string> = new Map(),
): ValidationIssue[] {
    const reservations = {
        reservedFor: kmsReservedFor.bind(undefined, kmsSecrets),
    };
    return fields.flatMap(({ file, path, field }) => {
        const parsed = parseSecretReference(field.value);
        if (!parsed) return [];
        if (!parsed.ok)
            return [
                {
                    file,
                    path,
                    message: `a malformed ${parsed.source} reference: ${parsed.message}`,
                },
            ];
        const owner =
            field.use.scope.type === "tenant"
                ? secretSources.get(secretIdentity(parsed.reference))
                : undefined;
        const reason =
            policy.refusal(parsed.reference, field.use, reservations) ??
            (owner === undefined ? undefined : secretSourceRefusal(owner));
        return reason
            ? [
                  {
                      file,
                      path,
                      message: `${parsed.reference.reference} is refused: ${reason}`,
                  },
              ]
            : [];
    });
}
