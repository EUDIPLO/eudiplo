import type { TenantVariableNamespaces } from "@eudiplo/config-format/secret-policy.js";
import {
    parseSecretPolicyFile,
    type VaultSourceSettings,
} from "@eudiplo/config-format/secret-policy-file.js";
import { SecretPolicy } from "../application/secret-policy.js";
import { SecretPolicyError } from "../domain/secret-errors.js";
import type { SecretSource } from "../ports/secret-source.js";
import { EnvSecretSource } from "./env-secret-source.js";
import { type VaultAuth, VaultSecretSource } from "./vault-secret-source.js";

/** Environment variables with the credentials of the Vault source. */
const SECRET_VAULT_TOKEN = "SECRET_VAULT_TOKEN";
const SECRET_VAULT_ROLE_ID = "SECRET_VAULT_ROLE_ID";
const SECRET_VAULT_SECRET_ID = "SECRET_VAULT_SECRET_ID";

export interface SecretPolicyFileInput {
    /** The file's text. */
    text: string;
    env: Readonly<Record<string, string | undefined>>;
    /** The `env` source, which reads `env` but refuses EUDIPLO's settings. */
    envSource: (env: SecretPolicyFileInput["env"]) => EnvSecretSource;
    /** The prefix of each tenant's own variables. */
    namespaces?: TenantVariableNamespaces;
}

function vaultAuth(
    auth: VaultSourceSettings["auth"],
    env: SecretPolicyFileInput["env"],
): VaultAuth {
    const required = (name: string) => {
        const value = env[name];
        if (!value)
            throw new SecretPolicyError([
                `sources.vault: set ${name} for the ${auth.method} login`,
            ]);
        return value;
    };
    return auth.method === "token"
        ? { method: "token", token: required(SECRET_VAULT_TOKEN) }
        : {
              method: "approle",
              roleId: required(SECRET_VAULT_ROLE_ID),
              secretId: required(SECRET_VAULT_SECRET_ID),
              ...(auth.mount ? { mount: auth.mount } : {}),
          };
}

/**
 * The operator's secret policy file: the sources (`env` always, `vault`
 * when `sources.vault` is set) and the grants of the instance and the
 * tenants.
 *
 * @throws SecretPolicyError naming every problem. Messages never quote the
 * file's text.
 */
export function readSecretPolicyFile(input: SecretPolicyFileInput): {
    policy: SecretPolicy<SecretSource>;
    sources: SecretSource[];
} {
    const { vault, grants } = parseSecretPolicyFile(input.text);
    const sources: SecretSource[] = [input.envSource(input.env)];
    if (vault) {
        try {
            sources.push(
                new VaultSecretSource({
                    address: vault.address,
                    auth: vaultAuth(vault.auth, input.env),
                    mounts: vault.mounts,
                    ...(vault.namespace ? { namespace: vault.namespace } : {}),
                    ...(vault.allowHttp ? { allowHttp: true } : {}),
                }),
            );
        } catch (error) {
            // parseSecretPolicyFile checked the address already; this keeps
            // the path for a constructor error all the same.
            if (error instanceof SecretPolicyError) throw error;
            throw new SecretPolicyError([
                `sources.vault.address: ${(error as Error).message}`,
            ]);
        }
    }
    return {
        policy: SecretPolicy.create(grants, sources, input.namespaces),
        sources,
    };
}
