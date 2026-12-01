import Joi from "joi";

/**
 * Settings of secret references (`${env:…}`, `${vault:…}`) in the secret
 * fields (webhook endpoints, attribute providers, upstream client secrets
 * and KMS provider credentials), and of the allow-list for placeholders of
 * tenant folders.
 */
export const SECRETS_VALIDATION_SCHEMA = Joi.object({
    SECRET_POLICY_FILE: Joi.string()
        .optional()
        .allow("")
        .description(
            "Path to the secret policy file, which lists the secret sources, what the instance and each tenant may name, and optionally which variables ${VAR} placeholders of tenant folders may use besides PUBLIC_URL (templates.tenant). When unset, EUDIPLO reads secret-policy.json in CONFIG_FOLDER if that file exists, next to the global kms.json; an empty value turns this off. Without a policy file, secret references are not read: an import of a configuration file or bundle refuses one in a secret field (SECRET_REFERENCE_WITHOUT_POLICY), a value such as ${vault:…} written directly through the API is stored and sent as text, and the files of tenant folders may name no variable but PUBLIC_URL.",
        )
        .meta({ group: "secrets", order: 10 }),
    SECRET_VAULT_TOKEN: Joi.string()
        .optional()
        .allow("")
        .description(
            'Vault token of the vault source, when the policy file sets sources.vault.auth.method to "token".',
        )
        .meta({ group: "secrets", order: 20, secret: true }),
    SECRET_VAULT_ROLE_ID: Joi.string()
        .optional()
        .allow("")
        .description(
            'AppRole role ID of the vault source, when the policy file sets sources.vault.auth.method to "approle".',
        )
        .meta({ group: "secrets", order: 30 }),
    SECRET_VAULT_SECRET_ID: Joi.string()
        .optional()
        .allow("")
        .description(
            'AppRole secret ID of the vault source, when the policy file sets sources.vault.auth.method to "approle".',
        )
        .meta({ group: "secrets", order: 40, secret: true }),
});
