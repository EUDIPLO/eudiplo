import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { describe, expect, it, vi } from "vitest";
import { rolesAllow } from "../../../test/roles-guard.js";
import type { AccessAuditService } from "../../audit-log/access-audit.service.js";
import { Secured } from "../secure.decorator.js";
import { Role } from "./role.enum.js";
import { RolesGuard } from "./roles.guard.js";

@Secured([Role.Registrar])
class ExampleController {
    inherited() {}

    @Secured([Role.Issuances, Role.Presentations])
    anyOf() {}

    @Secured([Role.Issuances, Role.Registrar], { match: "all" })
    allOf() {}

    @Secured([])
    anyOfNothing() {}

    @Secured([], { match: "all" })
    allOfNothing() {}
}

class OpenController {
    open() {}
}

describe("RolesGuard", () => {
    it.each([
        [[Role.Issuances], true],
        [[Role.Presentations], true],
        [[Role.Registrar], false],
        [[], false],
    ])("accepts any listed role by default: %j -> %s", (roles, allowed) => {
        expect(rolesAllow(ExampleController, "anyOf", roles)).toBe(allowed);
    });

    it.each([
        [[Role.Issuances, Role.Registrar], true],
        [[Role.Issuances, Role.Registrar, Role.Clients], true],
        [[Role.Issuances], false],
        [[Role.Registrar], false],
        [[], false],
    ])("needs every listed role with match all: %j -> %s", (roles, allowed) => {
        expect(rolesAllow(ExampleController, "allOf", roles)).toBe(allowed);
    });

    it.each(["anyOfNothing", "allOfNothing"] as const)(
        "denies an empty role list: %s",
        (handler) => {
            expect(
                rolesAllow(ExampleController, handler, [Role.Registrar]),
            ).toBe(false);
        },
    );

    it("falls back to the controller roles", () => {
        expect(
            rolesAllow(ExampleController, "inherited", [Role.Registrar]),
        ).toBe(true);
        expect(
            rolesAllow(ExampleController, "inherited", [Role.Issuances]),
        ).toBe(false);
    });

    it("lets a handler without roles through", () => {
        expect(rolesAllow(OpenController, "open", [])).toBe(true);
    });
});

describe("RolesGuard denial audit", () => {
    function contextFor(user: unknown) {
        return {
            getHandler: () => ExampleController.prototype.anyOf,
            getClass: () => ExampleController,
            switchToHttp: () => ({
                getRequest: () => ({
                    method: "GET",
                    route: { path: "/api/example" },
                    headers: { "x-request-id": "req-1" },
                    user,
                }),
            }),
        } as unknown as ExecutionContext;
    }

    it("records a missing role in the caller's tenant", async () => {
        const recordDenial = vi.fn().mockResolvedValue(undefined);
        const guard = new RolesGuard(new Reflector(), {
            recordDenial,
        } as unknown as AccessAuditService);

        const allowed = await guard.canActivate(
            contextFor({
                roles: [Role.Registrar],
                entity: { id: "tenant-a" },
                subject: "reader",
                client: { clientId: "reader" },
            }),
        );

        expect(allowed).toBe(false);
        expect(recordDenial).toHaveBeenCalledWith({
            tenantId: "tenant-a",
            actor: { type: "client", id: "reader", display: "reader" },
            status: 403,
            method: "GET",
            route: "/api/example",
            reason: `Missing role: one of ${Role.Issuances}, ${Role.Presentations}`,
            requestMeta: { requestId: "req-1" },
        });
    });

    it("records nothing for an allowed call or a caller without a tenant", async () => {
        const recordDenial = vi.fn().mockResolvedValue(undefined);
        const guard = new RolesGuard(new Reflector(), {
            recordDenial,
        } as unknown as AccessAuditService);

        expect(
            await guard.canActivate(
                contextFor({
                    roles: [Role.Issuances],
                    entity: { id: "tenant-a" },
                }),
            ),
        ).toBe(true);
        expect(
            await guard.canActivate(contextFor({ roles: [Role.Registrar] })),
        ).toBe(false);
        expect(recordDenial).not.toHaveBeenCalled();
    });
});
