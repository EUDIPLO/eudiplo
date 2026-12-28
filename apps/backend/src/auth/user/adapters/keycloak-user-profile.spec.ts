import { Logger } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeycloakUsersProvider } from "./keycloak-users.service.js";

const { users, token } = vi.hoisted(() => ({
    users: { getProfile: vi.fn(), updateProfile: vi.fn() },
    // {"exp":4102444800}
    token: "eyJhbGciOiJub25lIn0.eyJleHAiOjQxMDI0NDQ4MDB9.",
}));

vi.mock("@keycloak/keycloak-admin-client", () => ({
    default: class {
        users = users;
        auth = vi.fn();
        getAccessToken = vi.fn().mockResolvedValue(token);
    },
}));

const username = { name: "username", permissions: { edit: ["admin", "user"] } };

const mark = { name: "eudiplo_created", permissions: { edit: ["admin"] } };

/** Starts the adapter in a realm with this declaration of `tenant_id`. */
async function start(
    declaration: Record<string, unknown> | undefined,
    profile: Record<string, unknown> = {},
    others: object[] = [username, mark],
) {
    users.getProfile.mockResolvedValue({
        groups: [{ name: "user-metadata" }],
        ...profile,
        attributes: [
            ...others,
            ...(declaration ? [{ name: "tenant_id", ...declaration }] : []),
        ],
    });
    await new KeycloakUsersProvider({
        getOrThrow: () => "https://kc.example/realms/eudiplo",
    } as unknown as ConfigService).onModuleInit();
}

/** `tenant_id` had this edit permission, everything else stays. */
const rewritten = (declaration: Record<string, unknown>) => ({
    groups: [{ name: "user-metadata" }],
    attributes: [username, mark, { name: "tenant_id", ...declaration }],
});

describe("KeycloakUsersProvider: the tenant_id attribute at startup", () => {
    const warn = vi.spyOn(Logger.prototype, "warn");

    beforeEach(() => {
        vi.useFakeTimers();
        vi.resetAllMocks();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("asks to check the tenants when users could set the undeclared attribute", async () => {
        await start(undefined, { unmanagedAttributePolicy: "ENABLED" });

        expect(users.updateProfile).toHaveBeenCalledOnce();
        expect(warn).toHaveBeenCalledExactlyOnceWith(
            expect.stringMatching(/Declared .*'tenant_id'.*check in Keycloak/),
        );
    });

    it.each([undefined, "ADMIN_EDIT"])(
        "declares it for admins only when the realm does not (unmanaged attributes: %s)",
        async (unmanagedAttributePolicy) => {
            await start(undefined, { unmanagedAttributePolicy });

            expect(users.updateProfile).toHaveBeenCalledWith({
                ...rewritten({
                    displayName: "Tenant ID",
                    multivalued: false,
                    permissions: { view: ["admin"], edit: ["admin"] },
                }),
                unmanagedAttributePolicy,
            });
            expect(warn).not.toHaveBeenCalled();
        },
    );

    it.each([
        ["admins only", { view: ["admin", "user"], edit: ["admin"] }],
        ["admins only, without a view permission", { edit: ["admin"] }],
    ])("leaves a declaration that %s may edit", async (_name, permissions) => {
        await start({ permissions });

        expect(users.updateProfile).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
    });

    it.each([["user"], ["admin", "user"]])(
        "takes the edit permission from users and keeps the other settings (%s, %s)",
        async (...edit) => {
            const settings = {
                displayName: "Organization",
                validations: { length: { max: 40 } },
                selector: { scopes: ["profile"] },
                annotations: { hint: "yes" },
            };
            await start({
                ...settings,
                permissions: { view: ["user"], edit: edit.filter(Boolean) },
            });

            expect(users.updateProfile).toHaveBeenCalledExactlyOnceWith(
                rewritten({
                    ...settings,
                    permissions: { view: ["user"], edit: ["admin"] },
                }),
            );
            expect(warn).toHaveBeenCalledExactlyOnceWith(
                expect.stringMatching(
                    /'tenant_id' from '.*user' to 'admin'.*check in Keycloak/,
                ),
            );
        },
    );

    // Keycloak then drops the tenant EUDIPLO sets on a user.
    it.each([
        ["no permissions", {}, { edit: ["admin"] }],
        [
            "nobody as editor",
            { permissions: { view: ["admin"], edit: [] } },
            { view: ["admin"], edit: ["admin"] },
        ],
    ])(
        "lets admins edit it when the declaration has %s",
        async (_name, declaration, permissions) => {
            await start(declaration);

            expect(users.updateProfile).toHaveBeenCalledWith(
                rewritten({ permissions }),
            );
            expect(warn).toHaveBeenCalledExactlyOnceWith(
                expect.stringMatching(
                    /from 'nobody' to 'admin'(?!.*check in Keycloak)/,
                ),
            );
        },
    );

    it("does not start when it cannot declare the attribute", async () => {
        users.updateProfile.mockRejectedValue(new Error("HTTP 403"));

        await expect(
            start(undefined, { unmanagedAttributePolicy: "ENABLED" }),
        ).rejects.toThrow(/could not declare .*'tenant_id'/);
        expect(warn).not.toHaveBeenCalled();
    });

    it("does not start when it cannot take the edit permission from users", async () => {
        users.updateProfile.mockRejectedValue(new Error("HTTP 403"));

        await expect(
            start({ permissions: { edit: ["admin", "user"] } }),
        ).rejects.toThrow(
            /may be edited by: admin, user\..*set "Who can edit\?" to Admin only/,
        );
    });

    it("starts when it cannot repair a declaration that nobody may edit", async () => {
        users.updateProfile.mockRejectedValue(new Error("HTTP 403"));

        await start({ permissions: { edit: [] } });

        expect(warn).toHaveBeenCalledExactlyOnceWith(
            expect.stringMatching(
                /does not keep the tenant.*HTTP 403.*set "Who can edit\?" to Admin only/,
            ),
        );
    });

    // Without the scope, Keycloak applies the policy for unmanaged attributes.
    describe("enabled only for some client scopes", () => {
        const selector = { scopes: ["phone"] };
        const unmanaged = { unmanagedAttributePolicy: "ENABLED" };

        it.each([undefined, "ADMIN_VIEW", "ADMIN_EDIT"])(
            "starts with the unmanaged attribute policy %s",
            async (unmanagedAttributePolicy) => {
                await start(
                    { permissions: { edit: ["admin"] }, selector },
                    { unmanagedAttributePolicy },
                );

                expect(warn).not.toHaveBeenCalled();
                expect(users.updateProfile).not.toHaveBeenCalled();
            },
        );

        it("does not start when users can edit unmanaged attributes", async () => {
            await expect(
                start(
                    { permissions: { edit: ["admin"] }, selector },
                    unmanaged,
                ),
            ).rejects.toThrow(/set "Enabled when" to Always/);
            expect(users.updateProfile).not.toHaveBeenCalled();
        });

        it.each([
            ["accepted", () => users.updateProfile.mockResolvedValue({})],
            [
                "refused",
                () => users.updateProfile.mockRejectedValue(new Error("403")),
            ],
        ])(
            "does not start after a repair of the edit permission that Keycloak %s",
            async (_name, prepare) => {
                prepare();

                await expect(
                    start({ permissions: { edit: [] }, selector }, unmanaged),
                ).rejects.toThrow(/set "Enabled when" to Always/);
            },
        );
    });

    it("starts when an unscoped attribute meets the policy for unmanaged ones", async () => {
        await start(
            { permissions: { edit: ["admin"] } },
            { unmanagedAttributePolicy: "ENABLED" },
        );

        expect(warn).not.toHaveBeenCalled();
    });
});

describe("KeycloakUsersProvider: the mark of its accounts at startup", () => {
    const error = vi.spyOn(Logger.prototype, "error");
    const warn = vi.spyOn(Logger.prototype, "warn");
    const tenant = { permissions: { edit: ["admin"] } };

    beforeEach(() => {
        vi.useFakeTimers();
        vi.resetAllMocks();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("declares it for admins only and keeps the rest of the profile", async () => {
        await start(tenant, {}, [username]);

        expect(users.updateProfile).toHaveBeenCalledExactlyOnceWith({
            groups: [{ name: "user-metadata" }],
            attributes: [
                username,
                { name: "tenant_id", ...tenant },
                {
                    name: "eudiplo_created",
                    displayName: "Created by EUDIPLO",
                    multivalued: false,
                    permissions: { view: ["admin"], edit: ["admin"] },
                },
            ],
        });
    });

    it("leaves a realm that declares it", async () => {
        await start(tenant);

        expect(users.updateProfile).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
    });

    it.each([
        ["admin, user", ["admin", "user"]],
        ["nobody", []],
    ])("warns when it may be edited by: %s", async (editors, edit) => {
        await start(tenant, {}, [
            username,
            { name: "eudiplo_created", permissions: { edit } },
        ]);

        expect(users.updateProfile).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining(`may be edited by: ${editors}.`),
        );
    });

    it("starts without it when Keycloak refuses to declare it", async () => {
        users.updateProfile.mockRejectedValue(new Error("HTTP 403"));

        await start(tenant, {}, [username]);

        expect(error).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining("manage-realm"),
            expect.anything(),
        );
    });
});
