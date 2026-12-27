import { ForbiddenException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { effectiveRoles, Role } from "./role.enum.js";
import { assertMayChangeSharedResource } from "./shared-resource-access.js";

const change = (
    roles: string[] | undefined,
    ...sides: ("issuance" | "presentation")[]
) => assertMayChangeSharedResource(roles, 'Trust list "pid"', sides);

describe("assertMayChangeSharedResource", () => {
    it.each([
        [Role.Issuances, "presentation", "presentations", Role.Presentations],
        [Role.Presentations, "issuance", "issuance", Role.Issuances],
    ] as const)(
        "refuses %s for a resource used for %s",
        (role, side, usedFor, missing) => {
            const attempt = () => change(effectiveRoles([role]), side);
            expect(attempt).toThrow(ForbiddenException);
            expect(attempt).toThrow(
                `Trust list "pid" is used for ${usedFor}, so this also needs the role ${missing}.`,
            );
        },
    );

    it("refuses either role alone for a resource both sides use", () => {
        expect(() =>
            change([Role.Issuances], "issuance", "presentation"),
        ).toThrow(Role.Presentations);
        expect(() =>
            change([Role.Presentations], "issuance", "presentation"),
        ).toThrow(Role.Issuances);
    });

    it("accepts the role of the only side that uses it, both roles and tenant:admin", () => {
        for (const [roles, ...sides] of [
            [[Role.Issuances], "issuance"],
            [[Role.Presentations], "presentation"],
            [[Role.Issuances, Role.Presentations], "issuance", "presentation"],
            [effectiveRoles([Role.TenantAdmin]), "issuance", "presentation"],
        ] as const) {
            expect(() => change([...roles], ...sides)).not.toThrow();
        }
    });

    it("leaves an unreferenced resource to the roles of the route", () => {
        expect(() => change([Role.Issuances])).not.toThrow();
        expect(() => change([Role.Presentations])).not.toThrow();
    });

    it("refuses a token without roles", () => {
        expect(() => change(undefined, "issuance")).toThrow(ForbiddenException);
    });
});
