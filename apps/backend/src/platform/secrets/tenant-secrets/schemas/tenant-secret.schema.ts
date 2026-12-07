import {
    RESERVED_SECRET_IDS,
    reservedSecretIdMessage,
} from "@eudiplo/config-format/secret-ids.js";
import { z } from "zod";
import { SECRET_FIELDS } from "../../domain/secret-fields.js";
import { SECRET_USER_KINDS } from "../domain/secret-user.js";
import { SECRET_ID_PATTERN } from "./secret-ref.schema.js";

/** Longest stored value: a PEM key or a token fits, a file does not. */
const MAX_VALUE_LENGTH = 16_384;

/**
 * The parts of a Vault source, as a secret reference reads them: a mount of
 * one segment and a path of segments, so that the source that is stored is
 * the one that was checked.
 */
const VAULT_SEGMENT = /^[A-Za-z0-9._~+=,:-]+$/;
const VAULT_PATH = /^[A-Za-z0-9._~+=,:-]+(?:\/[A-Za-z0-9._~+=,:-]+)*$/;

const storedValue = z
    .string()
    .min(1)
    .max(MAX_VALUE_LENGTH)
    .describe(
        "The value, at most 16,384 characters. It is stored encrypted and never returned; send it again to replace it.",
    );

const EnvSourceSchema = z
    .object({
        type: z.literal("env"),
        name: z
            .string()
            .regex(/^[A-Z0-9_]{1,255}$/)
            .describe(
                "Environment variable of the backend. It must be one of the tenant's own, `EUDIPLO_<TENANT>__…`.",
            ),
    })
    .strict()
    .describe("A variable of the backend's environment.");

const VaultSourceSchema = z
    .object({
        type: z.literal("vault"),
        mount: z
            .string()
            .max(255)
            .regex(VAULT_SEGMENT)
            .describe("KV mount, such as `kv`: one path segment."),
        path: z
            .string()
            .max(1024)
            .regex(VAULT_PATH)
            .describe(
                "Path of the secret below the mount. It must lie below the tenant's own path, `eudiplo/<tenant>/`, such as `eudiplo/acme/crm`.",
            ),
        key: z
            .string()
            .max(255)
            .regex(/^[A-Za-z0-9._-]+$/)
            .describe("Key inside the secret."),
        version: z
            .number()
            .int()
            .positive()
            .max(999_999_999)
            .optional()
            .describe("KV v2 version; the latest one when not set."),
    })
    .strict()
    .describe("A key of a Vault KV secret.");

const sourceSchema = <T extends z.ZodType>(value: T) =>
    z
        .discriminatedUnion("type", [
            z
                .object({ type: z.literal("stored"), value })
                .strict()
                .describe("A value stored encrypted in EUDIPLO's database."),
            EnvSourceSchema,
            VaultSourceSchema,
        ])
        .describe("Where the value of the secret comes from.");

/**
 * The ID of a secret that is created or written: a secret ID that is not
 * reserved. A reference keeps {@link SECRET_ID_PATTERN}, so a secret that a
 * development build stored with a reserved ID can still be named.
 */
// SECRET_ID_PATTERN starts with `^` and has no flags; the lookahead goes
// after that anchor.
export const NEW_SECRET_ID_PATTERN = new RegExp(
    `^(?!(?:${RESERVED_SECRET_IDS.join("|")})$)${SECRET_ID_PATTERN.source.slice(1)}`,
);

const newSecretId = z
    .string()
    .regex(NEW_SECRET_ID_PATTERN, {
        error: (issue) => reservedSecretIdMessage(issue.input),
    })
    .describe(
        "Unique ID of the secret in the tenant: lowercase letters, digits, `_` and `-`, at most 63 characters. `create` is reserved.",
    );

const spec = {
    description: z
        .string()
        .min(1)
        .max(500)
        .optional()
        .nullable()
        .describe("What the secret is for."),
    uses: z
        .array(z.enum(SECRET_FIELDS))
        .min(1)
        .max(SECRET_FIELDS.length)
        // A client secret must allow any destination: shared with a field
        // that sends its value out, it would go wherever whoever writes that
        // field chooses, who could then sign in as the client.
        .refine(
            (uses) => !uses.includes("Client:secret") || uses.length === 1,
            "A secret that lists Client:secret can list no other field",
        )
        .describe(
            'The fields that may use the secret, as `<Kind>:<path>`. A webhook endpoint, an attribute provider, the upstream client secret of a chained authorization server, a credential of a KMS provider of the tenant, the secret of a client of the built-in authorization server or the secret access key of the status list publication target names the secret as `{ "secretRef": "<id>" }` only when its field is listed. A secret that lists `Client:secret` can list no other field.',
        ),
    destinations: z
        .array(z.string().min(1).max(2048))
        .min(1)
        .max(20)
        .optional()
        .nullable()
        .describe(
            "Origins (scheme, host and port, such as `https://crm.example`) the value may be sent to, at most 20. Required unless `allowAnyDestination` is `true`.",
        ),
    allowAnyDestination: z
        .boolean()
        .optional()
        .describe(
            "Lets the value go to any address the outbound URL policy allows: whoever may write a field that names the secret then chooses where it is sent. Default `false`; cannot be combined with `destinations`.",
        ),
};

export const CreateSecretSchema = z
    .object({
        id: newSecretId,
        ...spec,
        source: sourceSchema(storedValue),
    })
    .strict()
    .describe("Payload for creating a secret.");

/**
 * A secret in a configuration file or bundle. The value of a stored secret
 * may be left out to keep the one that is stored, and may be a secret
 * reference, which is read once when the document is applied.
 */
export const SecretConfigSchema = z
    .object({
        id: newSecretId,
        ...spec,
        source: sourceSchema(
            storedValue
                .optional()
                .describe(
                    "The value, or a secret reference (`${env:…}`, `${vault:…}`) that is read once when the document is applied. Leave it out to keep the stored value; a new secret needs it, and so does one that gets a field in `uses`, an origin or `allowAnyDestination`.",
                ),
        ),
    })
    .strict()
    .describe("A secret of a tenant in a configuration file.");

export const UpdateSecretSchema = z
    .object({
        ...spec,
        source: sourceSchema(
            storedValue
                .optional()
                .describe(
                    "The new value. Leave it out to keep the stored value; that is refused when the request adds a field to `uses`, adds an origin or sets `allowAnyDestination`.",
                ),
        ),
    })
    .strict()
    .describe(
        "Payload for replacing a secret. Fields that are left out are removed.",
    );

export const SecretResponseSchema = z
    .object({
        id: z.string().describe("ID of the secret in the tenant."),
        description: z
            .string()
            .nullable()
            .optional()
            .describe("What the secret is for."),
        source: z
            .discriminatedUnion("type", [
                z.object({ type: z.literal("stored") }).strict(),
                EnvSourceSchema,
                VaultSourceSchema,
            ])
            .describe(
                "Where the value comes from. A stored value is never returned.",
            ),
        uses: z
            .array(z.enum(SECRET_FIELDS))
            .describe("The fields that may use the secret."),
        destinations: z
            .array(z.string())
            .nullable()
            .optional()
            .describe("Origins the value may be sent to."),
        allowAnyDestination: z
            .boolean()
            .describe(
                "Whether the value may go to any address the outbound URL policy allows.",
            ),
        valueUpdatedAt: z.iso
            .datetime()
            .nullable()
            .optional()
            .describe(
                "When the stored value was last written; null for a secret that is read from a source.",
            ),
        usedBy: z
            .array(
                z
                    .object({
                        kind: z
                            .enum(SECRET_USER_KINDS)
                            .describe(
                                "The kind of the resource that holds the field.",
                            ),
                        id: z
                            .string()
                            .describe(
                                "The ID of the webhook endpoint, attribute provider or client, of the authorization server in the issuance configuration, of the KMS provider in the tenant's KMS configuration, or the tenant's ID for its status list publication target.",
                            ),
                        description: z
                            .string()
                            .describe(
                                "The resource in a sentence, such as `webhook endpoint 'shop'`.",
                            ),
                    })
                    .describe("A resource that names the secret."),
            )
            .optional()
            .describe(
                "The resources of the tenant that name the secret. Only in the response for one secret.",
            ),
        createdAt: z.iso
            .datetime()
            .optional()
            .describe("When the secret was created."),
        updatedAt: z.iso
            .datetime()
            .optional()
            .describe("When the secret was last replaced."),
    })
    .describe("A secret of the tenant, without its value.");

export type CreateSecret = z.infer<typeof CreateSecretSchema>;
export type UpdateSecret = z.infer<typeof UpdateSecretSchema>;
export type SecretResponse = z.infer<typeof SecretResponseSchema>;
