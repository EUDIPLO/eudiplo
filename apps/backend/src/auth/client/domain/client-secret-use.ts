import { CLIENT_SECRET_FIELD } from "@eudiplo/config-format/secret-fields.js";
import type { SecretUse } from "../../../platform/secrets/domain/secret-use.js";

/**
 * How the secret of a client of a tenant is used: EUDIPLO compares it with
 * the secret a client sends to the token endpoint of the built-in
 * authorization server. It is sent nowhere, so the use names no
 * destination: a secret of the tenant that a client names must allow any
 * destination.
 */
export function clientSecretUse(tenantId: string): SecretUse {
    return {
        scope: { type: "tenant", tenantId },
        field: CLIENT_SECRET_FIELD,
    };
}
