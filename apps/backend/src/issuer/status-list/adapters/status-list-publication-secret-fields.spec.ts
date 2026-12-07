import { describe, expect, it, vi } from "vitest";
import { SecretUsage } from "../../../platform/secrets/tenant-secrets/application/secret-usage.js";
import { StatusListPublicationSecretFields } from "./status-list-publication-secret-fields.js";

describe("StatusListPublicationSecretFields", () => {
    const setup = (statusListPublication: unknown) => {
        const usage = new SecretUsage();
        const findOne = vi.fn(async ({ where }: { where: { id: string } }) =>
            where.id === "acme" ? { id: "acme", statusListPublication } : null,
        );
        new StatusListPublicationSecretFields(
            { findOne } as any,
            usage,
        ).onModuleInit();
        return usage;
    };

    it("lists the secret access key of the publication target", async () => {
        const usage = setup({
            endpoint: "https://s3.example",
            secretAccessKey: "${env:EUDIPLO_ACME__S3_KEY}",
        });

        expect(
            await usage.namingSource("acme", "env:EUDIPLO_ACME__S3_KEY"),
        ).toEqual([
            {
                kind: "Tenant",
                id: "acme",
                property: "statusListPublication",
                description:
                    "the tenant's status list publication target (statusListPublication.secretAccessKey)",
                value: "${env:EUDIPLO_ACME__S3_KEY}",
            },
        ]);
    });

    it("lists only the tenant's own key", async () => {
        const usage = setup({
            endpoint: "https://s3.example",
            secretAccessKey: "${env:EUDIPLO_ACME__S3_KEY}",
        });

        expect(
            await usage.namingSource("other", "env:EUDIPLO_ACME__S3_KEY"),
        ).toEqual([]);
    });

    it("lists nothing for a tenant without a target", async () => {
        expect(
            await setup(null).namingSource("acme", "env:EUDIPLO_ACME__S3_KEY"),
        ).toEqual([]);
    });
});
