import { describe, expect, it } from "vitest";
import type { ClaimFieldDefinition } from "../utils/types.js";
import { typeMetadataClaimProblems } from "./type-metadata-claims.js";

const fields = [
    { path: ["iban"], type: "string", disclosable: true, mandatory: true },
    { path: ["holder"], type: "string" },
    {
        path: ["nationalities"],
        type: "array",
        children: [{ path: ["code"], type: "string", disclosable: true }],
    },
    {
        path: ["address"],
        type: "object",
        disclosable: true,
        children: [{ path: ["city"], type: "string", disclosable: true }],
    },
] as ClaimFieldDefinition[];

describe("typeMetadataClaimProblems", () => {
    it("accepts claim metadata that matches the fields", () => {
        expect(
            typeMetadataClaimProblems(fields, [
                { path: ["iban"], sd: "always", mandatory: true },
                { path: ["holder"], sd: "never" },
                { path: ["address", "city"], sd: "always" },
                { path: ["unknown"], sd: "never" },
                { path: ["holder"], sd: "allowed" },
                { path: ["nationalities", null, "code"], sd: "always" },
                { path: ["nationalities", 0, "code"], sd: "always" },
            ]),
        ).toEqual([]);
    });

    it("refuses sd and mandatory values the configuration does not issue", () => {
        expect(
            typeMetadataClaimProblems(fields, [
                { path: ["holder"], sd: "always" },
                { path: ["iban"], sd: "never" },
                { path: ["holder"], mandatory: true },
                { path: ["unknown"], sd: "always" },
                { path: ["unknown"], mandatory: true },
            ]),
        ).toEqual([
            {
                path: [0, "sd"],
                message:
                    "sd is always, but the field with this path is not disclosable.",
            },
            {
                path: [1, "sd"],
                message:
                    "sd is never, but the field with this path is disclosable.",
            },
            {
                path: [2, "mandatory"],
                message:
                    "mandatory is true, but the field with this path is not mandatory, so the claim can be missing.",
            },
            {
                path: [3, "sd"],
                message:
                    "sd is always, but no field has this path, so the claim is not disclosable.",
            },
            {
                path: [4, "mandatory"],
                message:
                    "mandatory is true, but no field has this path, so the claim can be missing.",
            },
        ]);
    });

    it("has nothing to check without claim metadata", () => {
        expect(typeMetadataClaimProblems(fields, undefined)).toEqual([]);
    });
});
