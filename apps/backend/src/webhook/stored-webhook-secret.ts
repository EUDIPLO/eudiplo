import { BadRequestException } from "@nestjs/common";
import type { SecretReferences } from "../platform/secrets/application/secret-references.js";
import type { SecretFieldValues } from "../platform/secrets/tenant-secrets/application/secret-field-values.js";
import { assertSecretFieldValueAllowed } from "../platform/secrets/tenant-secrets/secret-field-request.js";
import {
    type StoredWebhook,
    type StoredWebhookAuth,
    storedWebhookSecretUse,
    type WebhookConfiguration,
} from "./domain/webhook-configuration.js";

/**
 * Checks the API key of a webhook endpoint or attribute provider before it
 * is stored: a secret the entry names by ID must be one of the tenant that
 * is meant for this field and this URL, and a secret reference one the
 * tenant's secret policy lets this field name for this URL. A literal key
 * passes.
 *
 * @throws BadRequestException naming the secret or reference and why it is
 * refused
 */
export async function assertStoredWebhookSecret(
    secrets: SecretFieldValues,
    kind: StoredWebhook["kind"],
    tenantId: string,
    entry: { url: string; auth?: StoredWebhookAuth },
): Promise<void> {
    if (entry.auth?.type !== "apiKey") return;
    await assertSecretFieldValueAllowed(
        secrets,
        entry.auth.config.value,
        storedWebhookSecretUse({ kind, tenantId }, entry.url),
        "auth.config.value",
    );
}

/**
 * Refuses a secret reference as the API key of a webhook in a session
 * request, while a secret policy is set. Such a webhook is written by an
 * API client, which also picks its URL, so its key is always sent as
 * written; a stored webhook endpoint or attribute provider is the place for
 * a reference.
 *
 * @throws BadRequestException naming `path`
 */
export function assertNoRequestWebhookReference(
    secrets: SecretReferences,
    webhook: Pick<WebhookConfiguration, "auth"> | undefined,
    path: string,
): void {
    if (
        webhook?.auth?.type === "apiKey" &&
        secrets.isReference(webhook.auth.config.value)
    )
        throw new BadRequestException(
            `${path}.auth.config.value: a webhook in a request cannot use a secret reference; configure a webhook endpoint or attribute provider and refer to it by ID`,
        );
}
