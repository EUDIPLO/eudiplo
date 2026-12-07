import type { ConfigResourceKind } from "@eudiplo/config-format";
import { clientSecretUse } from "../../auth/client/domain/client-secret-use.js";
import { statusListPublicationSecretUse } from "../../auth/tenant/status-list-publication-target.js";
import {
    kmsCredentialUse,
    kmsSecretRefCredentials,
} from "../../crypto/key/kms/kms-credential-references.js";
import { upstreamClientSecretUse } from "../../issuer/configuration/issuance/domain/upstream-client-secret.js";
import { storedWebhookSecretUse } from "../../webhook/domain/webhook-configuration.js";
import {
    isSecretRef,
    type SecretRef,
} from "../secrets/domain/secret-field-value.js";
import type { SecretUse } from "../secrets/domain/secret-use.js";

/** A field of a document that names a secret of the tenant by ID. */
export interface NamedSecretUse {
    /** JSON pointer of the field in the document. */
    path: string;
    value: SecretRef;
    /** How the service that stores the document checks the secret. */
    use: SecretUse;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value);

/**
 * The fields of a document's `spec` that name a secret of the tenant
 * (`{ "secretRef": "<id>" }`), with the use the storing service checks: the
 * API key of a webhook endpoint or attribute provider, sent to `url`, the
 * upstream client secret of a chained authorization server, sent to its
 * `issuer`, the credentials of the tenant's own KMS providers, sent to
 * the address their destination setting names (kmsCredentialUse), the secret
 * of a client, sent nowhere, and the secret access key of the tenant's
 * status list publication target, sent to its `endpoint`. For a
 * `KmsConfig`, pass the spec with its placeholders resolved, as the KMS
 * service checks it.
 */
export function namedSecretUses(
    kind: ConfigResourceKind,
    spec: unknown,
    tenantId: string,
): NamedSecretUse[] {
    if (!isObject(spec)) return [];
    if (kind === "WebhookEndpoint" || kind === "AttributeProvider") {
        const auth = isObject(spec.auth) ? spec.auth : {};
        const value = isObject(auth.config) ? auth.config.value : undefined;
        if (auth.type !== "apiKey" || !isSecretRef(value)) return [];
        return [
            {
                path: "/spec/auth/config/value",
                value,
                use: storedWebhookSecretUse(
                    { kind, tenantId },
                    typeof spec.url === "string" ? spec.url : "",
                ),
            },
        ];
    }
    if (kind === "Client") {
        if (!isSecretRef(spec.secret)) return [];
        return [
            {
                path: "/spec/secret",
                value: spec.secret,
                use: clientSecretUse(tenantId),
            },
        ];
    }
    if (kind === "Tenant") {
        const target = isObject(spec.statusListPublication)
            ? spec.statusListPublication
            : {};
        if (!isSecretRef(target.secretAccessKey)) return [];
        return [
            {
                path: "/spec/statusListPublication/secretAccessKey",
                value: target.secretAccessKey,
                use: statusListPublicationSecretUse(tenantId, {
                    endpoint:
                        typeof target.endpoint === "string"
                            ? target.endpoint
                            : "",
                }),
            },
        ];
    }
    if (kind === "KmsConfig") {
        const providers = Array.isArray(spec.providers) ? spec.providers : [];
        return providers.flatMap((provider, index) =>
            isObject(provider) && typeof provider.type === "string"
                ? kmsSecretRefCredentials(provider).map(
                      ({ path, secretRef }) => ({
                          path: `/spec/providers/${index}/${path.join("/")}`,
                          value: { secretRef },
                          use: kmsCredentialUse(
                              { type: "tenant", tenantId },
                              provider as { type: string },
                              path,
                          ),
                      }),
                  )
                : [],
        );
    }
    if (kind === "IssuanceConfig") {
        const servers = Array.isArray(spec.authorizationServers)
            ? spec.authorizationServers
            : [];
        return servers.flatMap((server, index) => {
            // As the issuance service checks it when it stores the document.
            const upstream =
                isObject(server) &&
                server.type === "chained" &&
                isObject(server.upstream)
                    ? server.upstream
                    : {};
            const value = upstream.clientSecret;
            if (!isSecretRef(value)) return [];
            return [
                {
                    path: `/spec/authorizationServers/${index}/upstream/clientSecret`,
                    value,
                    use: upstreamClientSecretUse(
                        tenantId,
                        typeof upstream.issuer === "string"
                            ? upstream.issuer
                            : "",
                    ),
                },
            ];
        });
    }
    return [];
}
