import { z } from "zod";
import { SecretRefSchema } from "../../../platform/secrets/tenant-secrets/schemas/secret-ref.schema.js";

/** S3 bucket names: 3 to 63 lowercase letters, digits, dots and hyphens. */
const S3_BUCKET_PATTERN = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/**
 * Key prefixes: the characters S3 calls safe, no leading `/` and no `..`
 * segment, ending in `/` when not empty.
 */
const KEY_PREFIX_PATTERN = /^(?:[A-Za-z0-9!_.*'()-]+\/)*$/;

function isHttpUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return url.protocol === "https:" || url.protocol === "http:";
    } catch {
        return false;
    }
}

function isPublicBaseUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return (
            url.protocol === "https:" &&
            url.search === "" &&
            url.hash === "" &&
            url.username === "" &&
            url.password === "" &&
            !value.endsWith("/")
        );
    } catch {
        return false;
    }
}

export const S3StatusListPublicationSchema = z
    .strictObject({
        type: z
            .literal("s3")
            .describe(
                "S3-compatible object storage (AWS S3, MinIO, RustFS, Ceph, …).",
            ),
        endpoint: z
            .string()
            .refine(isHttpUrl, "endpoint must be an http(s) URL")
            .describe(
                "URL of the S3 API, for example https://s3.eu-central-1.amazonaws.com. It is checked against the outbound URL policy (OUTBOUND_URL_*) when stored and on every push.",
            ),
        region: z
            .string()
            .trim()
            .min(1)
            .describe("Region of the bucket, for example eu-central-1."),
        bucket: z
            .string()
            .regex(
                S3_BUCKET_PATTERN,
                "bucket must be 3 to 63 lowercase letters, digits, dots and hyphens",
            )
            .describe("Bucket the tokens are written to."),
        prefix: z
            .string()
            .regex(
                KEY_PREFIX_PATTERN,
                "prefix must be empty or path segments of letters, digits and !_.*'()- that end in /",
            )
            .refine(
                (value) => !value.split("/").some((part) => /^\.+$/.test(part)),
                "prefix must not contain . or .. segments",
            )
            .optional()
            .describe(
                "Key prefix of the objects, ending in `/`. Default `status-lists/`. A list's tokens are written to `<prefix><list ID>.jwt` and `<prefix><list ID>.cwt`.",
            ),
        forcePathStyle: z
            .boolean()
            .optional()
            .describe(
                "Address the bucket in the path instead of the host name, as most S3-compatible servers need. Default false.",
            ),
        accessKeyId: z
            .string()
            .trim()
            .min(1)
            .describe(
                "Access key ID of the credentials that may write the objects.",
            ),
        secretAccessKey: z
            .union([z.string().min(1), SecretRefSchema])
            .describe(
                'Secret access key. Write-only: responses show `<redacted>`, and sending `<redacted>` keeps the stored value as long as `endpoint` and `bucket` stay the same. May be a secret reference to an operator secret that a bound grant of the secret policy gives the tenant for this field, such as `${vault:kv/operator/s3#secret}`; the tenant\'s own references (`EUDIPLO_<TENANT>__…`, `<mount>/eudiplo/<tenant>/…`) are refused here and reach the field only through a secret of the tenant. `{ "secretRef": "<id>" }` names a secret of the tenant, whose `uses` must list `Tenant:statusListPublication.secretAccessKey` and whose `destinations` the origin of `endpoint` (or it allows any destination); every push reads its value. Responses and exports show it as written.',
            ),
        publicBaseUrl: z
            .string()
            .refine(
                isPublicBaseUrl,
                "publicBaseUrl must be an https URL without query, fragment, credentials or trailing slash",
            )
            .optional()
            .describe(
                "HTTPS URL under which the bucket's objects are publicly readable, so that `<publicBaseUrl>/<key>` serves an object. When set, status lists created afterwards carry URIs under it, and verifiers fetch their tokens from there. Lists created before keep their URI: the URI is part of every credential already issued.",
            ),
    })
    .describe("Push status list tokens to S3-compatible object storage.");

export const StatusListPublicationSchema = z
    .discriminatedUnion("type", [S3StatusListPublicationSchema])
    .describe(
        "Where EUDIPLO pushes each signed status list token (JWT and CWT) of the tenant, so verifiers can fetch them without EUDIPLO.",
    );

export type StatusListPublication = z.infer<typeof StatusListPublicationSchema>;

/** The default key prefix of {@link S3StatusListPublicationSchema}. */
export const DEFAULT_STATUS_LIST_KEY_PREFIX = "status-lists/";

/** The path of the secret in a publication target, for redaction and exports. */
export const STATUS_LIST_PUBLICATION_SECRET_PATH = "secretAccessKey";
