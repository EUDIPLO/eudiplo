import { describe, expect, it } from "vitest";
import {
    envSource,
    reference,
} from "../../../../test/secrets/secret-test-sources.js";
import { SecretPolicyError } from "../domain/secret-errors.js";
import { readSecretPolicyFile } from "./secret-policy-file.js";

const issues = (fn: () => unknown): string[] => {
    try {
        fn();
    } catch (error) {
        if (error instanceof SecretPolicyError) return error.issues;
        throw error;
    }
    throw new Error("expected a SecretPolicyError");
};

describe("readSecretPolicyFile", () => {
    const sources = [envSource({})];
    const read = (file: unknown) =>
        readSecretPolicyFile({
            text: typeof file === "string" ? file : JSON.stringify(file),
            sources,
        });

    it("builds the policy over the sources it is given", () => {
        const policy = read({
            $schema: "https://eudiplo.dev/schemas/SecretPolicyFile.json",
            tenants: {
                acme: {
                    bound: [
                        {
                            ref: "${env:SHARED_CSC}",
                            fields: ["KmsConfig:providers.*.clientSecret"],
                            destinations: ["https://csc.example"],
                        },
                    ],
                },
            },
        });
        expect(policy.source("env")).toBe(sources[0]);
        expect(policy.source("vault")).toBeUndefined();
        expect(
            policy.refusal(reference("${env:SHARED_CSC}"), {
                scope: { type: "tenant", tenantId: "acme" },
                field: "KmsConfig:providers.*.clientSecret",
                destination: "https://csc.example/token",
            }),
        ).toBeUndefined();
    });

    it("hands the tenant prefixes on to the policy", () => {
        const use = {
            scope: { type: "tenant" as const, tenantId: "acme" },
            field: "WebhookEndpoint:auth.config.value",
        };
        expect(
            read({}).refusal(reference("${env:EUDIPLO_ACME__TOKEN}"), use),
        ).toBeUndefined();
        expect(
            readSecretPolicyFile({
                text: "{}",
                sources,
                namespaces: { prefix: () => undefined },
            }).refusal(reference("${env:EUDIPLO_ACME__TOKEN}"), use),
        ).toBe("no grant of tenant 'acme' covers it");
    });

    it("names keys of earlier previews with what replaced them", () => {
        expect(issues(() => read({ sources: { vault: {} } })).join()).toContain(
            "configure Vault with the SECRET_VAULT_* environment",
        );
        expect(issues(() => read({ instance: { env: ["*"] } })).join()).toMatch(
            /^\(root\): instance was removed/,
        );
        expect(
            issues(() => read({ tenants: { acme: { env: ["ACME_*"] } } })),
        ).toEqual([
            "tenants.acme: env grants were removed: a tenant's variables are those starting with EUDIPLO_<TENANT>__ and need no grant",
        ]);
        expect(
            issues(() => read({ tenants: { acme: { vault: ["kv/a/"] } } })),
        ).toEqual([
            "tenants.acme: vault grants were removed: a tenant's Vault secrets are those below <mount>/eudiplo/<tenant>/ and need no grant",
        ]);
        expect(
            issues(() => read({ templates: { tenant: ["SHOP_*"] } })).join(),
        ).toMatch(/^\(root\): templates\.tenant was removed/);
    });

    it("names invalid JSON and unknown fields", () => {
        expect(issues(() => read("{ not json"))).toEqual([
            "the file is no valid JSON",
        ]);
        expect(issues(() => read("[]"))).toEqual([
            "the file is no JSON object",
        ]);
        expect(issues(() => read({ tenant: {} })).join()).toMatch(
            /Unrecognized key/,
        );
    });

    it("checks bound grants against the sources it is given", () => {
        expect(
            issues(() =>
                read({
                    tenants: {
                        acme: {
                            bound: [
                                {
                                    ref: "${vault:kv/operator#csc}",
                                    fields: ["Client:secret"],
                                    destinations: ["https://a.example"],
                                },
                            ],
                        },
                    },
                }),
            ),
        ).toEqual([
            "tenants.acme.bound.0.ref: the source 'vault' cannot be granted",
        ]);
    });
});
