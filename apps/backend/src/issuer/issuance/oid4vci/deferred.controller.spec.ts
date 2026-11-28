import { ConflictException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { CredentialOutlivesSigningCertificate } from "../../configuration/credentials/domain/signing-certificate-coverage.js";
import { DeferredController } from "./deferred.controller.js";

const user = { entity: { id: "tenant-1" } } as never;

describe("DeferredController", () => {
    it("answers 409 and leaves the transaction pending when the credential would outlive its signing certificate", async () => {
        const error = new CredentialOutlivesSigningCertificate(
            "attestation",
            1_800_003_600,
            new Date(1_800_000_000_000),
        );
        const controller = new DeferredController(
            { execute: vi.fn().mockRejectedValue(error) } as never,
            { execute: vi.fn() } as never,
        );

        const result = controller.completeDeferred(
            "transaction-1",
            { claims: {} } as never,
            user,
        );

        await expect(result).rejects.toBeInstanceOf(ConflictException);
        await expect(result).rejects.toThrow(/Rotate the key chain/);
    });

    it("passes other errors on unchanged", async () => {
        const error = new Error("boom");
        const controller = new DeferredController(
            { execute: vi.fn().mockRejectedValue(error) } as never,
            { execute: vi.fn() } as never,
        );

        await expect(
            controller.completeDeferred(
                "transaction-1",
                { claims: {} } as never,
                user,
            ),
        ).rejects.toBe(error);
    });
});
