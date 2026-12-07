import { describe, expect, it, vi } from "vitest";
import {
    secretSourceOwners,
    stubSecretReferences,
} from "../../../test/secrets/secret-test-sources.js";
import { SecretReferences } from "../secrets/application/secret-references.js";
import {
    SecretMissingError,
    SecretReferenceInvalidError,
    SecretReferenceRefusedError,
    SecretUnavailableError,
} from "../secrets/domain/secret-errors.js";
import { SecretValue } from "../secrets/domain/secret-value.js";
import {
    CLIENT_SECRET_FIELD,
    clientSecretValue,
    referenceWithoutPolicy,
} from "./client-secret-reference.js";
import {
    SecretFieldReferenceError,
    shownReference,
} from "./secret-field-reference.js";

describe("clientSecretValue", () => {
    const reference = "${env:ACME__CLIENT_SHOP_SECRET}";
    const withPolicy = (resolve: (value: string, use: unknown) => unknown) =>
        new SecretReferences({ resolve, check: vi.fn() } as any);

    it("gives a literal secret as it is, with or without a policy", async () => {
        await expect(
            clientSecretValue(new SecretReferences(), "acme", "shop", "s3cret"),
        ).resolves.toBe("s3cret");
        await expect(
            clientSecretValue(
                withPolicy(() => {
                    throw new Error("not read");
                }),
                "acme",
                "shop",
                "s3cret",
            ),
        ).resolves.toBe("s3cret");
    });

    it("reads a reference for the tenant's client secret field", async () => {
        const resolve = vi.fn(async () => new SecretValue("from-env"));
        await expect(
            clientSecretValue(withPolicy(resolve), "acme", "shop", reference),
        ).resolves.toBe("from-env");
        expect(resolve).toHaveBeenCalledWith(reference, {
            scope: { type: "tenant", tenantId: "acme" },
            field: CLIENT_SECRET_FIELD,
        });
    });

    it("refuses a reference to the source of a secret of the tenant", async () => {
        // Not named `vault`: the references below are literal text, not templates.
        const { secrets, vault: stub } = stubSecretReferences();
        stub.values.set("kv/eudiplo/acme/shop#secret", "from-vault");
        secrets.trackSources(
            secretSourceOwners({
                acme: { shop: "${vault:kv/eudiplo/acme/shop#secret}" },
            }),
        );

        await expect(
            clientSecretValue(
                secrets,
                "acme",
                "shop",
                "${vault:kv/eudiplo/acme/shop#secret}",
            ),
        ).rejects.toThrow(/^Client 'shop': .*\{ "secretRef": "shop" \}/);
        expect(stub.reads).toBe(0);
    });

    it("refuses a reference without a policy instead of keeping its text as the secret", async () => {
        await expect(
            clientSecretValue(
                new SecretReferences(),
                "acme",
                "shop",
                reference,
            ),
        ).rejects.toThrow(
            new SecretFieldReferenceError(
                "Client 'shop': The env secret reference at /spec/secret is read only under a secret policy (secret-policy.json in CONFIG_FOLDER). Set a secret policy that grants it, or replace it with the value.",
            ),
        );
    });

    it("never repeats the text without a policy, which may be a literal secret", async () => {
        for (const text of [reference, "${vault:kv/s3cret-literal}"]) {
            const refusal = clientSecretValue(
                new SecretReferences(),
                "acme",
                "shop",
                text,
            );
            await expect(refusal).rejects.toBeInstanceOf(
                SecretFieldReferenceError,
            );
            await expect(refusal).rejects.not.toThrow(text);
            await expect(refusal).rejects.not.toThrow("ACME__");
            await expect(refusal).rejects.not.toThrow("s3cret-literal");
        }
    });

    it("names a malformed reference by its source and fault while a policy is set", async () => {
        const malformed = "${vault:kv/s3cret-literal}";
        const refusal = clientSecretValue(
            withPolicy(async () => {
                throw new SecretReferenceInvalidError(
                    "a vault reference names the key inside the secret after #",
                );
            }),
            "acme",
            "shop",
            malformed,
        );
        await expect(refusal).rejects.toBeInstanceOf(SecretFieldReferenceError);
        await expect(refusal).rejects.toThrow(
            "Client 'shop': a malformed vault reference (a vault reference names the key inside the secret after #)",
        );
        await expect(refusal).rejects.not.toThrow("s3cret-literal");
        expect(shownReference(malformed)).not.toContain("s3cret-literal");
        expect(shownReference("plain")).toBeUndefined();
    });

    it.each([
        [
            "refused",
            new SecretReferenceRefusedError(
                reference,
                "outside the namespaces of tenant 'other'",
            ),
            `Client 'shop': ${reference} is refused`,
        ],
        [
            "missing",
            new SecretMissingError(reference),
            `Client 'shop': ${reference} has no value in its source`,
        ],
        [
            "unavailable",
            new SecretUnavailableError(reference),
            `Client 'shop': ${reference} cannot be read`,
        ],
        [
            "invalid",
            new SecretReferenceInvalidError("the source rejects it"),
            `Client 'shop': ${reference}`,
        ],
    ])(
        "maps a %s reference to an error naming the client and the reference",
        async (_case, cause, message) => {
            const refusal = clientSecretValue(
                withPolicy(async () => {
                    throw cause;
                }),
                "other",
                "shop",
                reference,
            );
            await expect(refusal).rejects.toBeInstanceOf(
                SecretFieldReferenceError,
            );
            await expect(refusal).rejects.toThrow(message);
        },
    );

    it("rethrows any other error unchanged", async () => {
        const failure = new TypeError("database is down");
        await expect(
            clientSecretValue(
                withPolicy(async () => {
                    throw failure;
                }),
                "acme",
                "shop",
                reference,
            ),
        ).rejects.toBe(failure);
    });

    it("names no reason for a reference while a policy is set, nor for text", () => {
        expect(
            referenceWithoutPolicy(
                withPolicy(vi.fn()),
                reference,
                "/spec/secret",
            ),
        ).toBe(undefined);
        expect(
            referenceWithoutPolicy(
                new SecretReferences(),
                "plain",
                "/spec/secret",
            ),
        ).toBeUndefined();
    });
});
