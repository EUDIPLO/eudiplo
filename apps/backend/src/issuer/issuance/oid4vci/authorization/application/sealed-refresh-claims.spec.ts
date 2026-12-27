import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../../../../../session/domain/session-data.js";
import type { SealedRefreshGrant } from "../domain/sealed-refresh-grant.js";
import {
    inlineSealedClaims,
    ResolveSealedClaims,
    renewalForEndpoints,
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
            renewalSession(grant, {}, accessTokenExpiresAt).id,
        );
    });

    it("keeps from the session only what is not personal data", () => {
        expect(
            sealedGrantContext({
                ...session,
                reference: "order-7",
                credentialPayload: {
                    response_type: "uri",
                    flow: "pre_authorized_code",
                    credentialConfigurationIds: ["pid"],
                },
                completedPresentationConfigIds: [],
            } as SessionData),
        ).toEqual({ flow: "pre_authorized_code", ref: "order-7" });
    });
});

describe("renewalForEndpoints", () => {
    const grant: SealedRefreshGrant = {
        v: 1,
        gid: "g",
        jti: "j",
        tid: "tenant-1",
        srv: "built-in",
        exp: 1,
        cfg: ["pid"],
        claims: { pid: { given_name: "Erika" } },
        wh: "hook",
    };

    const renewal = () => renewalSession(grant, {}, new Date());

    it("keeps the webhook endpoint the issuance side may send to", async () => {
        const endpoints = { usableForRenewal: vi.fn(async () => true) };
        const session = renewal();

        await expect(renewalForEndpoints(session, endpoints)).resolves.toBe(
            session,
        );
        expect(endpoints.usableForRenewal).toHaveBeenCalledWith(
            "tenant-1",
            "hook",
        );
    });

    it("drops an endpoint that is recorded for the presentation side alone from the session, not from the grant", async () => {
        const endpoints = { usableForRenewal: vi.fn(async () => false) };
        const session = renewal();

        const stored = await renewalForEndpoints(session, endpoints);

        expect(stored).not.toHaveProperty("webhookEndpointId");
        expect(stored.credentialPayload).not.toHaveProperty(
            "webhookEndpointId",
        );
        expect(stored).toEqual({
            ...session,
            webhookEndpointId: undefined,
            credentialPayload: {
                ...session.credentialPayload,
                webhookEndpointId: undefined,
            },
        });
        // The token is rotated from the grant, which names it for the
        // next renewal.
        expect(grant.wh).toBe("hook");
        expect(renewal().webhookEndpointId).toBe("hook");
    });

    it("drops the endpoint of a session without an offer request", async () => {
        const endpoints = { usableForRenewal: vi.fn(async () => false) };
        const { credentialPayload: _offer, ...session } = renewal();

        const stored = await renewalForEndpoints(session, endpoints);

        expect(stored).toEqual({ ...session, webhookEndpointId: undefined });
        expect(stored).not.toHaveProperty("webhookEndpointId");
    });

    it("asks for no endpoint when the grant names none", async () => {
        const endpoints = { usableForRenewal: vi.fn(async () => false) };
        const { wh: _wh, ...without } = grant;
        const session = renewalSession(without, {}, new Date());

        await expect(renewalForEndpoints(session, endpoints)).resolves.toBe(
            session,
        );
        expect(endpoints.usableForRenewal).not.toHaveBeenCalled();
    });
});
