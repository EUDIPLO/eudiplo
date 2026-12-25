import Joi from "joi";

const MIN_MASTER_SECRET_LENGTH = 32;

/**
 * Validation schema for the signed checkpoints of the event register. An
 * empty value counts as unset, as env files often declare them.
 */
export const EVENT_CHECKPOINT_VALIDATION_SCHEMA = Joi.object({
    EVENT_CHECKPOINT_S3_BUCKET: Joi.string()
        .empty("")
        .optional()
        .description(
            "Bucket for signed checkpoints of the event register. Unset, no checkpoints are written. Use a private bucket of its own with versioning and Object Lock. With ENCRYPTION_KEY_SOURCE=env, MASTER_SECRET must then have at least 32 characters.",
        )
        .meta({ group: "event-register", order: 10 }),
    EVENT_CHECKPOINT_S3_REGION: Joi.string()
        .empty("")
        .when("EVENT_CHECKPOINT_S3_BUCKET", {
            is: Joi.exist(),
            then: Joi.required(),
        })
        .description("The AWS region of the checkpoint bucket")
        .meta({ group: "event-register", order: 20 }),
    EVENT_CHECKPOINT_S3_ENDPOINT: Joi.string()
        .empty("")
        .uri({ scheme: ["http", "https"] })
        .optional()
        .description(
            "The endpoint URL of the checkpoint bucket's S3 service (for S3-compatible services)",
        )
        .meta({ group: "event-register", order: 30 }),
    EVENT_CHECKPOINT_S3_ACCESS_KEY_ID: Joi.string()
        .empty("")
        .optional()
        .description(
            "The access key ID for the checkpoint bucket. Without it, the AWS SDK default chain applies (IAM role, IRSA); S3_ACCESS_KEY_ID is never used.",
        )
        .meta({ group: "event-register", order: 40 }),
    EVENT_CHECKPOINT_S3_SECRET_ACCESS_KEY: Joi.string()
        .empty("")
        .optional()
        .description(
            "The secret access key for the checkpoint bucket, together with EVENT_CHECKPOINT_S3_ACCESS_KEY_ID",
        )
        .meta({ group: "event-register", order: 50, secret: true }),
    EVENT_CHECKPOINT_S3_FORCE_PATH_STYLE: Joi.boolean()
        .empty("")
        .default(false)
        .description(
            "Whether to force path-style URLs for the checkpoint bucket",
        )
        .meta({ group: "event-register", order: 60 }),
    EVENT_CHECKPOINT_S3_PREFIX: Joi.string()
        .allow("")
        .default("event-checkpoints/")
        .description(
            "Prepended as is to the object keys `<tenant>/<sequence>-<hash>.jwt`, so end it with a slash",
        )
        .meta({ group: "event-register", order: 70 }),
    // The maximum keeps the timer within the 2^31 ms that setInterval takes.
    EVENT_CHECKPOINT_INTERVAL: Joi.number()
        .empty("")
        .integer()
        .min(60)
        .max(7 * 24 * 60 * 60)
        .default(3600)
        .description(
            "How often, in seconds, checkpoints are written, from one minute to seven days, besides the one at startup. A register without new events gets none.",
        )
        .meta({ group: "event-register", order: 80 }),
})
    .and(
        "EVENT_CHECKPOINT_S3_ACCESS_KEY_ID",
        "EVENT_CHECKPOINT_S3_SECRET_ACCESS_KEY",
    )
    // With OIDC, MASTER_SECRET has no minimum length of its own. The public
    // key in every checkpoint is derived from it, so whoever reads one can
    // test guesses offline.
    .custom((env, helpers) =>
        env.EVENT_CHECKPOINT_S3_BUCKET &&
        (env.ENCRYPTION_KEY_SOURCE ?? "env") === "env" &&
        (env.MASTER_SECRET ?? "").length < MIN_MASTER_SECRET_LENGTH
            ? helpers.message({
                  custom: `EVENT_CHECKPOINT_S3_BUCKET needs a random MASTER_SECRET of at least ${MIN_MASTER_SECRET_LENGTH} characters: whoever reads a checkpoint can test guesses of the secret against its public key`,
              })
            : env,
    );
