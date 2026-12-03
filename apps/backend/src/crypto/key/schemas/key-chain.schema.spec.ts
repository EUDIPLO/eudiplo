import { describe, expect, it } from "vitest";
import { KeyUsageType } from "../types/key-usage-type.js";
import {
    KeyChainCreateSchema,
    KeyChainImportSchema,
} from "./key-chain.schema.js";

describe("KeyChainCreateSchema rotation policy", () => {
    const create = (rotationPolicy: Record<string, unknown>) =>
        KeyChainCreateSchema.safeParse({
            usageType: KeyUsageType.Attestation,
            type: "standalone",
            rotationPolicy,
        });

    it("requires intervalDays when rotation is enabled", () => {
        const result = create({ enabled: true });

        expect(result.success).toBe(false);
        expect(result.error?.issues).toEqual([
            expect.objectContaining({
                path: ["rotationPolicy", "intervalDays"],
                message: "intervalDays is required when rotation is enabled.",
            }),
        ]);
    });

    it.each([
        { enabled: true, intervalDays: 90 },
        { enabled: false },
        { enabled: false, certValidityDays: 365 },
    ])("accepts %o", (rotationPolicy) => {
        expect(create(rotationPolicy).success).toBe(true);
    });

    it("still rejects unknown rotation policy fields", () => {
        expect(create({ enabled: false, unknown: true }).success).toBe(false);
    });
});

describe("credentialHeaders", () => {
    const create = (usageType: KeyUsageType, credentialHeaders: unknown) =>
        KeyChainCreateSchema.safeParse({
            usageType,
            type: "standalone",
            credentialHeaders,
        });

    it("accepts x5u and thumbprint on an attestation key chain", () => {
        expect(
            create(KeyUsageType.Attestation, { x5u: true, thumbprint: true })
                .success,
        ).toBe(true);
    });

    it("refuses them on a key chain that signs no credentials", () => {
        const result = create(KeyUsageType.Access, {
            x5u: true,
            thumbprint: true,
        });
        expect(result.success).toBe(false);
        expect(result.error?.issues[0].path).toEqual(["credentialHeaders"]);
    });

    it("refuses x5u without the thumbprint that binds it", () => {
        const result = create(KeyUsageType.Attestation, { x5u: true });
        expect(result.success).toBe(false);
        expect(result.error?.issues[0].path).toEqual([
            "credentialHeaders",
            "thumbprint",
        ]);
    });

    it("refuses unknown header names", () => {
        expect(create(KeyUsageType.Attestation, { x5c: false }).success).toBe(
            false,
        );
    });

    it("is accepted in imports of attestation key chains only", () => {
        expect(
            KeyChainImportSchema.safeParse({
                usageType: KeyUsageType.Attestation,
                keyPem: "x",
                credentialHeaders: { thumbprint: true },
            }).success,
        ).toBe(true);
        expect(
            KeyChainImportSchema.safeParse({
                usageType: KeyUsageType.StatusList,
                keyPem: "x",
                credentialHeaders: { thumbprint: true },
            }).success,
        ).toBe(false);
    });
});
