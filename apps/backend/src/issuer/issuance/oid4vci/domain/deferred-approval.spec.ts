import { describe, expect, it } from "vitest";
import {
    addApproval,
    approvalsRequired,
    type DeferredApproval,
    DeferredApprovalRefused,
    datasetDigest,
    isApproved,
} from "./deferred-approval.js";

const approval = (approver: string, digest = "d"): DeferredApproval => ({
    approver,
    approvedAt: "2026-12-01T00:00:00.000Z",
    datasetDigest: digest,
});

function refusal(run: () => unknown): string | undefined {
    try {
        run();
    } catch (error) {
        if (error instanceof DeferredApprovalRefused) return error.code;
        throw error;
    }
    return undefined;
}

describe("datasetDigest", () => {
    const dataset = {
        credentialConfigurationId: "pid",
        claims: { given_name: "Ada", address: { town: "Berlin", zip: "1" } },
        holderCnf: { kty: "EC", crv: "P-256", x: "x", y: "y" },
    };

    it("does not depend on the order of object keys", () => {
        expect(datasetDigest(dataset)).toBe(
            datasetDigest({
                holderCnf: { y: "y", x: "x", crv: "P-256", kty: "EC" },
                claims: {
                    address: { zip: "1", town: "Berlin" },
                    given_name: "Ada",
                },
                credentialConfigurationId: "pid",
            }),
        );
    });

    it("changes with any claim, the configuration or the holder key", () => {
        const base = datasetDigest(dataset);
        expect(datasetDigest({ ...dataset, validUntil: null })).toBe(base);
        expect(datasetDigest({ ...dataset, validUntil: new Date(0) })).not.toBe(
            base,
        );
        expect(
            datasetDigest({
                ...dataset,
                claims: { ...dataset.claims, given_name: "Bob" },
            }),
        ).not.toBe(base);
        expect(
            datasetDigest({ ...dataset, credentialConfigurationId: "other" }),
        ).not.toBe(base);
        expect(datasetDigest({ ...dataset, holderCnf: null })).not.toBe(base);
    });

    it("is base64url SHA-256", () => {
        expect(datasetDigest(dataset)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });
});

describe("addApproval", () => {
    const state = {
        datasetDigest: "d",
        approvalsRequired: 1,
        approvals: [] as DeferredApproval[],
        offerCreatedBy: "client:creator",
    };

    it("counts an approval of the current digest", () => {
        const approvals = addApproval(state, approval("user:a"));
        expect(approvals).toHaveLength(1);
        expect(isApproved({ ...state, approvals })).toBe(true);
    });

    it("refuses a stale digest", () => {
        expect(
            refusal(() => addApproval(state, approval("user:a", "old"))),
        ).toBe("stale_digest");
    });

    it("refuses a transaction without a dataset or without an approval rule", () => {
        expect(
            refusal(() =>
                addApproval(
                    { ...state, datasetDigest: null },
                    approval("user:a"),
                ),
            ),
        ).toBe("not_awaiting_approval");
        expect(
            refusal(() =>
                addApproval(
                    { ...state, approvalsRequired: 0 },
                    approval("user:a"),
                ),
            ),
        ).toBe("not_awaiting_approval");
    });

    it("lets the offer creator give the only approval without four eyes", () => {
        expect(addApproval(state, approval("client:creator"))).toHaveLength(1);
    });

    describe("four eyes", () => {
        const fourEyes = { ...state, approvalsRequired: 2 };

        it("leaves one approval short of issuance", () => {
            const approvals = addApproval(fourEyes, approval("user:a"));
            expect(isApproved({ ...fourEyes, approvals })).toBe(false);
        });

        it("refuses the same approver twice", () => {
            expect(
                refusal(() =>
                    addApproval(
                        { ...fourEyes, approvals: [approval("user:a")] },
                        approval("user:a"),
                    ),
                ),
            ).toBe("already_approved");
        });

        it("refuses the offer creator as second approver, but not as first", () => {
            expect(
                refusal(() =>
                    addApproval(
                        { ...fourEyes, approvals: [approval("user:a")] },
                        approval("client:creator"),
                    ),
                ),
            ).toBe("creator_cannot_approve");
            const first = addApproval(fourEyes, approval("client:creator"));
            const approvals = addApproval(
                { ...fourEyes, approvals: first },
                approval("user:b"),
            );
            expect(isApproved({ ...fourEyes, approvals })).toBe(true);
        });
    });
});

describe("approvalsRequired", () => {
    it("is two with four eyes and one otherwise", () => {
        expect(approvalsRequired({ fourEyes: true })).toBe(2);
        expect(approvalsRequired({})).toBe(1);
    });
});
