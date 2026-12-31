import { ConflictException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { Role } from "../../auth/roles/role.enum.js";
import {
    PresentationConfigInUseError,
    type PresentationConfigReference,
} from "./domain/presentation-config-reference.js";
import { PresentationManagementController } from "./presentations.controller.js";

const references: PresentationConfigReference[] = [
    { kind: "OidcClient", id: "3f2b", description: "Shop" },
    { kind: "CredentialConfig", id: "card", description: "Card" },
];

async function refusedDelete(roles: Role[]) {
    const controller = Object.assign(
        Object.create(PresentationManagementController.prototype),
        {
            presentationConfigService: {
                deletePresentationConfig: vi
                    .fn()
                    .mockRejectedValue(
                        new PresentationConfigInUseError("pid", references),
                    ),
            },
        },
    ) as PresentationManagementController;
    const error = await controller
        .deleteConfiguration(
            "pid",
            { entity: { id: "tenant" }, roles } as any,
            {} as any,
        )
        .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    return (error as ConflictException).getResponse() as {
        errorCode: string;
        message: string;
        references: PresentationConfigReference[];
    };
}

describe("PresentationManagementController delete of a config in use", () => {
    it("names the configurations a caller with both read roles may see", async () => {
        const body = await refusedDelete([
            Role.PresentationRead,
            Role.IssuanceRead,
        ]);

        expect(body.errorCode).toBe("PRESENTATION_CONFIG_IN_USE");
        expect(body.references).toEqual(references);
        expect(body.message).toContain('"Shop"');
        expect(body.message).toContain('"card"');
    });

    it("only counts issuance configurations for a caller of the presentation side", async () => {
        const body = await refusedDelete([Role.PresentationRead]);

        expect(body.references).toEqual([
            references[0],
            { kind: "CredentialConfig" },
        ]);
        expect(body.message).toContain('"Shop"');
        expect(body.message).not.toMatch(/"card"|"Card"/);
        expect(body.message).toContain(Role.IssuanceRead);
    });
});
