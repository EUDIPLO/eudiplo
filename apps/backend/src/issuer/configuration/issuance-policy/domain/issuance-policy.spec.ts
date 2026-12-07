import { describe, expect, it } from "vitest";
import {
    credentialConfigViolations,
    issuanceConfigViolations,
    issuancePolicyVersionChanged,
    issuancePolicyViolationMessage,
    issuanceRequestRefusal,
} from "./issuance-policy.js";

const compliant = {
    lifeTime: 3600,
    statusManagement: true,
    attributeProviderId: "ap",
    iaeActions: [
        { type: "openid4vp_presentation", presentationConfigId: "pid" },
    ],
    config: { keyAttestationsRequired: { key_storage: ["iso_18045_high"] } },
    fields: [{ path: ["given_name"] }],
};

const rules = {
    requiredPresentationConfigId: "pid",
    keyAttestationRequired: true,
    acceptedKeyStorageLevels: ["iso_18045_high"],
    maxCredentialLifetimeSeconds: 86400,
    statusManagementRequired: true,
    issuanceMode: "deferred" as const,
};

describe("credentialConfigViolations", () => {
    it("accepts a configuration that meets every rule", () => {
        expect(credentialConfigViolations(rules, compliant)).toEqual([]);
    });

    it("restricts nothing without rules", () => {
        expect(credentialConfigViolations({}, {})).toEqual([]);
    });

    it("names each rule a configuration does not meet", () => {
        const violations = credentialConfigViolations(rules, {
            lifeTime: 90000,
            statusManagement: false,
            iaeActions: [],
            config: {},
            fields: [],
        });
        expect(violations.map((violation) => violation.rule)).toEqual([
            "maxCredentialLifetimeSeconds",
            "statusManagementRequired",
            "keyAttestationRequired",
            "acceptedKeyStorageLevels",
            "requiredPresentationConfigId",
            "issuanceMode",
        ]);
        expect(violations[0].message).toBe(
            "lifeTime must be at most 86400 seconds, but is 90000",
        );
    });

    it("requires a lifetime under a maximum", () => {
        expect(
            credentialConfigViolations(
                { maxCredentialLifetimeSeconds: 60 },
                {},
            )[0].message,
        ).toContain("but is not set");
    });

    it("refuses key storage levels the policy does not accept", () => {
        const [violation] = credentialConfigViolations(
            { acceptedKeyStorageLevels: ["iso_18045_high"] },
            {
                config: {
                    keyAttestationsRequired: {
                        key_storage: ["iso_18045_high", "iso_18045_basic"],
                    },
                },
            },
        );
        expect(violation.message).toContain("iso_18045_basic");
    });

    it("requires approval under deferred-with-approval", () => {
        expect(
            credentialConfigViolations(
                { issuanceMode: "deferred-with-approval" },
                compliant,
            ).map((violation) => violation.rule),
        ).toEqual(["issuanceMode"]);
        expect(
            credentialConfigViolations(
                { issuanceMode: "deferred-with-approval" },
                { ...compliant, approval: {} },
            ),
        ).toEqual([]);
    });

    it("refuses approval under immediate issuance", () => {
        expect(
            credentialConfigViolations(
                { issuanceMode: "immediate" },
                { ...compliant, approval: { fourEyes: true } },
            ).map((violation) => violation.rule),
        ).toEqual(["issuanceMode"]);
        expect(
            credentialConfigViolations(
                { issuanceMode: "immediate" },
                compliant,
            ),
        ).toEqual([]);
    });

    it("refuses a field in the policy namespace of mDOCs", () => {
        expect(
            credentialConfigViolations(
                {},
                {
                    fields: [
                        { path: ["x"], namespace: "dev.eudiplo.policy.1" },
                    ],
                },
            ).map((violation) => violation.rule),
        ).toEqual(["oid"]);
    });

    it("refuses a field that would carry the policy OID", () => {
        expect(
            credentialConfigViolations(
                {},
                { fields: [{ path: ["credential_policy_oid"] }] },
            ),
        ).toEqual([
            {
                rule: "oid",
                message:
                    "fields may not define credential_policy_oid or use the namespace dev.eudiplo.policy.1: EUDIPLO adds the policy OID itself",
            },
        ]);
    });
});

describe("issuanceConfigViolations", () => {
    const walletRules = {
        walletAttestationRequired: true,
        acceptedWalletProviderTrustListIds: ["wp"],
    };

    it("ignores the issuance configuration without wallet rules", () => {
        expect(
            issuanceConfigViolations(
                { statusManagementRequired: true },
                { walletAttestationRequired: false },
            ),
        ).toEqual([]);
    });

    it("accepts wallet attestation required everywhere with accepted trust lists", () => {
        expect(
            issuanceConfigViolations(walletRules, {
                walletAttestationRequired: true,
                walletProviderTrustLists: [{ trustListId: "wp" }],
                authorizationServers: [{ type: "built-in", id: "as" }],
            }),
        ).toEqual([]);
    });

    it("checks the overrides of each enabled authorization server", () => {
        const violations = issuanceConfigViolations(walletRules, {
            walletAttestationRequired: true,
            walletProviderTrustLists: [{ trustListId: "wp" }],
            authorizationServers: [
                {
                    type: "chained",
                    id: "chained",
                    walletAttestationRequired: false,
                    walletProviderTrustLists: [{ url: "https://other" }],
                },
                {
                    type: "built-in",
                    id: "disabled",
                    enabled: false,
                    walletAttestationRequired: false,
                },
            ],
        });
        expect(violations).toEqual([
            {
                rule: "walletAttestationRequired",
                message:
                    'authorization server "chained" must set walletAttestationRequired to true',
            },
            {
                rule: "acceptedWalletProviderTrustListIds",
                message:
                    'authorization server "chained" names wallet provider trust lists the policy does not accept (https://other; accepted: wp)',
            },
        ]);
    });

    it("requires wallet provider trust lists at every level", () => {
        expect(
            issuanceConfigViolations(
                { acceptedWalletProviderTrustListIds: ["wp"] },
                { walletAttestationRequired: true },
            ),
        ).toEqual([
            {
                rule: "acceptedWalletProviderTrustListIds",
                message:
                    "the issuance configuration must name wallet provider trust lists among wp",
            },
        ]);
    });

    it("judges a tenant without an issuance configuration by the defaults", () => {
        expect(
            issuanceConfigViolations({ walletAttestationRequired: true }, null),
        ).toEqual([
            {
                rule: "walletAttestationRequired",
                message:
                    "the issuance configuration must set walletAttestationRequired to true",
            },
        ]);
        expect(
            issuanceConfigViolations({ statusManagementRequired: true }, null),
        ).toEqual([]);
    });

    it("refuses an enabled external authorization server", () => {
        expect(
            issuanceConfigViolations(
                { walletAttestationRequired: true },
                {
                    walletAttestationRequired: true,
                    authorizationServers: [{ type: "external", id: "kc" }],
                },
            )[0].message,
        ).toContain('"kc" cannot be held to it');
    });
});

describe("issuanceRequestRefusal", () => {
    it("refuses a deferred issuance under an immediate policy", () => {
        expect(
            issuanceRequestRefusal(
                { issuanceMode: "immediate" },
                { deferred: true },
            ),
        ).toBe("immediate-issuance-required");
        expect(
            issuanceRequestRefusal(
                { issuanceMode: "immediate" },
                { deferred: false },
            ),
        ).toBeUndefined();
    });

    it("refuses a session that did not complete the required presentation", () => {
        const rules = { requiredPresentationConfigId: "pid" };
        expect(issuanceRequestRefusal(rules, { deferred: false })).toBe(
            "presentation-required",
        );
        expect(
            issuanceRequestRefusal(rules, {
                deferred: false,
                completedPresentationConfigIds: ["other"],
            }),
        ).toBe("presentation-required");
        expect(
            issuanceRequestRefusal(rules, {
                deferred: false,
                completedPresentationConfigIds: ["pid"],
            }),
        ).toBeUndefined();
    });
});

describe("issuancePolicyVersionChanged", () => {
    const policy = { oid: "1.2.3", rules: { a: 1, b: 2 } as never };

    it("ignores the key order of the rules", () => {
        expect(
            issuancePolicyVersionChanged(policy, {
                oid: "1.2.3",
                rules: { b: 2, a: 1 } as never,
            }),
        ).toBe(false);
    });

    it("counts a new OID or a changed rule", () => {
        expect(
            issuancePolicyVersionChanged(policy, { ...policy, oid: "1.2.4" }),
        ).toBe(true);
        expect(
            issuancePolicyVersionChanged(policy, {
                ...policy,
                rules: { a: 1 } as never,
            }),
        ).toBe(true);
    });
});

describe("issuancePolicyViolationMessage", () => {
    it("names the subject, the policy and each rule", () => {
        expect(
            issuancePolicyViolationMessage(
                'Credential configuration "pid"',
                "qeaa",
                [
                    {
                        rule: "statusManagementRequired",
                        message: "statusManagement must be true",
                    },
                ],
            ),
        ).toBe(
            'Credential configuration "pid" contradicts issuance policy "qeaa": statusManagementRequired: statusManagement must be true.',
        );
    });
});
