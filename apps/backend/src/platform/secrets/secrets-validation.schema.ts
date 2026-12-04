import Joi from "joi";

/**
 * Settings of secret references (`${env:…}`, `${vault:…}`) in the secret
 * fields. Each tenant names its own variables, EUDIPLO_<TENANT>__…, and its
 * own Vault secrets below <mount>/eudiplo/<tenant>/; the optional policy
 * file secret-policy.json in CONFIG_FOLDER adds bound grants
 * (secrets.module.ts).
 */
export const SECRETS_VALIDATION_SCHEMA = Joi.object({
    SECRET_VAULT_ADDRESS: Joi.string()
        .optional()
        .allow("")
        .description(
            "Address of the HashiCorp Vault server that `${vault:…}` references read from, such as https://vault.example:8200. Without it, Vault references are refused. Must use https: unless it is a loopback address or SECRET_VAULT_ALLOW_HTTP is true.",
        )
        .meta({ group: "secrets", order: 10 }),
    SECRET_VAULT_MOUNTS: Joi.string()
        .optional()
        .allow("")
        .description(
            "The KV mounts references may name, as <mount>:<version> separated by commas, such as kv:2,legacy:1. Required with SECRET_VAULT_ADDRESS. Each tenant may read the secrets below <mount>/eudiplo/<tenant>/ of every listed mount; the instance's global files may read every key of them outside <mount>/eudiplo/.",
        )
        .meta({ group: "secrets", order: 11 }),
    SECRET_VAULT_AUTH: Joi.string()
        .valid("token", "approle")
        .default("token")
        .description(
            "How EUDIPLO logs in to Vault: token (SECRET_VAULT_TOKEN) or approle (SECRET_VAULT_ROLE_ID and SECRET_VAULT_SECRET_ID).",
        )
        .meta({ group: "secrets", order: 12 }),
    SECRET_VAULT_APPROLE_MOUNT: Joi.string()
        .optional()
        .allow("")
        .description(
            "Mount of the AppRole auth method, with SECRET_VAULT_AUTH=approle. Defaults to approle.",
        )
        .meta({ group: "secrets", order: 13 }),
    SECRET_VAULT_NAMESPACE: Joi.string()
        .optional()
        .allow("")
        .description("Vault Enterprise namespace (X-Vault-Namespace).")
        .meta({ group: "secrets", order: 14 }),
    SECRET_VAULT_ALLOW_HTTP: Joi.boolean()
        .default(false)
        .description(
            "Allow an http: SECRET_VAULT_ADDRESS for a host that is not a loopback address. The token and the AppRole credentials then travel unencrypted.",
        )
        .meta({ group: "secrets", order: 15 }),
    SECRET_VAULT_TOKEN: Joi.string()
        .optional()
        .allow("")
        .description("Vault token, with SECRET_VAULT_AUTH=token.")
        .meta({ group: "secrets", order: 20, secret: true }),
    SECRET_VAULT_ROLE_ID: Joi.string()
        .optional()
        .allow("")
        .description("AppRole role ID, with SECRET_VAULT_AUTH=approle.")
        .meta({ group: "secrets", order: 30 }),
    SECRET_VAULT_SECRET_ID: Joi.string()
        .optional()
        .allow("")
        .description("AppRole secret ID, with SECRET_VAULT_AUTH=approle.")
        .meta({ group: "secrets", order: 40, secret: true }),
});
