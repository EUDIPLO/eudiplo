import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../../../session/domain/session-data.js";
import type { SealedRefreshGrant } from "../domain/sealed-refresh-grant.js";
import {
    inlineSealedClaims,
    ResolveSealedClaims,
    renewalSession,
    sealedGrantContext,
} from "./sealed-refresh-claims.js";

const session = {
    id: "session-1",
    tenantId: "tenant-1",
    credentials: [{ vct: "presented" }],
} as unknown as SessionData;
const identity = { iss: "https://as", sub: "session-1", token_claims: {} };
const withoutApproval = { findForTenant: vi.fn(async () => null) };
/** Keeps only "hook", the endpoint the tenant has, for issuance. */
const endpoints = {
    usableForRenewal: vi.fn(
        async (_tenantId: string, id: string) => id === "hook",
    ),
};

describe("ResolveSealedClaims", () => {
    it("resolves every granted configuration and checks the subject binding", async () => {
        const claims = {
            resolveClaims: vi.fn(async ({ credentialConfigurationId }) =>
                credentialConfigurationId === "static"
                    ? undefined
                    : {
                          deferred: false as const,
                          claims: { id: credentialConfigurationId },
                          validUntil: new Date("2027-01-01T00:00:00Z"),
                          remote: true,
                          session: "session-1",
                      },
            ),
        };
        const subjectBinding = { execute: vi.fn(async () => undefined) };

        const result = await new ResolveSealedClaims(
            claims,
            subjectBinding,
            withoutApproval,
            endpoints,
        ).execute({
            session,
            credentialConfigurationIds: ["pid", "static"],
            identity,
        });

        // Without a source, a configuration is issued from its defaults.
        expect(result).toEqual({
            claims: { pid: { id: "pid" } },
            validUntil: { pid: "2027-01-01T00:00:00.000Z" },
        });
        expect(claims.resolveClaims).toHaveBeenCalledWith(
            expect.objectContaining({
                credentialConfigurationId: "pid",
                identity,
                credentials: session.credentials,
            }),
        );
        expect(subjectBinding.execute).toHaveBeenCalledWith(
            expect.objectContaining({
                credentialConfigurationId: "pid",
                stage: "credential_request",
                storedByCaller: true,
                sourceAnswer: { session: "session-1" },
            }),
        );
    });

    it("seals nothing when a source or the subject binding defers", async () => {
        const deferring = new ResolveSealedClaims(
            {
                resolveClaims: vi.fn(async () => ({
                    deferred: true as const,
                    interval: 5,
                })),
            },
            { execute: vi.fn() },
            withoutApproval,
            endpoints,
        );
        await expect(
            deferring.execute({
                session,
                credentialConfigurationIds: ["pid"],
                identity,
            }),
        ).resolves.toBeUndefined();

        const held = new ResolveSealedClaims(
            {
                resolveClaims: vi.fn(async () => ({
                    deferred: false as const,
                    claims: { a: 1 },
                })),
            },
            { execute: vi.fn(async () => ({ action: "defer" }) as any) },
            withoutApproval,
            endpoints,
        );
        await expect(
            held.execute({
                session,
                credentialConfigurationIds: ["pid"],
                identity,
            }),
        ).resolves.toBeUndefined();
    });
});

describe("ResolveSealedClaims with a webhook endpoint", () => {
    it.each([
        ["hook", { claims: {}, webhookEndpointId: "hook" }],
        ["invented", { claims: {} }],
    ])(
        "seals %s only when it is kept for the issuance side",
        async (webhookEndpointId, expected) => {
            await expect(
                new ResolveSealedClaims(
                    { resolveClaims: vi.fn(async () => undefined) },
                    { execute: vi.fn(async () => undefined) },
                    withoutApproval,
                    endpoints,
                ).execute({
                    session: { ...session, webhookEndpointId },
                    credentialConfigurationIds: ["pid"],
                    identity,
                }),
            ).resolves.toEqual(expected);
            expect(endpoints.usableForRenewal).toHaveBeenLastCalledWith(
                "tenant-1",
                webhookEndpointId,
            );
        },
    );
});

describe("ResolveSealedClaims.markedEndpoint", () => {
    it("asks for no endpoint when the grant names none", async () => {
        endpoints.usableForRenewal.mockClear();

        await expect(
            new ResolveSealedClaims(
                { resolveClaims: vi.fn() },
                { execute: vi.fn() },
                withoutApproval,
                endpoints,
            ).markedEndpoint("tenant-1", undefined),
        ).resolves.toBeUndefined();

        expect(endpoints.usableForRenewal).not.toHaveBeenCalled();
    });
});

describe("ResolveSealedClaims with approval", () => {
    it("seals nothing and resolves no claims when a granted configuration requires approval", async () => {
        const claims = { resolveClaims: vi.fn() };
        const subjectBinding = { execute: vi.fn() };
        const configurations = {
            findForTenant: vi.fn(async (_tenantId: string, id: string) =>
                id === "reviewed" ? ({ approval: {} } as any) : null,
            ),
        };

        await expect(
            new ResolveSealedClaims(
                claims,
                subjectBinding,
                configurations,
                endpoints,
            ).execute({
                session,
                credentialConfigurationIds: ["pid", "reviewed"],
                identity,
            }),
        ).resolves.toBeUndefined();
        expect(configurations.findForTenant).toHaveBeenCalledWith(
            "tenant-1",
            "reviewed",
        );
        // The attribute provider is not asked for claims that are not sealed.
        expect(claims.resolveClaims).not.toHaveBeenCalled();
        expect(subjectBinding.execute).not.toHaveBeenCalled();
    });
});

describe("inlineSealedClaims", () => {
    it("replaces the sources of the sealed configurations only", () => {
        const payload = inlineSealedClaims(
            {
                credentialPayload: {
                    response_type: "uri",
                    flow: "authorization_code",
                    credentialConfigurationIds: ["pid", "other"],
                    credentialClaims: {
                        pid: {
                            type: "attributeProvider",
                            attributeProviderId: "p",
                        },
                        other: { type: "inline", claims: { o: 1 } },
                    },
                },
            },
            {
                claims: { pid: { given_name: "Erika" } },
                validUntil: { pid: "2027-01-01T00:00:00.000Z" },
            },
        );

        expect(payload?.credentialClaims).toEqual({
            pid: {
                type: "inline",
                claims: { given_name: "Erika" },
                validUntil: "2027-01-01T00:00:00.000Z",
            },
            other: { type: "inline", claims: { o: 1 } },
        });
        expect(payload?.credentialConfigurationIds).toEqual(["pid", "other"]);
    });
});

describe("renewalSession", () => {
    it("carries the sealed grant into a consumed issuance session", () => {
        const grant: SealedRefreshGrant = {
            v: 1,
            gid: "g",
            jti: "j",
            tid: "tenant-1",
            srv: "built-in",
            exp: 1,
            flow: "authorization_code",
            cid: "wallet",
            cfg: ["pid"],
            req: ["pid"],
            claims: { pid: { given_name: "Erika" } },
            vu: { pid: "2027-01-01T00:00:00.000Z" },
            cpc: ["pres"],
            lt: { pid: 600 },
            wh: "hook",
            ref: "order-7",
        };

        const accessTokenExpiresAt = new Date("2026-12-21T12:05:00Z");
        const renewal = renewalSession(
            grant,
            {
                dpopJkt: "jkt",
                clientKeyJkt: "ckjkt",
                webhookEndpointId: "hook",
            },
            accessTokenExpiresAt,
        );

        expect(renewal).toMatchObject({
            tenantId: "tenant-1",
            reference: "order-7",
            credentialConfigurationIds: ["pid"],
            completedPresentationConfigIds: ["pres"],
            credentialLifetimes: { pid: 600 },
            webhookEndpointId: "hook",
            dpop_jkt: "jkt",
            client_key_jkt: "ckjkt",
            consumed: true,
            // The sealed claims are kept only while the access token lives,
            // plus a minute for clock tolerance.
            claimsExpireAt: new Date("2026-12-21T12:06:00Z"),
            auth_queries: {
                client_id: "wallet",
                authorization_details: [
                    {
                        type: "openid_credential",
                        credential_configuration_id: "pid",
                    },
                ],
            },
            credentialPayload: {
                flow: "authorization_code",
                credentialClaims: {
                    pid: {
                        type: "inline",
                        claims: { given_name: "Erika" },
                        sealed: true,
                        validUntil: "2027-01-01T00:00:00.000Z",
                    },
                },
            },
        });
        expect(renewal.id).not.toBe(
            renewalSession(
                grant,
                { webhookEndpointId: undefined },
                accessTokenExpiresAt,
            ).id,
        );
    });

    it("keeps from the session only what is not personal data", () => {
        const kept = {
            ...session,
            reference: "order-7",
            credentialPayload: {
                response_type: "uri",
                flow: "pre_authorized_code",
                credentialConfigurationIds: ["pid"],
            },
            completedPresentationConfigIds: [],
            webhookEndpointId: "invented",
        } as SessionData;
        // The webhook endpoint comes from the sealed claims, which checked it.
        expect(sealedGrantContext(kept, {})).toEqual({
            flow: "pre_authorized_code",
            ref: "order-7",
        });
        expect(
            sealedGrantContext(kept, { webhookEndpointId: "hook" }),
        ).toMatchObject({ wh: "hook" });
    });
});
