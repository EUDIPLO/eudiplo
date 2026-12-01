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
        "the instance's secret policy file (SECRET_POLICY_FILE): check placeholders against its templates.tenant instead of warning for each variable; defaults to secret-policy.json of the configuration folder, if it exists",
    );
}

export function noSecretPolicyOption(): Option {
    return new Option(
        "--no-secret-policy",
        "check ${VAR} placeholders as an instance without a secret policy (SECRET_POLICY_FILE empty) does: those other than the built-in ones are refused, and secret-policy.json of the configuration folder is not read; secret references are not checked",
    );
}
