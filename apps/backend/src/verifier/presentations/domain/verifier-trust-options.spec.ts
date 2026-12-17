import { describe, expect, it, vi } from "vitest";
import { ServiceTypeIdentifiers } from "../../../trust/types.js";
import {
    MAX_TRUST_LIST_ALTERNATIVES,
    trustListAlternatives,
    verifierTrustOptions,
    verifyWithTrustListAlternatives,
} from "./verifier-trust-options.js";

const trustList = { url: "https://trust.example/lote.jwt" };
const federation = {
    type: "openid_federation" as const,
    values: ["https://ta.example.org/"],
};

describe("verifierTrustOptions", () => {
    it("accepts PID, Pub-EAA, EAA and qualified QEAA issuance services as credential issuers", () => {
        const options = verifierTrustOptions({
            trustLists: [trustList],
            authorities: undefined,
            skewSeconds: undefined,
        });

        expect(options.trustListSource?.acceptedServiceTypes).toEqual([
            ServiceTypeIdentifiers.PIDIssuance,
            ServiceTypeIdentifiers.PubEaaIssuance,
            ServiceTypeIdentifiers.EaaIssuance,
            ServiceTypeIdentifiers.QeaaIssuance,
        ]);
    });

    it("lets an openid_federation authority decide when no trust list is configured", () => {
        const options = verifierTrustOptions({
            trustLists: [],
            tenantId: "tenant",
            authorities: [federation],
            skewSeconds: undefined,
        });

        // The tenant's registered trust anchors provide the pinned keys.
        expect(options.federationTrustSource).toEqual({
            tenantId: "tenant",
            mode: "federation-only",
            trustAnchors: [
                {
                    entityId: "https://ta.example.org/",
                    entityConfigurationUri:
                        "https://ta.example.org/.well-known/openid-federation",
                },
            ],
        });
    });

    it("keeps the trust list deciding when the query also has an etsi_tl entry", () => {
        const options = verifierTrustOptions({
            trustLists: [trustList],
            authorities: [federation, { type: "etsi_tl", values: [trustList] }],
            skewSeconds: undefined,
        });

        expect(options.federationTrustSource).toBeUndefined();
        expect(options.trustListSource?.lotes).toEqual([trustList]);
    });

    it("requires x5c only when a trust list decides", () => {
        const federationOnly = verifierTrustOptions({
            trustLists: [],
            authorities: [federation],
            skewSeconds: undefined,
        });
        const withTrustList = verifierTrustOptions({
            trustLists: [trustList],
            authorities: [federation, { type: "etsi_tl", values: [trustList] }],
            skewSeconds: undefined,
        });

        expect(federationOnly.policy.requireX5c).toBe(false);
        expect(withTrustList.policy.requireX5c).toBe(true);
    });

    it("configures no federation check without federation trust anchors", () => {
        for (const authorities of [
            undefined,
            [{ type: "openid_federation" as const, values: [] }],
        ]) {
            expect(
                verifierTrustOptions({
                    trustLists: [],
                    authorities,
                    skewSeconds: undefined,
                }).federationTrustSource,
            ).toBeUndefined();
        }
    });
});

describe("trustListAlternatives", () => {
    const eaa = { trustListId: "playground-eaa" };
    const mdl = { trustListId: "mdl-provider" };

    it("keeps each etsi_tl entry as its own alternative, in query order", () => {
        expect(
            trustListAlternatives([
                { type: "etsi_tl", values: [eaa] },
                federation,
                { type: "etsi_tl", values: [mdl] },
            ]),
        ).toEqual([[eaa], [mdl]]);
    });

    it("keeps the lists of one entry together", () => {
        expect(
            trustListAlternatives([{ type: "etsi_tl", values: [eaa, mdl] }]),
        ).toEqual([[eaa, mdl]]);
    });

    it("skips entries without values", () => {
        expect(
            trustListAlternatives([
                { type: "etsi_tl", values: [] },
                { type: "etsi_tl", values: [mdl] },
            ]),
        ).toEqual([[mdl]]);
    });

    it("tries at most MAX_TRUST_LIST_ALTERNATIVES entries", () => {
        const entries = Array.from(
            { length: MAX_TRUST_LIST_ALTERNATIVES + 2 },
            (_, i) => ({
                type: "etsi_tl" as const,
                values: [{ trustListId: `list-${i}` }],
            }),
        );

        const alternatives = trustListAlternatives(entries);

        expect(alternatives).toHaveLength(MAX_TRUST_LIST_ALTERNATIVES);
        expect(alternatives[0]).toEqual([{ trustListId: "list-0" }]);
    });

    it("has one alternative without trust lists when no etsi_tl entry has values", () => {
        expect(trustListAlternatives(undefined)).toEqual([[]]);
        expect(trustListAlternatives([federation])).toEqual([[]]);
    });
});

describe("verifyWithTrustListAlternatives", () => {
    const a = [{ trustListId: "a" }];
    const b = [{ trustListId: "b" }];
    const untrusted = (id: number) => ({
        verified: false,
        id,
        failure: { type: "trust_chain_not_trusted" },
    });

    it("returns the first verified result without trying later entries", async () => {
        const verify = vi.fn().mockResolvedValue({ verified: true, id: 1 });

        await expect(
            verifyWithTrustListAlternatives([a, b], verify),
        ).resolves.toEqual({ verified: true, id: 1 });
        expect(verify).toHaveBeenCalledTimes(1);
        expect(verify).toHaveBeenCalledWith(a);
    });

    it("accepts a later entry when an earlier one does not trust the issuer", async () => {
        const verify = vi
            .fn()
            .mockResolvedValueOnce(untrusted(1))
            .mockResolvedValueOnce({ verified: true, id: 2 });

        await expect(
            verifyWithTrustListAlternatives([a, b], verify),
        ).resolves.toEqual({ verified: true, id: 2 });
        expect(verify).toHaveBeenNthCalledWith(2, b);
    });

    it("is not failed by a later entry whose list cannot be loaded", async () => {
        const verify = vi
            .fn()
            .mockResolvedValueOnce({ verified: true, id: 1 })
            .mockRejectedValueOnce(new Error("unreachable"));

        await expect(
            verifyWithTrustListAlternatives([a, b], verify),
        ).resolves.toEqual({ verified: true, id: 1 });
    });

    it("reports the outcome of the first entry when none verifies", async () => {
        const failed = vi
            .fn()
            .mockResolvedValueOnce(untrusted(1))
            .mockRejectedValueOnce(new Error("second"));
        await expect(
            verifyWithTrustListAlternatives([a, b], failed),
        ).resolves.toEqual(untrusted(1));

        const thrown = vi
            .fn()
            .mockRejectedValueOnce(new Error("first"))
            .mockResolvedValueOnce(untrusted(2));
        await expect(
            verifyWithTrustListAlternatives([a, b], thrown),
        ).rejects.toThrow("first");
    });

    it("returns a failure that does not depend on the trust lists at once", async () => {
        const revoked = {
            verified: false,
            failure: { type: "credential_revoked" },
        };
        const verify = vi.fn().mockResolvedValue(revoked);

        await expect(
            verifyWithTrustListAlternatives([a, b], verify),
        ).resolves.toBe(revoked);
        expect(verify).toHaveBeenCalledTimes(1);
    });

    it("reports the reason of a later entry that trusts the issuer", async () => {
        const revoked = {
            verified: false,
            failure: { type: "credential_revoked" },
        };
        const verify = vi
            .fn()
            .mockResolvedValueOnce(untrusted(1))
            .mockResolvedValueOnce(revoked);

        await expect(
            verifyWithTrustListAlternatives([a, b], verify),
        ).resolves.toBe(revoked);
    });
});

describe("verifierTrustOptions federation anchors", () => {
    it("trusts the anchors of every openid_federation entry", () => {
        const options = verifierTrustOptions({
            trustLists: [],
            tenantId: "tenant",
            authorities: [
                federation,
                {
                    type: "openid_federation",
                    values: ["https://other-ta.example.org"],
                },
            ],
            skewSeconds: undefined,
        });

        expect(
            options.federationTrustSource?.trustAnchors.map((a) => a.entityId),
        ).toEqual(["https://ta.example.org/", "https://other-ta.example.org"]);
    });
});
