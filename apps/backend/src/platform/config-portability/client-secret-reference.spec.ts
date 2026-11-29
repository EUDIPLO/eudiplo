import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { SecretReferences } from "../secrets/application/secret-references.js";
import { SecretReferenceRefusedError } from "../secrets/domain/secret-errors.js";
import { SecretValue } from "../secrets/domain/secret-value.js";
import {
    CLIENT_SECRET_FIELD,
    clientSecretValue,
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
            /Client 'shop' names \$\{env:ACME__CLIENT_SHOP_SECRET\}.*SECRET_POLICY_FILE/,
        );
    });

    it("names the client and the reference when the policy refuses it, never a value", async () => {
        const refusal = clientSecretValue(
            withPolicy(async () => {
                throw new SecretReferenceRefusedError(
                    reference,
                    "outside the namespaces of tenant 'other'",
                );
            }),
            "other",
            "shop",
            reference,
        );
        await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
        await expect(refusal).rejects.toThrow(
            `Client 'shop': ${reference} is refused`,
        );
    });
});
