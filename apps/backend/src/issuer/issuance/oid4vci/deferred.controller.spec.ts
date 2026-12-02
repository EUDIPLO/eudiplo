import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { CredentialSigningFailed } from "../../configuration/credentials/domain/credential-signing-failed.js";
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

    it("answers 503 without the signing service's error when signing fails; the transaction stays pending", async () => {
        const controller = new DeferredController(
            {
                execute: vi
                    .fn()
                    .mockRejectedValue(
                        new CredentialSigningFailed(new Error("HSM slot 3")),
                    ),
            } as never,
            { execute: vi.fn() } as never,
        );

        const result = controller.completeDeferred(
            "transaction-1",
            { claims: {} } as never,
            user,
        );

        await expect(result).rejects.toBeInstanceOf(
            ServiceUnavailableException,
        );
        await expect(result).rejects.toThrow(/stays pending/);
        await expect(result).rejects.not.toThrow(/HSM/);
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
