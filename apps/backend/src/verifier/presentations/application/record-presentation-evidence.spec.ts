import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    RecordPresentationEvidence,
    type RequestEvidence,
} from "./record-presentation-evidence.js";

const config = {
    id: "age-check",
    tenantId: "tenant",
    updatedAt: new Date(),
    dcql_query: {
        credentials: [
            {
                id: "pid",
                format: "dc+sd-jwt",
                meta: { vct_values: ["urn:eudi:pid:de:1"] },
                claims: [{ path: ["family_name"], values: ["Mustermann"] }],
                trusted_authorities: [{ values: ["https://anchor"] }],
            },
        ],
    },
    transaction_data: [{ type: "payment", payee: "Jane" }],
};
const evidence: RequestEvidence = {
    tenantId: "tenant",
    sessionId: "session",
    createdBy: "client:shop",
    protocol: "openid4vp",
    config,
};
const rejection = {
    tenantId: "tenant",
    sessionId: "session",
    presentationConfigId: "age-check",
    source: "wallet",
} as const;
const request = {
    presentationConfigId: "age-check",
    configurationDigest: "hmac-sha-256:config",
    protocol: "openid4vp",
    requestedBy: { type: "client", clientId: "shop" },
    requestedClaims: [
        {
            id: "pid",
            format: "dc+sd-jwt",
            types: ["urn:eudi:pid:de:1"],
            claims: ["family_name"],
        },
    ],
};

describe("RecordPresentationEvidence", () => {
    const events = {
        record: vi.fn(),
        recordQuietly: vi.fn(),
        keyedDigest: vi.fn(),
    };
    const warn = vi.fn();
    const useCase = new RecordPresentationEvidence(events, warn);

    beforeEach(() => {
        vi.resetAllMocks();
        events.keyedDigest.mockResolvedValue("hmac-sha-256:config");
    });

    it("records a request, its configuration as a keyed digest only", async () => {
        await useCase.requested(evidence);

        // No `reference`.
        expect(events.record).toHaveBeenCalledExactlyOnceWith({
            tenantId: "tenant",
            type: "presentation.requested",
            sessionId: "session",
            details: request,
        });
        expect(events.keyedDigest).toHaveBeenCalledExactlyOnceWith("tenant", {
            id: "age-check",
            dcql_query: config.dcql_query,
            transaction_data: config.transaction_data,
        });
    });

    it("marks a list of claims it had to cut", async () => {
        const [query] = config.dcql_query.credentials;
        const large = {
            ...evidence,
            queries: [query, { ...query, id: "x".repeat(20_000) }],
        };

        await useCase.requested(large);
        await useCase.accepted(large);

        for (const recorded of [events.record, events.recordQuietly]) {
            expect(recorded.mock.calls[0][0].details).toMatchObject({
                requestedClaims: request.requestedClaims,
                requestedClaimsTruncated: true,
            });
        }
        // The digest covers the whole configuration.
        expect(events.keyedDigest.mock.calls[0][1].dcql_query).toBe(
            config.dcql_query,
        );
    });

    it("fails a request it cannot record", async () => {
        events.keyedDigest.mockRejectedValueOnce(new Error("no key"));
        await expect(useCase.requested(evidence)).rejects.toThrow("no key");
        events.record.mockRejectedValue(new Error("register down"));
        await expect(useCase.requested(evidence)).rejects.toThrow(
            "register down",
        );
    });

    it("records an accepted presentation with its checks", async () => {
        await useCase.accepted(evidence);

        expect(events.record).not.toHaveBeenCalled();
        expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith({
            tenantId: "tenant",
            type: "presentation.accepted",
            sessionId: "session",
            details: {
                ...request,
                checks: {
                    signature: "passed",
                    trust: "passed",
                    status: "passed",
                    keyBinding: "passed",
                    nonce: "passed",
                },
            },
        });
    });

    it("records an accepted presentation also without its digest", async () => {
        events.keyedDigest.mockRejectedValue(new Error("no key"));

        await useCase.accepted(evidence);

        expect(events.recordQuietly.mock.calls[0][0].details).toMatchObject({
            configurationDigest: null,
            requestedClaims: request.requestedClaims,
        });
        expect(warn).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining("no key"),
        );
    });

    it.each([
        [
            "wallet",
            "Jane said no",
            "The wallet returned an error",
            "wallet_other",
        ],
        [
            "verifier",
            "credential_revoked",
            "The presentation could not be verified",
            "credential_revoked",
        ],
    ] as const)(
        "records a failure decided by the %s",
        async (source, code, reason, error) => {
            await useCase.rejected({
                ...rejection,
                createdBy: "user",
                source,
                code,
            });

            expect(events.recordQuietly).toHaveBeenCalledExactlyOnceWith({
                tenantId: "tenant",
                type: "presentation.rejected",
                outcome: "failure",
                sessionId: "session",
                reason,
                details: {
                    presentationConfigId: "age-check",
                    source,
                    error,
                },
            });
        },
    );

    it("records only the accepted presentation of a sign-in, which anyone can start", async () => {
        const createdBy = "oidc_client:shop";
        await useCase.requested({ ...evidence, createdBy });
        await useCase.rejected({ ...rejection, createdBy });
        expect(events.record).not.toHaveBeenCalled();
        expect(events.recordQuietly).not.toHaveBeenCalled();

        await useCase.accepted({ ...evidence, createdBy });
        expect(
            events.recordQuietly.mock.calls[0][0].details.requestedBy,
        ).toEqual({ type: "oidc_client", clientId: "shop" });
    });

    it("records nothing for a presentation of an authorization of an issuance", async () => {
        await useCase.requested({ ...evidence, createdBy: undefined });
        await useCase.accepted({ ...evidence, createdBy: null });
        await useCase.rejected({ ...rejection, createdBy: undefined });

        expect(events.record).not.toHaveBeenCalled();
        expect(events.recordQuietly).not.toHaveBeenCalled();
    });
});
