import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import {
    checkedPushedAuthorizationOffer,
    hostedAuthorizationDetails,
    requestedCredentialConfigurations,
} from "./requested-credential-configurations.js";
import { InvalidIssuerState } from "./resolve-issuer-state.js";

const details = (...ids: string[]) =>
    ids.map((id) => ({
        type: "openid_credential",
        credential_configuration_id: id,
    }));

/** Port that knows `known` as the tenant's enabled configurations. */
/** Configurations that name their authorization servers. */
let bound: { id: string; authorizationServers: string[] }[] = [];
beforeEach(() => {
    bound = [];
});

const knowing = (...known: string[]) => ({
    boundAmong: vi.fn(async (_tenantId: string, ids: readonly string[]) =>
        bound.filter(({ id }) => ids.includes(id)),
    ),
    unknownAmong: vi.fn(async (_tenantId: string, ids: readonly string[]) =>
        ids.filter((id) => !known.includes(id)),
    ),
    // Every configuration has its ID as scope.
    scopes: vi.fn(async () => known.map((id) => ({ id, scope: id }))),
    withInteractiveSteps: vi.fn(async () => []),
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

    it("returns none without authorization_details", async () => {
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

describe("requestedCredentialConfigurations at an authorization server", () => {
    beforeEach(() => {
        bound = [{ id: "A", authorizationServers: ["keycloak"] }];
    });

    it("returns a configuration that names the server", async () => {
        await expect(
            requestedCredentialConfigurations(
                knowing("A", "B"),
                "t",
                details("A", "B"),
                undefined,
                "keycloak",
            ),
        ).resolves.toEqual(["A", "B"]);
    });

    it.each([
        ["another server", "built-in"],
        ["a server without an entry", undefined],
    ])("refuses a configuration bound elsewhere at %s", async (_name, id) => {
        await expect(
            requestedCredentialConfigurations(
                knowing("A", "B"),
                "t",
                details("B", "A"),
                ["A", "B"],
                id,
            ),
        ).rejects.toMatchObject({
            code: "invalid_authorization_details",
            description: "This authorization server does not authorize: A",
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
                "login",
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
            scope: undefined,
            authorizationDetails: details("A"),
        });
    });

    it("grants a scope request the matching configurations of the offer", async () => {
        await expect(
            checkedPushedAuthorizationOffer(
                sessions({
                    id: "offer",
                    credentialConfigurationIds: ["A", "B"],
                }),
                knowing("A", "B"),
                "t",
                "login",
                { issuer_state: "ref", scope: "B openid" },
            ),
        ).resolves.toEqual({
            offerId: "offer",
            scope: "B",
            authorizationDetails: [{ ...details("B")[0], granted_by: "scope" }],
        });
    });

    it("ignores the scope of a disabled configuration like an unknown one", async () => {
        await expect(
            checkedPushedAuthorizationOffer(
                sessions({
                    id: "offer",
                    credentialConfigurationIds: ["A", "off"],
                }),
                knowing("A"),
                "t",
                "login",
                { issuer_state: "ref", scope: "off" },
            ),
        ).resolves.toMatchObject({
            authorizationDetails: [
                { credential_configuration_id: "A" },
                { credential_configuration_id: "off" },
            ],
        });
    });

    it("leaves a configuration bound to another server out of a scope request", async () => {
        bound = [{ id: "A", authorizationServers: ["keycloak"] }];
        const request = { scope: "A B" };
        await expect(
            checkedPushedAuthorizationOffer(
                sessions({}),
                knowing("A", "B"),
                "t",
                "login",
                request,
            ),
        ).resolves.toEqual({
            offerId: undefined,
            scope: "B",
            authorizationDetails: [{ ...details("B")[0], granted_by: "scope" }],
        });
        await expect(
            checkedPushedAuthorizationOffer(
                sessions({}),
                knowing("A", "B"),
                "t",
                "keycloak",
                request,
            ),
        ).resolves.toMatchObject({ scope: "A B" });
        // Nothing is left to grant: refused like an unknown scope.
        await expect(
            checkedPushedAuthorizationOffer(
                sessions({}),
                knowing("A", "B"),
                "t",
                "login",
                { scope: "A" },
            ),
        ).rejects.toMatchObject({ code: "invalid_scope" });
    });

    it("refuses a scope whose configurations are all outside the offer", async () => {
        await expect(
            checkedPushedAuthorizationOffer(
                sessions({ id: "offer", credentialConfigurationIds: ["A"] }),
                knowing("A", "B"),
                "t",
                "login",
                { issuer_state: "ref", scope: "B" },
            ),
        ).rejects.toMatchObject({ code: "invalid_scope" });
    });

    it("refuses a request without an offer that names no configuration", async () => {
        for (const request of [{}, { scope: "openid" }])
            await expect(
                checkedPushedAuthorizationOffer(
                    sessions(),
                    knowing("A"),
                    "t",
                    "login",
                    request,
                ),
            ).rejects.toMatchObject({ code: "invalid_scope" });
    });

    it("refuses an issuer_state that names no offer", async () => {
        await expect(
            checkedPushedAuthorizationOffer(
                sessions(),
                knowing("A"),
                "t",
                "login",
                {
                    issuer_state: "ref",
                },
            ),
        ).rejects.toBeInstanceOf(InvalidIssuerState);
    });

    it("checks the request against the offer", async () => {
        await expect(
            checkedPushedAuthorizationOffer(
                sessions({ id: "offer", credentialConfigurationIds: ["A"] }),
                knowing("A", "B"),
                "t",
                "login",
                { issuer_state: "ref", authorization_details: details("B") },
            ),
        ).rejects.toMatchObject({ code: "invalid_authorization_details" });
    });
});

describe("hostedAuthorizationDetails", () => {
    const store = (issuance?: object) => ({
        getForTenant: vi.fn(async () => {
            if (!issuance) throw new SessionNotFound();
            return issuance as never;
        }),
    });
    const byOffer = [{ ...details("A")[0], granted_by: "scope" }];

    it("keeps the stored grant without looking up the session", async () => {
        const sessions = store();
        await expect(
            hostedAuthorizationDetails(sessions, "t", {
                issuerState: "s",
                authorizationDetails: details("A"),
            }),
        ).resolves.toEqual(details("A"));
        expect(sessions.getForTenant).not.toHaveBeenCalled();
    });

    it("limits a session authorized before grants were stored to its offer", async () => {
        await expect(
            hostedAuthorizationDetails(
                store({ credentialConfigurationIds: ["A"] }),
                "t",
                { issuerState: "s" },
            ),
        ).resolves.toEqual(byOffer);
    });

    it("refuses a session whose issuance names no configuration", async () => {
        await expect(
            hostedAuthorizationDetails(
                store({ credentialConfigurationIds: [] }),
                "t",
                { issuerState: "s" },
            ),
        ).rejects.toMatchObject({ code: "invalid_grant" });
    });

    it("leaves a deleted issuance session to the credential endpoint", async () => {
        await expect(
            hostedAuthorizationDetails(store(), "t", { issuerState: "s" }),
        ).resolves.toBeUndefined();
    });
});
