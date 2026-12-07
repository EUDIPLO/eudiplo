import { describe, expect, it } from "vitest";
import { statusListPublicationSecretUse } from "../../../auth/tenant/status-list-publication-target.js";
import {
    KMS_CONFIG_KIND,
    KMS_CREDENTIAL_DESTINATIONS,
    kmsCredentialUse,
} from "../../../crypto/key/kms/kms-credential-references.js";
import { upstreamClientSecretUse } from "../../../issuer/configuration/issuance/domain/upstream-client-secret.js";
import { storedWebhookSecretUse } from "../../../webhook/domain/webhook-configuration.js";
import { CLIENT_SECRET_FIELD } from "../../config-portability/client-secret-reference.js";
import { SECRET_FIELDS } from "./secret-fields.js";

describe("SECRET_FIELDS", () => {
    it("names the fields as the code that reads them does", () => {
        const scope = { type: "tenant", tenantId: "acme" } as const;
        const used = [
            CLIENT_SECRET_FIELD,
            statusListPublicationSecretUse("acme", {
                endpoint: "https://s3.example",
            }).field,
            upstreamClientSecretUse("acme", "https://idp.example").field,
            storedWebhookSecretUse(
                { kind: "WebhookEndpoint", tenantId: "acme" },
                "https://hooks.example",
            ).field,
            storedWebhookSecretUse(
                { kind: "AttributeProvider", tenantId: "acme" },
                "https://crm.example",
            ).field,
            kmsCredentialUse(
                scope,
                { id: "aws", type: "aws-kms", region: "eu-central-1" } as never,
                ["secretAccessKey"],
            ).field,
            // A tenant has no pkcs11 provider (only the global kms.json holds
            // one), so no secret of a tenant lists its PIN.
            ...Object.entries(KMS_CREDENTIAL_DESTINATIONS)
                .filter(([type]) => type !== "pkcs11")
                .flatMap(([, fields]) =>
                    Object.keys(fields).map(
                        (path) => `${KMS_CONFIG_KIND}:providers.*.${path}`,
                    ),
                ),
        ];

        expect([...new Set(used)].sort()).toEqual([...SECRET_FIELDS].sort());
    });
});
