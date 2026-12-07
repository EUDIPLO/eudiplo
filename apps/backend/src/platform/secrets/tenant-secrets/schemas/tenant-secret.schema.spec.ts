import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SECRET_ID_PATTERN, SecretRefSchema } from "./secret-ref.schema.js";
import {
    CreateSecretSchema,
    NEW_SECRET_ID_PATTERN,
    SecretConfigSchema,
    UpdateSecretSchema,
} from "./tenant-secret.schema.js";

const WEBHOOK = "WebhookEndpoint:auth.config.value";

const vault = (source: Record<string, unknown>) => ({
    id: "crm",
    uses: [WEBHOOK],
    source: {
        type: "vault",
        mount: "kv",
        path: "eudiplo/acme/crm",
        key: "token",
        ...source,
    },
});
const stored = (extra: Record<string, unknown> = {}) => ({
    id: "crm",
    uses: [WEBHOOK],
    source: { type: "stored", value: "v" },
    ...extra,
});

/** The paths of the issues of `input`, or [] when it parses. */
const issuePaths = (input: unknown) => {
    const parsed = CreateSecretSchema.safeParse(input);
    return parsed.success
        ? []
        : parsed.error.issues.map((issue) => issue.path.join("."));
};

describe("CreateSecretSchema", () => {
    it.each([
        ["CreateSecretSchema", CreateSecretSchema],
        ["SecretConfigSchema", SecretConfigSchema],
    ])("%s refuses the reserved ID create with the reason", (_, schema) => {
        const parsed = schema.safeParse(stored({ id: "create" }));
        expect(parsed.success).toBe(false);
        expect(parsed.error?.issues).toEqual([
            expect.objectContaining({
                path: ["id"],
                message: expect.stringContaining(
                    '"create" is reserved and cannot be the ID of a secret',
                ),
            }),
        ]);
    });

    it.each(["creates", "create-crm", "my-create", "c"])(
        "accepts the ID %s",
        (id) => {
            expect(issuePaths(stored({ id }))).toEqual([]);
        },
    );

    it("keeps the default message for an ID that breaks the pattern", () => {
        const parsed = CreateSecretSchema.safeParse(stored({ id: "Create" }));
        expect(parsed.success).toBe(false);
        expect(parsed.error?.issues[0]?.message).toContain(
            "Invalid string: must match pattern",
        );
    });

    it("publishes the reservation in the JSON schema", () => {
        const id = (z.toJSONSchema(SecretConfigSchema) as any).properties.id;
        expect(id.pattern).toBe(NEW_SECRET_ID_PATTERN.source);
        expect(new RegExp(id.pattern).test("create")).toBe(false);
        expect(new RegExp(id.pattern).test("crm")).toBe(true);
    });

    it("still lets a reference name a secret stored as create", () => {
        expect(SECRET_ID_PATTERN.test("create")).toBe(true);
        expect(SecretRefSchema.safeParse({ secretRef: "create" }).success).toBe(
            true,
        );
    });

    it("accepts a Vault source as a secret reference reads it", () => {
        expect(issuePaths(vault({}))).toEqual([]);
        expect(issuePaths(vault({ version: 3 }))).toEqual([]);
    });

    it.each([
        ["source.mount", { mount: "kv/eudiplo/root" }],
        ["source.mount", { mount: "" }],
        ["source.path", { path: "a//b" }],
        ["source.path", { path: "a#b" }],
        ["source.path", { path: "a@1" }],
        ["source.path", { path: "/a" }],
        ["source.path", { path: "a/" }],
        ["source.path", { path: "a b" }],
        ["source.key", { key: "k#x" }],
        ["source.key", { key: "k/x" }],
        ["source.version", { version: 0 }],
        ["source.version", { version: 1.5 }],
    ])("refuses at %s: %j", (path, source) => {
        expect(issuePaths(vault(source))).toContain(path);
    });

    it("refuses an env name that is no variable name", () => {
        const env = (name: string) => ({
            id: "crm",
            uses: [WEBHOOK],
            source: { type: "env", name },
        });
        expect(issuePaths(env("ACME__CRM_TOKEN"))).toEqual([]);
        expect(issuePaths(env("lower"))).toContain("source.name");
        expect(issuePaths(env("A-B"))).toContain("source.name");
    });

    it.each(["Upper", "with:colon", "-leading", "a".repeat(64), ""])(
        "refuses the ID %j",
        (id) => {
            expect(issuePaths(stored({ id }))).toContain("id");
        },
    );

    it("limits the value, the description and the destinations", () => {
        const value = (length: number) =>
            stored({ source: { type: "stored", value: "v".repeat(length) } });
        expect(issuePaths(value(16_384))).toEqual([]);
        expect(issuePaths(value(16_385))).toContain("source.value");

        expect(issuePaths(stored({ description: "d".repeat(500) }))).toEqual(
            [],
        );
        expect(issuePaths(stored({ description: "d".repeat(501) }))).toContain(
            "description",
        );

        const origins = (count: number) =>
            stored({
                destinations: Array.from(
                    { length: count },
                    (_, index) => `https://h${index}.example`,
                ),
            });
        expect(issuePaths(origins(20))).toEqual([]);
        expect(issuePaths(origins(21))).toContain("destinations");
    });

    it("needs a value, at least one known field and no unknown key", () => {
        expect(issuePaths(stored({ source: { type: "stored" } }))).toContain(
            "source.value",
        );
        expect(issuePaths(stored({ uses: [] }))).toContain("uses");
        expect(
            issuePaths(stored({ uses: ["PresentationConfig:name"] })),
        ).toContain("uses.0");
        expect(issuePaths(stored({ value: "v" }))).toContain("");
    });

    // A private key is named with a key reference: `d` is read once, when
    // the key chain is imported, so a secret's checks would not apply.
    it("refuses a client secret that is also meant for another field", () => {
        expect(issuePaths(stored({ uses: ["Client:secret"] }))).toEqual([]);
        expect(
            issuePaths(stored({ uses: ["Client:secret", WEBHOOK] })),
        ).toContain("uses");
    });

    it("refuses the private keys of key chains in uses", () => {
        for (const field of [
            "KeyChain:keySource.jwk.d",
            "KeyChain:keySource.activeJwk.d",
        ])
            expect(issuePaths(stored({ uses: [WEBHOOK, field] }))).toContain(
                "uses.1",
            );
    });
});

describe("UpdateSecretSchema", () => {
    it("takes a stored source without a value, and no ID", () => {
        const body = { uses: [WEBHOOK], source: { type: "stored" } };
        expect(UpdateSecretSchema.safeParse(body).success).toBe(true);
        expect(
            UpdateSecretSchema.safeParse({ ...body, id: "crm" }).success,
        ).toBe(false);
    });
});
