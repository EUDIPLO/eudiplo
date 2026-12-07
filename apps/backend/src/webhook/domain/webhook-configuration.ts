import {
    type StoredWebhookKind,
    storedWebhookSecretField,
} from "@eudiplo/config-format/secret-fields.js";
import {
    isSecretRef,
    type SecretFieldValue,
} from "../../platform/secrets/domain/secret-field-value.js";
import type { SecretUse } from "../../platform/secrets/domain/secret-use.js";
import type {
    SecretUser,
    StoredSecretField,
} from "../../platform/secrets/tenant-secrets/domain/secret-user.js";
import type { WebhookEvent } from "./webhook-events.js";

export const WebhookAuthType = {
    API_KEY: "apiKey",
    NONE: "none",
} as const;
export type WebhookAuthType =
    (typeof WebhookAuthType)[keyof typeof WebhookAuthType];
export interface WebhookConfiguration {
    url: string;
    auth:
        | {
              type: typeof WebhookAuthType.API_KEY;
              config: { headerName: string; value: string };
          }
        | { type: typeof WebhookAuthType.NONE };
    includeRawTokensFor?: string[];
    /**
     * The events this webhook receives; when not set, the events of
     * `DEFAULT_WEBHOOK_EVENTS`. Claims webhooks ignore it.
     */
    events?: WebhookEvent[] | null;
    /**
     * Set only in memory for a stored webhook endpoint or attribute
     * provider, whose API key may be a secret reference that is resolved
     * under the tenant's secret policy when it is sent. A webhook from a
     * request never has it, so its API key is always sent as written.
     */
    storedAs?: StoredWebhook;
}

/** The stored resource a webhook was read from. */
export interface StoredWebhook {
    kind: StoredWebhookKind;
    tenantId: string;
    /** The ID of the endpoint or attribute provider. */
    id: string;
    /**
     * The secret of the tenant the stored entry names as its API key. The
     * webhook's `auth.config.value` is empty then.
     */
    secretRef?: string;
}

/**
 * The authentication of a stored webhook endpoint or attribute provider:
 * its API key is a value, or names a secret of the tenant.
 */
export type StoredWebhookAuth =
    | {
          type: typeof WebhookAuthType.API_KEY;
          config: { headerName: string; value: SecretFieldValue };
      }
    | { type: typeof WebhookAuthType.NONE };

/**
 * How the API key of a stored webhook is used: by the tenant that owns it,
 * in its `auth.config.value`, sent to `url`. The same for the check before
 * it is stored and the one when it is sent, so the two cannot differ.
 */
export function storedWebhookSecretUse(
    storedAs: Pick<StoredWebhook, "kind" | "tenantId">,
    url: string,
): SecretUse {
    return {
        scope: { type: "tenant", tenantId: storedAs.tenantId },
        field: storedWebhookSecretField(storedAs.kind),
        destination: url,
    };
}

/** The webhook of a stored webhook endpoint or attribute provider. */
export function storedWebhook(
    kind: StoredWebhook["kind"],
    entry: {
        id: string;
        tenantId: string;
        url: string;
        auth: StoredWebhookAuth;
        events?: WebhookEvent[] | null;
    },
): WebhookConfiguration {
    const secretRef = namedSecret(entry.auth);
    return {
        url: entry.url,
        auth:
            entry.auth?.type === WebhookAuthType.API_KEY
                ? {
                      type: entry.auth.type,
                      config: {
                          headerName: entry.auth.config.headerName,
                          // The value of a named secret is read when the
                          // webhook is sent.
                          value:
                              typeof entry.auth.config.value === "string"
                                  ? entry.auth.config.value
                                  : "",
                      },
                  }
                : entry.auth,
        ...(entry.events ? { events: entry.events } : {}),
        storedAs: {
            kind,
            tenantId: entry.tenantId,
            id: entry.id,
            ...(secretRef === undefined ? {} : { secretRef }),
        },
    };
}

/** Fields of a webhook endpoint or attribute provider in the audit log. */
const AUDITED_ENDPOINT_FIELDS = [
    "id",
    "name",
    "url",
    "description",
    "auth",
    "events",
] as const;

type AuditedEndpoint = Partial<
    Record<(typeof AUDITED_ENDPOINT_FIELDS)[number], unknown>
>;

/**
 * Audited fields of a webhook endpoint or attribute provider that differ,
 * compared before the API key is redacted, so that a new key is listed.
 */
export function changedEndpointFields(
    before: AuditedEndpoint,
    after: AuditedEndpoint,
): string[] {
    return AUDITED_ENDPOINT_FIELDS.filter(
        (field) =>
            JSON.stringify(before[field] ?? null) !==
            JSON.stringify(after[field] ?? null),
    );
}

/**
 * `auth` with the API key replaced by `[REDACTED]`, for the audit log. A key
 * for which `shown` is true, a secret reference, is no secret and kept, and
 * so is the ID of a secret of the tenant.
 */
export function redactWebhookAuth(
    auth: StoredWebhookAuth,
    shown: (value: string) => boolean = () => false,
): StoredWebhookAuth {
    if (auth?.type !== WebhookAuthType.API_KEY) return auth;
    const { value } = auth.config;
    // The ID of a secret is no secret either.
    return isSecretRef(value) || shown(value)
        ? auth
        : { ...auth, config: { ...auth.config, value: "[REDACTED]" } };
}

/** The ID of the secret a stored webhook names as its API key, if any. */
export function namedSecret(
    auth: StoredWebhookAuth | undefined,
): string | undefined {
    return auth?.type === WebhookAuthType.API_KEY &&
        isSecretRef(auth.config.value)
        ? auth.config.value.secretRef
        : undefined;
}

const STORED_WEBHOOK_NOUN = {
    WebhookEndpoint: "webhook endpoint",
    AttributeProvider: "attribute provider",
} as const;

/** The stored webhooks of `kind` among `entries` that name the secret. */
export function entriesNaming(
    kind: StoredWebhookKind,
    entries: ReadonlyArray<{ id: string; auth?: StoredWebhookAuth }>,
    secretId: string,
): SecretUser[] {
    return entries
        .filter((entry) => namedSecret(entry.auth) === secretId)
        .map((entry) => ({
            kind,
            id: entry.id,
            description: `${STORED_WEBHOOK_NOUN[kind]} '${entry.id}'`,
        }));
}

/**
 * The API keys of the stored webhooks of `kind` among `entries` that are
 * written into the field, a value or a secret reference, not a named secret.
 */
export function entriesWithKeys(
    kind: StoredWebhookKind,
    entries: ReadonlyArray<{ id: string; auth?: StoredWebhookAuth }>,
): StoredSecretField[] {
    return entries.flatMap((entry) => {
        const auth = entry.auth;
        if (
            auth?.type !== WebhookAuthType.API_KEY ||
            typeof auth.config.value !== "string"
        )
            return [];
        return [
            {
                kind,
                id: entry.id,
                property: "auth",
                description: `${STORED_WEBHOOK_NOUN[kind]} '${entry.id}' (auth.config.value)`,
                value: auth.config.value,
            },
        ];
    });
}
