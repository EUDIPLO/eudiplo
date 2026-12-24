import { ConfigService } from "@nestjs/config";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VALIDATION_SCHEMA } from "../platform/config/combined.schema.js";
import { EVENT_CHECKPOINT_VALIDATION_SCHEMA } from "./event-checkpoint-validation.schema.js";
import { checkpointSettings } from "./event-register.module.js";

const validate = (env: Record<string, unknown>) =>
    EVENT_CHECKPOINT_VALIDATION_SCHEMA.validate(env, { allowUnknown: true });

/** The settings the module builds from a valid environment. */
function settingsOf(env: Record<string, unknown>) {
    const { value, error } = validate(env);
    expect(error).toBeUndefined();
    return checkpointSettings(new ConfigService(value));
}

const BUCKET = {
    EVENT_CHECKPOINT_S3_BUCKET: "checkpoints",
    EVENT_CHECKPOINT_S3_REGION: "eu-central-1",
    MASTER_SECRET: "s".repeat(32),
};

describe("event checkpoint settings", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it("are off without a bucket, also when the variable is empty", () => {
        expect(settingsOf({})).toBeNull();
        expect(settingsOf({ EVENT_CHECKPOINT_S3_BUCKET: "" })).toBeNull();
    });

    it("have defaults for everything but bucket and region", () => {
        expect(settingsOf(BUCKET)).toEqual({
            intervalMs: 3_600_000,
            prefix: "event-checkpoints/",
            s3: {
                bucket: "checkpoints",
                region: "eu-central-1",
                endpoint: undefined,
                forcePathStyle: false,
            },
        });
    });

    it("keep an empty prefix", () => {
        expect(
            settingsOf({ ...BUCKET, EVENT_CHECKPOINT_S3_PREFIX: "" })?.prefix,
        ).toBe("");
    });

    it("treat an empty endpoint in the environment as unset", () => {
        // The config service falls back to it when validation drops it.
        vi.stubEnv("EVENT_CHECKPOINT_S3_ENDPOINT", "");
        expect(
            settingsOf({ ...BUCKET, EVENT_CHECKPOINT_S3_ENDPOINT: "" })?.s3
                .endpoint,
        ).toBeUndefined();
    });

    it("take the bucket's own credentials, never those of the file storage", () => {
        const storage = { S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "b" };
        const { value } = VALIDATION_SCHEMA.validate(
            { ...BUCKET, ...storage },
            { abortEarly: false },
        );
        expect(
            checkpointSettings(new ConfigService(value))?.s3,
        ).not.toHaveProperty("credentials");
        expect(
            settingsOf({
                ...BUCKET,
                EVENT_CHECKPOINT_S3_ACCESS_KEY_ID: "c",
                EVENT_CHECKPOINT_S3_SECRET_ACCESS_KEY: "d",
            })?.s3.credentials,
        ).toEqual({ accessKeyId: "c", secretAccessKey: "d" });
    });

    it("need a long MASTER_SECRET when it is the root key and a bucket is set", () => {
        // Without a minimum of its own, as with OIDC.
        const short = {
            OIDC: "https://idp.example",
            OIDC_PROVIDER: "generic",
            OIDC_AUDIENCE: "eudiplo-api",
            MASTER_SECRET: "s".repeat(31),
        };
        const errorOf = (env: Record<string, unknown>) =>
            VALIDATION_SCHEMA.validate(env, {
                abortEarly: false,
            })
                .error?.details.map(({ message }) => message)
                .join() ?? "";
        const message = "needs a random MASTER_SECRET of at least 32";
        expect(errorOf({ ...BUCKET, ...short })).toContain(message);
        // Nothing changes for other setups.
        for (const env of [
            short,
            { ...BUCKET, ...short, ENCRYPTION_KEY_SOURCE: "vault" },
            { ...BUCKET, ...short, MASTER_SECRET: "s".repeat(32) },
        ])
            expect(errorOf(env)).toBe("");
    });

    it.each([
        ["a bucket without region", { EVENT_CHECKPOINT_S3_BUCKET: "b" }],
        [
            "half a credential",
            { ...BUCKET, EVENT_CHECKPOINT_S3_ACCESS_KEY_ID: "c" },
        ],
        ["an interval under a minute", { EVENT_CHECKPOINT_INTERVAL: 59 }],
        ["an interval over a week", { EVENT_CHECKPOINT_INTERVAL: 604_801 }],
    ])("refuse %s", (_, env) => {
        expect(validate(env).error).toBeDefined();
        // The rules survive the merge into the application's schema.
        const names = VALIDATION_SCHEMA.validate(env, {
            abortEarly: false,
        }).error?.details.map(({ message }) => message);
        expect(names?.join()).toContain("EVENT_CHECKPOINT");
    });
});
