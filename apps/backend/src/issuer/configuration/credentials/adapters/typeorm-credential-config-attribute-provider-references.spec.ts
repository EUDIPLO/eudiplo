import { describe, expect, it, vi } from "vitest";
import { TypeOrmCredentialConfigAttributeProviderReferences } from "./typeorm-credential-config-attribute-provider-references.js";

describe("TypeOrmCredentialConfigAttributeProviderReferences", () => {
    it("returns the tenant's credential configs that name the provider", async () => {
        const repository = {
            find: vi
                .fn()
                .mockResolvedValueOnce([
                    { id: "mdl", description: null },
                    { id: "pid", description: "PID" },
                ])
                .mockResolvedValueOnce([]),
        };
        const source = new TypeOrmCredentialConfigAttributeProviderReferences(
            repository as any,
        );

        const found = await source.findReferences("acme", "crm");

        expect(repository.find).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { tenantId: "acme", attributeProviderId: "crm" },
            }),
        );
        expect(found).toEqual([
            { kind: "CredentialConfig", id: "mdl", description: undefined },
            { kind: "CredentialConfig", id: "pid", description: "PID" },
        ]);
    });

    it("also returns configs whose claim source rules name the provider", async () => {
        const rules = (type: string, id: string) => ({
            claims: [{ path: ["a"], sources: [{ type, id }] }],
        });
        const repository = {
            find: vi
                .fn()
                .mockResolvedValueOnce([{ id: "pid", description: null }])
                .mockResolvedValueOnce([
                    {
                        id: "address",
                        description: null,
                        claimSources: rules("attributeProvider", "crm"),
                    },
                    {
                        id: "other",
                        claimSources: rules("attributeProvider", "else"),
                    },
                    {
                        id: "register",
                        claimSources: rules("etsi-119478", "crm"),
                    },
                    {
                        id: "pid",
                        claimSources: rules("attributeProvider", "crm"),
                    },
                ]),
        };
        const source = new TypeOrmCredentialConfigAttributeProviderReferences(
            repository as any,
        );
        const found = await source.findReferences("acme", "crm");
        expect(found.map((reference) => reference.id)).toEqual([
            "address",
            "pid",
        ]);
    });
});
