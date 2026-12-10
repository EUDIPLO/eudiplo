import { describe, expect, it, vi } from "vitest";
import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import {
    checkedPushedAuthorizationOffer,
    requestedCredentialConfigurations,
} from "./requested-credential-configurations.js";
import { InvalidIssuerState } from "./resolve-issuer-state.js";

const details = (...ids: string[]) =>
    ids.map((id) => ({
        type: "openid_credential",
        credential_configuration_id: id,
    }));

/** Port that knows `known` as the tenant's enabled configurations. */
const knowing = (...known: string[]) => ({
    unknownAmong: vi.fn(async (_tenantId: string, ids: readonly string[]) =>
        ids.filter((id) => !known.includes(id)),
    ),
});

describe("requestedCredentialConfigurations", () => {
    it("returns the named configurations of the offer", async () => {
        await expect(
            requestedCredentialConfigurations(
                knowing("A"),
                "t",
                details("A", "A"),
                ["A", "B"],
            ),
        ).resolves.toEqual(["A"]);
    });

    it("returns none for a scope request", async () => {
        await expect(
            requestedCredentialConfigurations(knowing(), "t", undefined, ["A"]),
        ).resolves.toEqual([]);
    });

    it("refuses a configuration outside the offer before any lookup", async () => {
        const port = knowing("Z");
        await expect(
            requestedCredentialConfigurations(port, "t", details("Z"), ["A"]),
        ).rejects.toMatchObject({ code: "invalid_authorization_details" });
        expect(port.unknownAmong).not.toHaveBeenCalled();
    });

    it("refuses a configuration the tenant has not enabled", async () => {
        await expect(
            requestedCredentialConfigurations(
                knowing(),
                "t",
                details("Z"),
                undefined,
            ),
        ).rejects.toMatchObject({
            code: "invalid_authorization_details",
            description: "Unknown credential configuration: Z",
        });
    });
});

describe("checkedPushedAuthorizationOffer", () => {
    const sessions = (offer?: Record<string, unknown>) => ({
        getIssuanceForWalletReference: vi.fn(async () => {
            if (!offer) throw new SessionNotFound();
            return {
                expiresAt: new Date(Date.now() + 60_000),
                ...offer,
            } as never;
        }),
    });

    it("returns the offer's ID and the granted entries of the checked configurations", async () => {
        await expect(
            checkedPushedAuthorizationOffer(
                sessions({ id: "offer", credentialConfigurationIds: ["A"] }),
                knowing("A"),
                "t",
                {
                    issuer_state: "ref",
                    // Form-encoded, with a member EUDIPLO does not act on.
                    authorization_details: JSON.stringify([
                        { ...details("A")[0], format: "dc+sd-jwt" },
                        ...details("A"),
                    ]),
                },
            ),
        ).resolves.toEqual({
            offerId: "offer",
            authorizationDetails: [
                {
                    type: "openid_credential",
                    credential_configuration_id: "A",
                    credential_identifiers: ["A"],
                },
            ],
        });
    });

    it("stores no authorization_details for a request that names none", async () => {
        await expect(
            checkedPushedAuthorizationOffer(sessions(), knowing(), "t", {}),
        ).resolves.toEqual({
            offerId: undefined,
            authorizationDetails: undefined,
        });
    });

    it("refuses an issuer_state that names no offer", async () => {
        await expect(
            checkedPushedAuthorizationOffer(sessions(), knowing("A"), "t", {
                issuer_state: "ref",
            }),
        ).rejects.toBeInstanceOf(InvalidIssuerState);
    });

    it("checks the request against the offer", async () => {
        await expect(
            checkedPushedAuthorizationOffer(
                sessions({ id: "offer", credentialConfigurationIds: ["A"] }),
                knowing("A", "B"),
                "t",
                { issuer_state: "ref", authorization_details: details("B") },
            ),
        ).rejects.toMatchObject({ code: "invalid_authorization_details" });
    });
});
