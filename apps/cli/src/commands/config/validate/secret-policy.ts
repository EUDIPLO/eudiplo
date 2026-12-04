import { parseSecretReference } from "@eudiplo/config-format/config-values.js";
import {
    kmsReservedFor,
    type SecretFieldValue,
} from "@eudiplo/config-format/secret-fields.js";
import type { TenantVariableNamespaces } from "@eudiplo/config-format/secret-policy.js";
import {
    SecretPolicy,
    SecretPolicyError,
} from "@eudiplo/config-format/secret-policy.js";
import { parseSecretPolicyFile } from "@eudiplo/config-format/secret-policy-file.js";
import {
    EnvSecretRules,
    VaultSecretRules,
} from "@eudiplo/config-format/secret-sources.js";
import { CLOUD_CREDENTIAL_VARIABLES } from "@eudiplo/config-format/tenant-placeholders.js";
import type { ValidationIssue } from "./types.js";

export const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value);

/** The spec of a document, or a bare file as it is. */
export const specOf = (value: unknown): unknown =>
    isObject(value) && "$schema" in value && "spec" in value
        ? value.spec
        : value;

/** A secret policy file as the CLI checks tenant folders against it. */
export interface CliSecretPolicy {
    /** The grants, with the rules of the sources the file configures. */
    policy: SecretPolicy;
}

/**
 * Reads a secret policy file as the backend does at startup: its structure,
 * its sources and its grants, with the rules the backend applies
 * (`@eudiplo/config-format/secret-policy.js`). The CLI does not know the
 * settings of EUDIPLO itself, so it cannot refuse an `env` grant or
 * reference that names one; the backend does. It also needs no Vault
 * credentials.
 *
 * @param namespaces the prefix of each tenant's variables; the CLI knows
 * the tenant folders it checks (TenantVariableNamespaceRegistry), so that two
 * folders whose IDs map to one prefix get none, as on the backend
 * @throws Error naming every problem of the file, never its text
 */
export function readSecretPolicy(
    text: string,
    namespaces?: TenantVariableNamespaces,
): CliSecretPolicy {
    try {
        const { vault, grants } = parseSecretPolicyFile(text);
        const sources = [
            new EnvSecretRules(new Map(), CLOUD_CREDENTIAL_VARIABLES),
            ...(vault ? [new VaultSecretRules(vault.mounts)] : []),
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
    field: SecretFieldValue;
}

/**
 * The secret references in `fields` that the backend refuses when it
 * stores the resources, with its reasons: malformed references, and those
 * the policy does not grant to the field's scope. `kmsSecrets` are the
 * secrets the tenant's `kms.json` names, which no other field of the
 * tenant may name. A literal value is not checked. Messages name the
 * reference only when it is well-formed, never a value.
 */
export function secretReferenceIssues(
    fields: readonly FileSecretField[],
    policy: SecretPolicy,
    kmsSecrets: ReadonlySet<string>,
): ValidationIssue[] {
    const reservations = {
        reservedFor: kmsReservedFor.bind(undefined, kmsSecrets),
    };
    return fields.flatMap(({ file, field }) => {
        const parsed = parseSecretReference(field.value);
        if (!parsed) return [];
        if (!parsed.ok)
            return [
                {
                    file,
                    path: field.path,
                    message: `a malformed ${parsed.source} reference: ${parsed.message}`,
                },
            ];
        const reason = policy.refusal(
            parsed.reference,
            field.use,
            reservations,
        );
        return reason
            ? [
                  {
                      file,
                      path: field.path,
                      message: `${parsed.reference.reference} is refused: ${reason}`,
                  },
              ]
            : [];
    });
}
