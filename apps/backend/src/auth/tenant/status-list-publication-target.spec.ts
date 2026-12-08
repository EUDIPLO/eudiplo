import { describe, expect, test } from "vitest";
import { stubSecretReferences } from "../../../test/secrets/secret-test-sources.js";
import { SecretReferences } from "../../platform/secrets/application/secret-references.js";
import type { SecretResolver } from "../../platform/secrets/application/secret-resolver.js";
import { SecretReferenceRefusedError } from "../../platform/secrets/domain/secret-errors.js";
import { REDACTED_SECRET } from "../../shared/utils/write-only-secrets.util.js";
import {
    type StatusListPublication,
    StatusListPublicationSchema,
} from "./schemas/status-list-publication.schema.js";
import {
    assertStatusListPublicationTarget,
    redactStatusListPublication,
    restoreStatusListPublicationSecret,
    STATUS_LIST_PUBLICATION_SECRET_FIELD,
    statusListKeyPrefix,
    statusListPublicationFingerprint,
} from "./status-list-publication-target.js";

const TARGET: StatusListPublication = {
    type: "s3",
    endpoint: "https://s3.example",
    region: "eu-central-1",
    bucket: "status",
    accessKeyId: "AKIA",
    secretAccessKey: "secret",
};

const allowAll = { refusedUrl: () => undefined };

describe("status list publication target", () => {
    test("the schema refuses unsafe keys and URLs", () => {
        const parse = (patch: Record<string, unknown>) =>
            StatusListPublicationSchema.safeParse({ ...TARGET, ...patch })
                .success;
        expect(parse({})).toBe(true);
        expect(parse({ prefix: "a/b/" })).toBe(true);
        expect(parse({ prefix: "" })).toBe(true);
        expect(parse({ prefix: "/abs/" })).toBe(false);
        expect(parse({ prefix: "a/../" })).toBe(false);
        expect(parse({ prefix: "no-slash" })).toBe(false);
        expect(parse({ bucket: "Upper" })).toBe(false);
        expect(parse({ endpoint: "file:///etc" })).toBe(false);
        expect(parse({ publicBaseUrl: "https://cdn.example/base" })).toBe(true);
        expect(parse({ publicBaseUrl: "http://cdn.example" })).toBe(false);
        expect(parse({ publicBaseUrl: "https://cdn.example/" })).toBe(false);
        expect(parse({ publicBaseUrl: "https://cdn.example?x=1" })).toBe(false);
        expect(parse({ unknown: true })).toBe(false);
    });

    test("a redacted secret is kept only for the same endpoint and bucket", () => {
        const update = { ...TARGET, secretAccessKey: REDACTED_SECRET };
        expect(restoreStatusListPublicationSecret(update, TARGET)).toEqual(
            TARGET,
        );
        expect(() =>
            restoreStatusListPublicationSecret(update, undefined),
        ).toThrow("no value is stored");
        expect(() =>
            restoreStatusListPublicationSecret(
                { ...update, endpoint: "https://evil.example" },
                TARGET,
            ),
        ).toThrow("endpoint changes");
        expect(() =>
            restoreStatusListPublicationSecret(
                { ...update, bucket: "other" },
                TARGET,
            ),
        ).toThrow("bucket changes");
        // A new secret needs nothing stored.
        expect(restoreStatusListPublicationSecret(TARGET, undefined)).toBe(
            TARGET,
        );
    });

    test("responses show a reference but redact a literal secret", () => {
        expect(
            redactStatusListPublication(TARGET, () => false).secretAccessKey,
        ).toBe(REDACTED_SECRET);
        expect(
            redactStatusListPublication(TARGET, () => true).secretAccessKey,
        ).toBe("secret");
    });

    test("checks the endpoint against the outbound URL policy", async () => {
        await expect(
            assertStatusListPublicationTarget(
                new SecretReferences(),
                { refusedUrl: () => "Outbound URL must use HTTPS" },
                "t",
                TARGET,
            ),
        ).rejects.toThrow(
            "statusListPublication.endpoint: Outbound URL must use HTTPS",
        );
        await expect(
            assertStatusListPublicationTarget(
                new SecretReferences(),
                allowAll,
                "t",
                { ...TARGET, secretAccessKey: REDACTED_SECRET },
            ),
        ).rejects.toThrow("no value is stored");
    });

    test("checks a secret reference for the tenant, field and endpoint", async () => {
        const uses: unknown[] = [];
        const resolver = {
            check: (_value: string, use: unknown) => {
                uses.push(use);
                throw new SecretReferenceRefusedError(
                    "${vault:kv/x#y}",
                    "not granted",
                );
            },
        } as unknown as SecretResolver;
        await expect(
            assertStatusListPublicationTarget(
                new SecretReferences(resolver),
                allowAll,
                "acme",
                { ...TARGET, secretAccessKey: "${vault:kv/x#y}" },
            ),
        ).rejects.toThrow("statusListPublication.secretAccessKey");
        expect(uses).toEqual([
            {
                scope: { type: "tenant", tenantId: "acme" },
                field: STATUS_LIST_PUBLICATION_SECRET_FIELD,
                destination: "https://s3.example",
            },
        ]);
    });

    test("refuses a reference to the source of a secret of the tenant", async () => {
        const { secrets } = stubSecretReferences();
        secrets.trackSources({
            ownerOf: async (tenantId, reference) =>
                tenantId === "acme" &&
                reference.source === "vault" &&
                reference.path === "eudiplo/acme/s3"
                    ? "s3-key"
                    : undefined,
        });

        await expect(
            assertStatusListPublicationTarget(secrets, allowAll, "acme", {
                ...TARGET,
                secretAccessKey: "${vault:kv/eudiplo/acme/s3#key}",
            }),
        ).rejects.toThrow(
            /statusListPublication\.secretAccessKey: .*\{ "secretRef": "s3-key" \}/,
        );
        // Another reference of the tenant's own: only through a secret.
        await expect(
            assertStatusListPublicationTarget(secrets, allowAll, "acme", {
                ...TARGET,
                secretAccessKey: "${vault:kv/eudiplo/acme/other#key}",
            }),
        ).rejects.toThrow(
            /statusListPublication\.secretAccessKey: .*only through a secret of the tenant/,
        );
    });

    test("the fingerprint changes with the place, not the credentials", () => {
        const base = statusListPublicationFingerprint(TARGET);
        expect(
            statusListPublicationFingerprint({
                ...TARGET,
                secretAccessKey: "rotated",
                accessKeyId: "other",
            }),
        ).toBe(base);
        expect(
            statusListPublicationFingerprint({ ...TARGET, bucket: "b2" }),
        ).not.toBe(base);
        expect(
            statusListPublicationFingerprint({
                ...TARGET,
                prefix: "status-lists/",
            }),
        ).toBe(base);
        expect(statusListKeyPrefix(TARGET)).toBe("status-lists/");
    });
});
