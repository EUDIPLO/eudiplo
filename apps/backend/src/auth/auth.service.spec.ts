import type { ConfigService } from "@nestjs/config";
import { describe, expect, it, vi } from "vitest";
import type { AccessAuditService } from "../audit-log/access-audit.service.js";
import { AuthService } from "./auth.service.js";
import { readAuthSettings } from "./auth-settings.js";
import type { OidcIssuerMetadata } from "./ports/oidc-issuer-metadata.js";

const PUBLIC_URL = "https://eudiplo.example.com";

function serviceFor(
    values: Record<string, string>,
    issuerMetadata: OidcIssuerMetadata | null = null,
) {
    const config = {
        get: (key: string) => values[key],
        getOrThrow: (key: string) => values[key],
    } as unknown as ConfigService;
    return new AuthService(
        {} as never,
        {} as never,
        config,
        readAuthSettings(config),
        issuerMetadata,
    );
}

describe("AuthService discovery", () => {
    it("advertises the built-in token endpoint without single sign-on", () => {
        const discovery = serviceFor({ PUBLIC_URL }).getOidcDiscovery();

        expect(discovery).toMatchObject({
            issuer: PUBLIC_URL,
            token_endpoint: `${PUBLIC_URL}/api/oauth2/token`,
            jwks_uri: `${PUBLIC_URL}/.well-known/jwks.json`,
        });
        expect(discovery).not.toHaveProperty("ui_client_id");
        expect(discovery).not.toHaveProperty("oidc_provider");
    });

    it("names Keycloak's default client of the Web Client", () => {
        expect(
            serviceFor({
                PUBLIC_URL,
                OIDC: "https://keycloak.example.com/realms/eudiplo",
            }).getOidcDiscovery(),
        ).toMatchObject({ ui_client_id: "eudiplo-ui" });
    });

    it("advertises Keycloak's token endpoint and the Web Client's client", () => {
        const oidc = "https://keycloak.example.com/realms/eudiplo";

        expect(
            serviceFor({
                PUBLIC_URL,
                OIDC: oidc,
                OIDC_UI_CLIENT_ID: "web-ui",
            }).getOidcDiscovery(),
        ).toMatchObject({
            issuer: oidc,
            token_endpoint: `${oidc}/protocol/openid-connect/token`,
            jwks_uri: `${PUBLIC_URL}/.well-known/jwks.json`,
            ui_client_id: "web-ui",
            oidc_provider: "keycloak",
        });
    });

    it("advertises another provider's endpoints and the Web Client's client there", () => {
        const issuer = "https://auth.example.com/application/o/eudiplo/";
        const discovery = serviceFor(
            {
                PUBLIC_URL,
                OIDC: issuer,
                OIDC_PROVIDER: "generic",
                OIDC_UI_CLIENT_ID: "eudiplo-console",
            },
            {
                issuer,
                jwks_uri: `${issuer}jwks/`,
                token_endpoint: "https://auth.example.com/application/o/token/",
            },
        ).getOidcDiscovery();

        expect(discovery).toMatchObject({
            issuer,
            token_endpoint: "https://auth.example.com/application/o/token/",
            jwks_uri: `${issuer}jwks/`,
            ui_client_id: "eudiplo-console",
            oidc_provider: "generic",
        });
    });

    it("offers no single sign-on at another provider without OIDC_UI_CLIENT_ID", () => {
        const issuer = "https://auth.example.com/application/o/eudiplo/";
        const discovery = serviceFor(
            { PUBLIC_URL, OIDC: issuer, OIDC_PROVIDER: "generic" },
            {
                issuer,
                jwks_uri: `${issuer}jwks/`,
                token_endpoint: "https://auth.example.com/application/o/token/",
            },
        ).getOidcDiscovery();

        expect(discovery).not.toHaveProperty("ui_client_id");
        expect(discovery).toMatchObject({ oidc_provider: "generic" });
    });

    it("never falls back to Keycloak's endpoints for another provider", () => {
        expect(() =>
            serviceFor({
                PUBLIC_URL,
                OIDC: "https://auth.example.com/",
                OIDC_PROVIDER: "generic",
            }).getOidcDiscovery(),
        ).toThrow("The OIDC discovery document was not loaded");
    });
});

describe("AuthService token endpoint", () => {
    it.each([
        ["Keycloak", {}],
        ["another provider", { OIDC_PROVIDER: "generic" }],
    ])("is not available with %s", async (_, values) => {
        await expect(
            serviceFor({
                PUBLIC_URL,
                OIDC: "https://auth.example.com/",
                ...values,
            }).getOAuth2Token({}, {}),
        ).rejects.toThrow(
            "OAuth2 token endpoint is not available when using external OIDC provider",
        );
    });
});

describe("AuthService failed client authentication", () => {
    function builtinService(
        known: { clientId: string; tenantId?: string | null } | null | Error,
    ) {
        const config = {
            get: (key: string) => ({ PUBLIC_URL })[key],
            getOrThrow: (key: string) => ({ PUBLIC_URL })[key],
        } as unknown as ConfigService;
        const recordAuthenticationFailure = vi
            .fn()
            .mockResolvedValue(undefined);
        const service = new AuthService(
            {} as never,
            {
                validateClientCredentials: vi.fn().mockResolvedValue(null),
                getClientById:
                    known instanceof Error
                        ? vi.fn().mockRejectedValue(known)
                        : vi.fn().mockResolvedValue(known),
            } as never,
            config,
            readAuthSettings(config),
            null,
            {
                denialsEnabled: true,
                recordAuthenticationFailure,
            } as unknown as AccessAuditService,
        );
        return { service, recordAuthenticationFailure };
    }

    it("records a wrong secret in the client's tenant, without the secret", async () => {
        const { service, recordAuthenticationFailure } = builtinService({
            clientId: "reader",
            tenantId: "tenant-a",
        });
        await expect(
            service.getOAuth2Token(
                { client_id: "reader", client_secret: "wrong-secret" },
                {},
            ),
        ).rejects.toThrow("Invalid client credentials");
        expect(recordAuthenticationFailure).toHaveBeenCalledWith({
            tenantId: "tenant-a",
            clientId: "reader",
            reason: "Invalid client credentials",
        });
        expect(
            JSON.stringify(recordAuthenticationFailure.mock.calls),
        ).not.toContain("wrong-secret");
    });

    it("records nothing for an unknown client, one without a tenant or a failed lookup", async () => {
        for (const known of [
            null,
            { clientId: "root", tenantId: null },
            new Error("database down"),
        ]) {
            const { service, recordAuthenticationFailure } =
                builtinService(known);
            await expect(
                service.getOAuth2Token(
                    { client_id: "root", client_secret: "wrong" },
                    {},
                ),
            ).rejects.toThrow("Invalid client credentials");
            expect(recordAuthenticationFailure).not.toHaveBeenCalled();
        }
    });
});

describe("AuthService Basic client authentication", () => {
    const basic = (value: string) =>
        `Basic ${Buffer.from(value).toString("base64")}`;

    function builtinService() {
        const config = {
            get: (key: string) => ({ PUBLIC_URL })[key],
            getOrThrow: (key: string) => ({ PUBLIC_URL })[key],
        } as unknown as ConfigService;
        const validateClientCredentials = vi.fn().mockResolvedValue(null);
        const service = new AuthService(
            {} as never,
            {
                validateClientCredentials,
                getClientById: vi.fn().mockResolvedValue(null),
            } as never,
            config,
            readAuthSettings(config),
            null,
        );
        return { service, validateClientCredentials };
    }

    it.each([
        // RFC 7617: only the first colon separates ID and secret.
        ["a secret with colons", "reader:a:b:c", "reader", "a:b:c"],
        // RFC 6749 Section 2.3.1: both are form-encoded before base64.
        [
            "form-encoded values",
            "my%20client:p%2Fss+w%3Ard",
            "my client",
            "p/ss w:rd",
        ],
    ])("reads %s", async (_, credentials, clientId, clientSecret) => {
        const { service, validateClientCredentials } = builtinService();
        await expect(
            service.getOAuth2Token(
                { grant_type: "client_credentials" },
                { authorization: basic(credentials) },
            ),
        ).rejects.toThrow("Invalid client credentials");
        expect(validateClientCredentials).toHaveBeenCalledWith(
            clientId,
            clientSecret,
        );
    });

    it("accepts the scheme name in any letter case", async () => {
        const { service, validateClientCredentials } = builtinService();
        await expect(
            service.getOAuth2Token(
                {},
                {
                    authorization: `basic ${Buffer.from("reader:s").toString("base64")}`,
                },
            ),
        ).rejects.toThrow("Invalid client credentials");
        expect(validateClientCredentials).toHaveBeenCalledWith("reader", "s");
    });

    it.each([
        ["no colon", basic("reader")],
        ["an invalid percent-encoding", basic("reader:100%")],
        ["no credentials", "Basic   "],
    ])("refuses Basic credentials with %s", async (_, authorization) => {
        const { service, validateClientCredentials } = builtinService();
        await expect(
            service.getOAuth2Token({}, { authorization }),
        ).rejects.toThrow("Invalid Authorization header format");
        expect(validateClientCredentials).not.toHaveBeenCalled();
    });
});
