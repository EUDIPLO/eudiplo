import { describe, expect, it, vi } from "vitest";
import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import type { SessionData } from "../../../../../session/domain/session-data.js";
import { assertNoDisabledGrant } from "./assert-no-disabled-grant.js";

const ports = (disabled: string[], offered: string[] | Error) => ({
    sessions: {
        getForTenant: vi.fn(async () => {
            if (offered instanceof Error) throw offered;
            return { credentialConfigurationIds: offered } as SessionData;
        }),
    },
    disabledConfigurations: {
        disabledAmong: async (_tenantId: string, ids: readonly string[]) =>
            ids.filter((id) => disabled.includes(id)),
    },
});
const session = {
    issuerState: "issuance-1",
    authorizationDetails: [
        { type: "openid_credential", credential_configuration_id: "granted" },
    ],
};

describe("assertNoDisabledGrant", () => {
    it.each([
        ["sealed in the refresh token", "sealed"],
        ["of the offer", "offered"],
        ["of the authorization_details", "granted"],
    ])("refuses a disabled configuration %s", async (_, id) => {
        await expect(
            assertNoDisabledGrant(
                ports([id], ["offered"]),
                "tenant-1",
                session,
                "refresh_token",
                ["sealed"],
            ),
        ).rejects.toMatchObject({
            code: "invalid_grant",
            message: `The refresh_token cannot be used: credential configuration '${id}' is disabled`,
        });
    });

    it("names an authorization code as the grant", async () => {
        await expect(
            assertNoDisabledGrant(
                ports(["granted"], []),
                "tenant-1",
                session,
                "code",
            ),
        ).rejects.toMatchObject({
            code: "invalid_grant",
            message:
                "The authorization grant cannot be used: credential configuration 'granted' is disabled",
        });
    });

    it("passes when all are enabled, also after the session was deleted", async () => {
        for (const offered of [["offered"], new SessionNotFound()])
            await expect(
                assertNoDisabledGrant(
                    ports(["other"], offered),
                    "tenant-1",
                    session,
                    "code",
                ),
            ).resolves.toBeUndefined();
    });

    it("does not skip the check when the session cannot be read", async () => {
        await expect(
            assertNoDisabledGrant(
                ports([], new Error("database down")),
                "tenant-1",
                session,
                "code",
            ),
        ).rejects.toThrow("database down");
    });
});
