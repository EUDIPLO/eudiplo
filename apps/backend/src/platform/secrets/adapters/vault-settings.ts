import { parseVaultMounts } from "@eudiplo/config-format/secret-sources.js";
import { VaultSettingsError } from "../domain/secret-errors.js";
import { type VaultAuth, VaultSecretSource } from "./vault-secret-source.js";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The Vault source of the instance, from the SECRET_VAULT_* settings, or
 * undefined without SECRET_VAULT_ADDRESS.
 *
 * @throws VaultSettingsError naming every setting that is missing or invalid
 */
export function vaultSourceFromEnv(env: Env): VaultSecretSource | undefined {
    const address = env.SECRET_VAULT_ADDRESS;
    if (!address) return undefined;
    const issues: string[] = [];
    const required = (name: string) => {
        const value = env[name];
        if (!value) issues.push(`set ${name}`);
        return value ?? "";
    };
    let mounts: ReturnType<typeof parseVaultMounts> = {};
    try {
        mounts = parseVaultMounts(env.SECRET_VAULT_MOUNTS ?? "");
    } catch (error) {
        issues.push(`SECRET_VAULT_MOUNTS: ${(error as Error).message}`);
    }
    const method = env.SECRET_VAULT_AUTH || "token";
    let auth: VaultAuth | undefined;
    if (method === "token") {
        auth = { method: "token", token: required("SECRET_VAULT_TOKEN") };
    } else if (method === "approle") {
        auth = {
            method: "approle",
            roleId: required("SECRET_VAULT_ROLE_ID"),
            secretId: required("SECRET_VAULT_SECRET_ID"),
            ...(env.SECRET_VAULT_APPROLE_MOUNT
                ? { mount: env.SECRET_VAULT_APPROLE_MOUNT }
                : {}),
        };
    } else {
        issues.push("SECRET_VAULT_AUTH: use token or approle");
    }
    if (issues.length > 0 || !auth)
        throw new VaultSettingsError(issues.map((issue) => `Vault: ${issue}`));
    try {
        return new VaultSecretSource({
            address,
            auth,
            mounts,
            ...(env.SECRET_VAULT_NAMESPACE
                ? { namespace: env.SECRET_VAULT_NAMESPACE }
                : {}),
            // As the settings schema reads a boolean.
            ...(/^true$/i.test(env.SECRET_VAULT_ALLOW_HTTP ?? "")
                ? { allowHttp: true }
                : {}),
        });
    } catch (error) {
        throw new VaultSettingsError([
            `SECRET_VAULT_ADDRESS: ${(error as Error).message}`,
        ]);
    }
}
