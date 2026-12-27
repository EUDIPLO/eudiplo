import { describe, expect, it } from "vitest";
import type { KmsConfig } from "../schemas/kms-config.schema.js";
import { kmsConfigServers } from "./kms-config-servers.js";

describe("kmsConfigServers", () => {
    it("names the servers of each provider and nothing else", () => {
        const config: KmsConfig = {
            defaultProvider: "vault",
            providers: [
                { id: "db", type: "db" },
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "https://vault.example.com",
                    vaultToken: "vault-token",
                },
                {
                    id: "remote",
                    type: "http",
                    baseUrl: "https://kms.example.com/v1",
                    auth: {
                        type: "oauth2-client-credentials",
                        tokenUrl: "https://idp.example.com/token",
                        clientId: "eudiplo",
                        clientSecret: "oauth-secret",
                    },
                },
                {
                    id: "csc",
                    type: "csc",
                    baseUrl: "${EUDIPLO_ACME__CSC_URL}",
                    tokenUrl: "https://csc.example.com/token",
                    clientId: "eudiplo",
                    clientSecret: "csc-secret",
                },
            ],
        };

        expect(kmsConfigServers(config)).toEqual([
            { provider: "vault", vaultUrl: "https://vault.example.com" },
            {
                provider: "remote",
                baseUrl: "https://kms.example.com/v1",
                "auth.tokenUrl": "https://idp.example.com/token",
            },
            {
                provider: "csc",
                baseUrl: "${EUDIPLO_ACME__CSC_URL}",
                tokenUrl: "https://csc.example.com/token",
            },
        ]);
    });

    it("leaves out the parts of a URL that could hold a credential", () => {
        expect(
            kmsConfigServers({
                providers: [
                    {
                        id: "remote",
                        type: "http",
                        baseUrl: "https://user:pass@kms.example.com/v1?key=k#f",
                    },
                ],
            }),
        ).toEqual([
            { provider: "remote", baseUrl: "https://kms.example.com/v1" },
        ]);
    });

    it.each([
        ["https://${KMS_HOST}/v1/${PATH}", "https://${KMS_HOST}/v1/${PATH}"],
        ["https://user:${PASS}@${HOST}/v1?key=${KEY}", "https://${HOST}/v1"],
    ])("keeps the placeholders of %s as written", (baseUrl, recorded) => {
        expect(
            kmsConfigServers({
                providers: [{ id: "remote", type: "http", baseUrl }],
            }),
        ).toEqual([{ provider: "remote", baseUrl: recorded }]);
    });

    it("names none without a configuration", () => {
        expect(kmsConfigServers(null)).toEqual([]);
        expect(kmsConfigServers(undefined)).toEqual([]);
    });
});
