import { describe, expect, it } from "vitest";
import { effectiveRoles, Role } from "../roles/role.enum.js";
import {
    throwUsedByOtherSide,
    UsedByOtherSideException,
} from "../roles/used-by-other-side.exception.js";
import {
    assertManagesSides,
    sidesNotManagedBy,
    sidesOfKinds,
    soleSideManagedBy,
    UsedByOtherSideError,
} from "./configuration-side.js";

describe("sides of a tenant", () => {
    it("maps configuration kinds to their side, each side once", () => {
        expect(
            sidesOfKinds([
                "PresentationConfig",
                "CredentialConfig",
                "IssuanceConfig",
            ]),
        ).toEqual(["issuance", "presentation"]);
        expect(sidesOfKinds(["CredentialConfig", "IssuanceConfig"])).toEqual([
            "issuance",
        ]);
        expect(sidesOfKinds([])).toEqual([]);
    });

    it("counts a kind it does not know for both sides", () => {
        expect(sidesOfKinds(["CredentialConfig", "SomeNewConfig"])).toEqual([
            "issuance",
            "presentation",
        ]);
    });

    it.each([
        [[Role.Issuances], ["presentation"]],
        [[Role.Presentations], ["issuance"]],
        [[Role.Issuances, Role.Presentations], []],
        [effectiveRoles([Role.TenantAdmin]), []],
        // Reading a side or creating its sessions does not manage it.
        [
            [Role.Issuances, Role.PresentationRead, Role.PresentationRequest],
            ["presentation"],
        ],
        [undefined, ["issuance", "presentation"]],
    ])("with %j the caller does not manage %j", (roles, missing) => {
        expect(sidesNotManagedBy(roles, ["presentation", "issuance"])).toEqual(
            missing,
        );
    });

    it("refuses a change with 403, the missing side and its role", () => {
        expect(() =>
            assertManagesSides(
                "Trust list 'eu'",
                [Role.Issuances],
                ["issuance"],
            ),
        ).not.toThrow();

        let refused: unknown;
        try {
            assertManagesSides(
                "Trust list 'eu'",
                [Role.Issuances],
                ["issuance", "presentation"],
            );
        } catch (error) {
            refused = error;
        }
        expect(refused).toBeInstanceOf(UsedByOtherSideError);
        expect(refused).toMatchObject({
            sides: ["presentation"],
            requiredRoles: ["presentation:manage"],
        });

        let answered: unknown;
        try {
            throwUsedByOtherSide(refused);
        } catch (error) {
            answered = error;
        }
        expect(answered).toBeInstanceOf(UsedByOtherSideException);
        const exception = answered as UsedByOtherSideException;
        expect(exception.getStatus()).toBe(403);
        expect(exception.getResponse()).toEqual({
            code: "USED_BY_OTHER_SIDE",
            message:
                "Trust list 'eu' is used by the presentation side, so changing it needs presentation:manage as well (tenant:admin includes both)",
            sides: ["presentation"],
            requiredRoles: ["presentation:manage"],
        });
    });

    it("names another action than a change in the refusal", () => {
        expect(() =>
            assertManagesSides(
                'Webhook endpoint "hook"',
                [Role.IssuanceOffer],
                ["presentation"],
                "naming it in a credential offer",
            ),
        ).toThrow(
            'Webhook endpoint "hook" is used by the presentation side, so naming it in a credential offer needs presentation:manage as well (tenant:admin includes both)',
        );
    });

    it.each([
        [[Role.Issuances], "issuance"],
        [effectiveRoles([Role.Presentations]), "presentation"],
        // Its roles do not say which side a new resource is for.
        [[Role.Issuances, Role.Presentations], undefined],
        [effectiveRoles([Role.TenantAdmin]), undefined],
        // Creating sessions of a side does not manage it.
        [[Role.IssuanceOffer, Role.PresentationRequest], undefined],
        [[Role.Issuances, Role.PresentationRequest], "issuance"],
        [undefined, undefined],
    ])("with %j the caller manages only the side %j", (roles, side) => {
        expect(soleSideManagedBy(roles)).toBe(side);
    });

    it("leaves any other error as it is", () => {
        const other = new Error("other");
        expect(() => throwUsedByOtherSide(other)).toThrow(other);
    });
});
