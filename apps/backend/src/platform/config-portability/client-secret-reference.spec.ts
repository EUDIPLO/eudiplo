import { describe, expect, it, vi } from "vitest";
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
    SecretFieldReferenceError,
    shownReference,
} from "./client-secret-reference.js";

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
                `Client 'shop': ${reference} is a secret reference, which is read only while SECRET_POLICY_FILE is set. Set a secret policy that grants it, or replace it with the value.`,
            ),
        );
    });

    it("never repeats a malformed reference, which may be a literal secret", async () => {
        const malformed = "${vault:kv/s3cret-literal}";
        const refusal = clientSecretValue(
            new SecretReferences(),
            "acme",
            "shop",
            malformed,
        );
        await expect(refusal).rejects.toBeInstanceOf(SecretFieldReferenceError);
        await expect(refusal).rejects.toThrow(
            "a malformed vault reference (a vault reference names the key inside the secret after #)",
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
        expect(referenceWithoutPolicy(withPolicy(vi.fn()), reference)).toBe(
            undefined,
        );
        expect(
            referenceWithoutPolicy(new SecretReferences(), "plain"),
        ).toBeUndefined();
    });
});
