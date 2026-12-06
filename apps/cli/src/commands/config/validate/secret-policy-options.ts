import { Option } from "commander";

/*
 * The secret policy options of the commands that validate tenant folders, so
 * that `config validate` and `config tenant validate` describe them alike.
 * Given both, the last one on the command line wins, as commander does for a
 * negated option.
 */
export function secretPolicyOption(): Option {
    return new Option(
        "--secret-policy <file>",
        "a copy of the instance's secret policy file (secret-policy.json in its CONFIG_FOLDER): check secret references (${env:…}, ${vault:…}) in secret fields against its bound grants for the tenant; defaults to secret-policy.json of the configuration folder, if it exists. With or without a policy, a tenant may name its own secrets: the variables EUDIPLO_<TENANT>__… and the Vault secrets below <mount>/eudiplo/<tenant>/ of the mounts in SECRET_VAULT_MOUNTS of this environment",
    );
}

export function noSecretPolicyOption(): Option {
    return new Option(
        "--no-secret-policy",
        "check the folder as an instance without a secret policy (no secret-policy.json in its CONFIG_FOLDER) does: secret-policy.json of the configuration folder is not read, a tenant may name only PUBLIC_URL, its own variables, EUDIPLO_<TENANT>__…, and its own Vault secrets, below <mount>/eudiplo/<tenant>/ of the mounts in SECRET_VAULT_MOUNTS",
    );
}
