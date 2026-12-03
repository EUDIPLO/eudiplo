import type { SecretReference } from "@eudiplo/config-format/config-values.js";
import {
    EnvSecretRules,
    type PlaceholderScope,
} from "@eudiplo/config-format/secret-sources.js";
import { SecretValue } from "../domain/secret-value.js";
import type { SecretSource } from "../ports/secret-source.js";

/**
 * `${env:NAME}`: a variable of the backend's process environment, granted
 * by the rules shared with the CLI ({@link EnvSecretRules}), with the
 * settings of EUDIPLO itself (`declared`) refused.
 */
export class EnvSecretSource extends EnvSecretRules implements SecretSource {
    constructor(
        private readonly env: Readonly<Record<string, string | undefined>>,
        declared: ReadonlyMap<string, PlaceholderScope>,
        cloudCredentials: ReadonlyMap<string, string>,
    ) {
        super(declared, cloudCredentials);
    }

    read(reference: SecretReference): Promise<SecretValue | undefined> {
        if (reference.source !== "env") return Promise.resolve(undefined);
        const value = this.env[reference.variable];
        // An empty variable counts as unset, as for ${VAR} placeholders.
        return Promise.resolve(
            value === undefined || value === ""
                ? undefined
                : new SecretValue(value),
        );
    }
}
