import { describe, expect, it } from "vitest";
import {
    credentialConfigVersionChanged,
    credentialConfigVersionContent,
    withCredentialConfigChange,
} from "./credential-config-version.js";
import { CredentialConfigurationDisabled } from "./credential-configuration.js";

const base = {
    id: "pid",
    tenantId: "t",
    config: { format: "dc+sd-jwt" as const, display: [] },
    fields: [],
    lifeTime: 3600,
};

describe("credential configuration versions", () => {
    it("leaves identity, description, disabled, schemaMeta, webhook and version out of the content", () => {
        expect(
            credentialConfigVersionContent({
                ...base,
                description: "ops note",
                disabled: true,
                schemaMeta: { version: "1" } as never,
                webhookEndpointId: "hook",
                version: 7,
            }),
        ).toEqual({
            config: base.config,
            fields: [],
            lifeTime: 3600,
        });
    });

    it.each([
        ["description", { description: "new" }],
        ["disabled", { disabled: true }],
        ["schemaMeta", { schemaMeta: { version: "2" } as never }],
        ["webhookEndpointId", { webhookEndpointId: "other" }],
        ["a cleared unset field", { vct: null }],
        ["a column default", { keyBinding: false, sdJwtTrustFormat: "x5c" }],
        ["the default granularity", { timeGranularity: 3600 }],
    ])("does not count a change of %s", (_name, change) => {
        expect(
            credentialConfigVersionChanged(base, { ...base, ...change }),
        ).toBe(false);
    });

    it.each([
        ["lifeTime", { lifeTime: 60 }],
        ["the granularity", { timeGranularity: 60 }],
        ["fields", { fields: [{ path: ["name"], type: "string" }] }],
        ["the key chain", { keyChainId: "other" }],
        ["status management", { statusManagement: true }],
        ["the issuance policy", { policyId: "qeaa" }],
        ["the trust format", { sdJwtTrustFormat: "federation" }],
        [
            "display metadata",
            {
                config: {
                    ...base.config,
                    display: [{ name: "PID", locale: "en" }],
                },
            },
        ],
    ])("counts a change of %s", (_name, change) => {
        expect(
            credentialConfigVersionChanged(base, {
                ...base,
                ...(change as object),
            }),
        ).toBe(true);
    });

    it("ignores key order", () => {
        expect(
            credentialConfigVersionChanged(base, {
                lifeTime: 3600,
                fields: [],
                config: { display: [], format: "dc+sd-jwt" },
            }),
        ).toBe(false);
    });

    it("keeps stored values for fields a change leaves undefined and clears null ones", () => {
        expect(
            withCredentialConfigChange(
                { ...base, vct: "urn:pid" },
                { lifeTime: undefined, vct: null },
            ),
        ).toEqual({ ...base, vct: null });
    });

    it("names every disabled configuration in the refusal", () => {
        expect(new CredentialConfigurationDisabled(["pid"]).message).toBe(
            "Credential configuration 'pid' is disabled and cannot be offered",
        );
        expect(
            new CredentialConfigurationDisabled(["pid", "mdl"]).message,
        ).toBe(
            "Credential configurations 'pid', 'mdl' are disabled and cannot be offered",
        );
    });
});
