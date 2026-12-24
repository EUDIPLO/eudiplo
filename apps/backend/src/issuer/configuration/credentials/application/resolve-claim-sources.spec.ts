import { describe, expect, it, vi } from "vitest";
import type { RecordEventInput } from "../../../../event-register/ports/event-recorder.js";
import type { SessionData } from "../../../../session/domain/session-data.js";
import { claimPathKey } from "../domain/claim-source-values.js";
import { CredentialClaimsResolutionError } from "../domain/credential-claims.js";
import { SubjectBindingRejected } from "../domain/subject-binding.js";
import type {
    ClaimSourceAnswer,
    ClaimSourceCalls,
} from "../ports/claim-source-calls.js";
import type { ClaimSources } from "../schemas/claim-sources.schema.js";
import { ResolveClaimSources } from "./resolve-claim-sources.js";

const NOW = new Date("2026-12-12T12:00:00Z");
const session = {
    id: "session-1",
    tenantId: "tenant-1",
    reference: "ref-1",
} as SessionData;

const MATCH = "http://uri.etsi.org/19478/VerificationResult/Match";
const VARIATION =
    "http://uri.etsi.org/19478/VerificationResult/MatchWithVariation";
const NO_MATCH = "http://uri.etsi.org/19478/VerificationResult/NoMatch";

function answered(
    values: Record<string, unknown>,
    options: { retrievedAt?: Date; validUntil?: Date; session?: string } = {},
): ClaimSourceAnswer {
    return {
        status: "answered",
        values: new Map(
            Object.entries(values).map(([path, value]) => [
                claimPathKey(path.split(".")),
                value,
            ]),
        ),
        retrievedAt: options.retrievedAt ?? NOW,
        ...(options.validUntil ? { validUntil: options.validUntil } : {}),
        session: "session" in options ? options.session : "session-1",
        raw: values,
    };
}

function setup(
    answers: Record<string, ClaimSourceAnswer | Error>,
    verify?: ClaimSourceCalls["verify"],
) {
    const recorded: RecordEventInput[] = [];
    const events = {
        record: vi.fn(async (event: RecordEventInput) => {
            recorded.push(event);
        }),
        recordQuietly: vi.fn(async (event: RecordEventInput) => {
            recorded.push(event);
        }),
        keyedDigest: vi.fn(async () => "hmac-sha-256:digest"),
    };
    const logger = { warn: vi.fn() };
    const calls: ClaimSourceCalls = {
        query: vi.fn(async (source) => {
            const answer = answers[source.id];
            if (answer instanceof Error) throw answer;
            if (!answer) throw new Error(`unknown ${source.id}`);
            return answer;
        }),
        verify: verify ?? vi.fn(),
    };
    const resolve = new ResolveClaimSources(calls, events, logger, () => NOW);
    const run = (rules: ClaimSources, defaults = {}) =>
        resolve.execute({
            session,
            credentialConfigurationId: "residence",
            rules,
            defaults,
        });
    return { run, calls, recorded, logger };
}

const provider = (id: string) => ({ type: "attributeProvider" as const, id });

describe("ResolveClaimSources", () => {
    it("takes the earliest end of validity among the sources used", async () => {
        const at = (day: number) => new Date(Date.UTC(2027, 0, day));
        const source = (id: string) => ({
            type: "attributeProvider" as const,
            id,
        });
        const { run } = setup({
            a: answered({ town: "Berlin" }, { validUntil: at(20) }),
            b: answered({ zip: "1" }, { validUntil: at(10) }),
            // Asked for a claim it does not have, so its end does not count.
            c: answered({}, { validUntil: at(1) }),
        });
        const result = await run({
            claims: [
                { path: ["town"], sources: [source("c"), source("a")] },
                { path: ["zip"], sources: [source("b")] },
            ],
        } as unknown as ClaimSources);
        expect(result).toMatchObject({
            claims: { town: "Berlin", zip: "1" },
            validUntil: at(10),
        });
    });

    it("tries the permitted sources in order and calls each source once", async () => {
        const { run, calls, recorded } = setup({
            cases: answered({ address: "Main St 1" }),
            register: answered({ birth_place: "Turin", address: "Old St" }),
        });
        const result = await run(
            {
                claims: [
                    {
                        path: ["address"],
                        sources: [provider("cases"), provider("register")],
                    },
                    {
                        path: ["birth_place"],
                        sources: [provider("cases"), provider("register")],
                    },
                ],
            },
            { category: "urn:etsi:esi:eaa:eu:qualified", address: "default" },
        );
        expect(result).toEqual({
            deferred: false,
            remote: true,
            session: "session-1",
            claims: {
                category: "urn:etsi:esi:eaa:eu:qualified",
                address: "Main St 1",
                birth_place: "Turin",
            },
        });
        expect(calls.query).toHaveBeenCalledTimes(2);
        expect(calls.query).toHaveBeenCalledWith(
            provider("cases"),
            expect.objectContaining({ paths: [["address"], ["birth_place"]] }),
        );
        expect(recorded).toHaveLength(2);
        expect(recorded[0]).toMatchObject({
            type: "claim_source.called",
            sessionId: "session-1",
            reference: "ref-1",
            details: {
                sourceType: "attributeProvider",
                sourceId: "cases",
                interface: "claims",
                status: "answered",
                claims: ["address"],
                answerDigest: "hmac-sha-256:digest",
            },
        });
        // No claim value in the register.
        expect(JSON.stringify(recorded)).not.toContain("Main St");
    });

    it("counts a failing source as unavailable, records the failure and logs its cause", async () => {
        const { run, recorded, logger } = setup({
            cases: new Error("Request to https://cases.example failed"),
            register: answered({ address: "Main St 1" }),
        });
        const result = await run({
            claims: [
                {
                    path: ["address"],
                    sources: [provider("cases"), provider("register")],
                },
            ],
        });
        expect(result.claims).toEqual({ address: "Main St 1" });
        expect(recorded[0]).toMatchObject({
            outcome: "failure",
            reason: "The claim source call failed",
            diagnosis: "Request to https://cases.example failed",
            details: { sourceId: "cases", status: "failed" },
        });
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
            "[tenant-1] Claim source attributeProvider 'cases' (claims) failed: sessionId=session-1, credentialConfigurationId=residence, error=\"Request to https://cases.example failed\"",
        );
    });

    it("tries the next source after a malformed valid_until", async () => {
        const { run, recorded } = setup({
            cases: new CredentialClaimsResolutionError(
                "valid_until_invalid",
                "not an RFC 3339 date-time",
            ),
            register: answered({ address: "Main St 1" }),
        });
        const result = await run({
            claims: [
                {
                    path: ["address"],
                    sources: [provider("cases"), provider("register")],
                },
            ],
        });
        expect(result.claims).toEqual({ address: "Main St 1" });
        expect(recorded[0]).toMatchObject({
            outcome: "failure",
            details: { sourceId: "cases", status: "failed" },
        });
    });

    it("skips values older than maxAgeSeconds", async () => {
        const { run } = setup({
            cases: answered(
                { address: "Old St" },
                { retrievedAt: new Date(NOW.getTime() - 3_601_000) },
            ),
            register: answered({ address: "Main St 1" }),
        });
        const result = await run({
            claims: [
                {
                    path: ["address"],
                    sources: [provider("cases"), provider("register")],
                    maxAgeSeconds: 3600,
                },
            ],
        });
        expect(result.claims).toEqual({ address: "Main St 1" });
    });

    it.each([
        ["a minute ahead (clock skew)", 60_000, "Future St"],
        ["further in the future", 61_000, "Main St 1"],
    ])(
        "takes a retrieved_at %s as recent only within the clock skew",
        async (_, ahead, expected) => {
            const { run } = setup({
                cases: answered(
                    { address: "Future St" },
                    { retrievedAt: new Date(NOW.getTime() + ahead) },
                ),
                register: answered({ address: "Main St 1" }),
            });
            const result = await run({
                claims: [
                    {
                        path: ["address"],
                        sources: [provider("cases"), provider("register")],
                        maxAgeSeconds: 3600,
                    },
                ],
            });
            expect(result.claims).toEqual({ address: expected });
        },
    );

    it("applies onMissing: fail names the claim, defer defers, omit leaves it out", async () => {
        const rules = (onMissing: "fail" | "defer" | "omit") => ({
            claims: [
                {
                    path: ["address"],
                    sources: [provider("cases")],
                    onMissing,
                },
            ],
            deferInterval: 60,
        });
        const { run } = setup({ cases: answered({}) });
        await expect(run(rules("fail"))).rejects.toMatchObject({
            name: "CredentialClaimsResolutionError",
            code: "claims_unavailable",
            message: expect.stringContaining("address"),
        });
        await expect(run(rules("defer"))).resolves.toEqual({
            deferred: true,
            interval: 60,
        });
        await expect(
            run(rules("omit"), { address: "default", other: 1 }),
        ).resolves.toMatchObject({ claims: { other: 1 } });
    });

    it("treats a deferred source answer as no value", async () => {
        const { run } = setup({
            cases: { status: "deferred", raw: { deferred: true } },
        });
        await expect(
            run({
                claims: [
                    {
                        path: ["address"],
                        sources: [provider("cases")],
                        onMissing: "defer",
                    },
                ],
            }),
        ).resolves.toEqual({ deferred: true, interval: 5 });
    });

    it("reports no session when a contributing answer carried none", async () => {
        const { run } = setup({
            cases: answered({ address: "Main St 1" }, { session: undefined }),
        });
        const result = await run({
            claims: [{ path: ["address"], sources: [provider("cases")] }],
        });
        expect(result.session).toBeUndefined();
    });

    it("verifies values at an authentic source and takes its value on MatchWithVariation", async () => {
        const verify = vi.fn().mockResolvedValue({
            status: "answered",
            results: [
                {
                    attributeIdentifier: "urn:attr:address",
                    attributeVerificationResult: VARIATION,
                    attributeValue: { street: "Main Street 1" },
                },
                {
                    attributeIdentifier: "urn:attr:name",
                    attributeVerificationResult: MATCH,
                    attributeValue: { name: "Ada" },
                },
            ],
            raw: {},
            attestedBy: { provider: "Register Agency" },
        });
        const { run, recorded } = setup(
            {
                cases: answered({
                    address: { street: "Main St 1" },
                    name: { name: "Ada" },
                }),
            },
            verify,
        );
        const result = await run({
            claims: [
                {
                    path: ["address"],
                    sources: [provider("cases")],
                    verify: {
                        source: "register",
                        attributeIdentifier: "urn:attr:address",
                    },
                },
                {
                    path: ["name"],
                    sources: [provider("cases")],
                    verify: {
                        source: "register",
                        attributeIdentifier: "urn:attr:name",
                    },
                },
            ],
        });
        expect(verify).toHaveBeenCalledTimes(1);
        expect(result.claims).toEqual({
            address: { street: "Main Street 1" },
            name: { name: "Ada" },
        });
        expect(recorded.at(-1)).toMatchObject({
            details: {
                sourceType: "etsi-119478",
                sourceId: "register",
                interface: "verify",
                results: { address: VARIATION, name: MATCH },
                attestedBy: { provider: "Register Agency" },
            },
        });
    });

    it("fails or defers unverified claims as configured", async () => {
        const verify = vi.fn().mockResolvedValue({
            status: "answered",
            results: [
                {
                    attributeIdentifier: "urn:attr:address",
                    attributeVerificationResult: NO_MATCH,
                },
            ],
            raw: {},
        });
        const { run } = setup(
            { cases: answered({ address: { street: "Main St 1" } }) },
            verify,
        );
        const rules = (onUnverified: "fail" | "defer") => ({
            claims: [
                {
                    path: ["address"],
                    sources: [provider("cases")],
                    verify: {
                        source: "register",
                        attributeIdentifier: "urn:attr:address",
                        onUnverified,
                    },
                },
            ],
        });
        await expect(run(rules("fail"))).rejects.toMatchObject({
            code: "claims_unavailable",
        });
        await expect(run(rules("defer"))).resolves.toMatchObject({
            deferred: true,
        });
    });

    it("does not verify a value that is not a JSON object", async () => {
        const verify = vi.fn();
        const { run } = setup({ cases: answered({ address: "text" }) }, verify);
        await expect(
            run({
                claims: [
                    {
                        path: ["address"],
                        sources: [provider("cases")],
                        verify: {
                            source: "register",
                            attributeIdentifier: "urn:attr:address",
                        },
                    },
                ],
            }),
        ).rejects.toMatchObject({ code: "claims_unavailable" });
        expect(verify).not.toHaveBeenCalled();
    });

    it("holds the credential for review when an authentic source holds the person", async () => {
        const { run } = setup({ register: { status: "held" } });
        await expect(
            run({
                claims: [
                    {
                        path: ["address"],
                        sources: [{ type: "etsi-119478", id: "register" }],
                        onMissing: "omit",
                    },
                ],
            }),
        ).resolves.toEqual({
            deferred: true,
            interval: 5,
            heldForReview: true,
        });
    });

    it("ends the request when the holder binding rejects the person", async () => {
        const rejected = new SubjectBindingRejected({
            credentialConfigurationId: "residence",
            stage: "authentic_source",
            outcome: "mismatch",
            action: "reject",
            checkedAt: NOW.toISOString(),
            fields: [],
        });
        const { run } = setup({
            register: rejected,
            cases: answered({ address: "x" }),
        });
        await expect(
            run({
                claims: [
                    {
                        path: ["address"],
                        sources: [
                            { type: "etsi-119478", id: "register" },
                            provider("cases"),
                        ],
                    },
                ],
            }),
        ).rejects.toBe(rejected);
    });
    it("holds for review when an authentic source holds the person, with the default onMissing", async () => {
        const { run } = setup({ register: { status: "held" } });
        await expect(
            run({
                claims: [
                    {
                        path: ["address"],
                        sources: [{ type: "etsi-119478", id: "register" }],
                    },
                ],
            }),
        ).resolves.toEqual({
            deferred: true,
            interval: 5,
            heldForReview: true,
        });
    });

    it("holds for review when the verifying authentic source holds the person", async () => {
        const verify = vi.fn().mockResolvedValue({ status: "held" });
        const { run } = setup(
            { cases: answered({ address: { a: 1 } }) },
            verify,
        );
        await expect(
            run({
                claims: [
                    {
                        path: ["address"],
                        sources: [provider("cases")],
                        verify: {
                            source: "register",
                            attributeIdentifier: "urn:attr:address",
                        },
                    },
                ],
            }),
        ).resolves.toMatchObject({ deferred: true, heldForReview: true });
    });

    it("holds for review even when another claim stays unverified", async () => {
        const verify = vi.fn(async (sourceId: string) => {
            if (sourceId === "register") return { status: "held" as const };
            throw new Error("unreachable");
        });
        const { run } = setup(
            { cases: answered({ address: { a: 1 }, residence: { b: 2 } }) },
            verify as never,
        );
        await expect(
            run({
                claims: [
                    {
                        path: ["address"],
                        sources: [provider("cases")],
                        verify: {
                            source: "register",
                            attributeIdentifier: "urn:attr:address",
                        },
                    },
                    {
                        path: ["residence"],
                        sources: [provider("cases")],
                        verify: {
                            source: "other-register",
                            attributeIdentifier: "urn:attr:residence",
                        },
                    },
                ],
            }),
        ).resolves.toMatchObject({ deferred: true, heldForReview: true });
    });

    describe("verification", () => {
        const verifiedRule = (verifyExtra: Record<string, unknown> = {}) => ({
            claims: [
                {
                    path: ["address"],
                    sources: [provider("cases")],
                    verify: {
                        source: "register",
                        attributeIdentifier: "urn:attr:address",
                        ...verifyExtra,
                    },
                },
            ],
        });

        it("records a failing verify call and treats the claim as unverified", async () => {
            const verify = vi.fn().mockRejectedValue(new Error("boom"));
            const { run, recorded } = setup(
                { cases: answered({ address: { a: 1 } }) },
                verify,
            );
            await expect(run(verifiedRule())).rejects.toMatchObject({
                code: "claims_unavailable",
            });
            expect(recorded.at(-1)).toMatchObject({
                outcome: "failure",
                details: { interface: "verify", status: "failed" },
            });
        });

        it("does not take a Match without attributeValue as verified", async () => {
            const verify = vi.fn().mockResolvedValue({
                status: "answered",
                results: [
                    {
                        attributeIdentifier: "urn:attr:address",
                        attributeVerificationResult: MATCH,
                    },
                ],
                raw: {},
            });
            const { run } = setup(
                { cases: answered({ address: { a: 1 } }) },
                verify,
            );
            await expect(run(verifiedRule())).rejects.toMatchObject({
                code: "claims_unavailable",
            });
        });

        it("keeps the checked value on MatchWithVariation with useAuthenticSourceValue: false", async () => {
            const verify = vi.fn().mockResolvedValue({
                status: "answered",
                results: [
                    {
                        attributeIdentifier: "urn:attr:address",
                        attributeVerificationResult: VARIATION,
                        attributeValue: { a: 2 },
                    },
                ],
                raw: {},
            });
            const { run } = setup(
                { cases: answered({ address: { a: 1 } }) },
                verify,
            );
            const result = await run(
                verifiedRule({ useAuthenticSourceValue: false }),
            );
            expect(result.claims).toEqual({ address: { a: 1 } });
        });
    });

    it("reports no session when contributing answers carried different sessions", async () => {
        const { run } = setup({
            a: answered({ x: 1 }, { session: "session-1" }),
            b: answered({ y: 2 }, { session: "session-2" }),
        });
        const result = await run({
            claims: [
                { path: ["x"], sources: [provider("a")] },
                { path: ["y"], sources: [provider("b")] },
            ],
        });
        expect(result.deferred).toBe(false);
        expect(result.session).toBeUndefined();
    });
});
