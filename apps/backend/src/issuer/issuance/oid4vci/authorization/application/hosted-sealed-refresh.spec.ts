import { describe, expect, it, vi } from "vitest";
import { SessionNotFound } from "../../../../../session/application/session-errors.js";
import type {
    SessionData,
    SessionUpdate,
} from "../../../../../session/domain/session-data.js";
import type { ChainedAsSession } from "../domain/chained-as-session.js";
import type { SealedRefreshGrant } from "../domain/sealed-refresh-grant.js";
import { HostedSealedRefresh } from "./hosted-sealed-refresh.js";
import type { SealedClaims } from "./sealed-refresh-claims.js";

const chained = {
    id: "chained-1",
    tenantId: "tenant-1",
    issuerState: "issuance-1",
    clientId: "wallet",
    dpopJkt: "jkt",
    authorizationDetails: [
        { type: "openid_credential", credential_configuration_id: "pid" },
    ],
} as unknown as ChainedAsSession;

const grant: SealedRefreshGrant = {
    v: 1,
    gid: "chained-1",
    jti: "j",
    tid: "tenant-1",
    srv: "chained",
    exp: 2_000_000_000,
    cfg: ["pid"],
    claims: { pid: { given_name: "Erika" } },
};

function helper(
    options: {
        opened?: SealedRefreshGrant;
        issuance?: unknown;
        statuses?: number[];
        sessionStatuses?: number[];
    } = {},
) {
    const sealer = {
        seal: vi.fn(async (g: SealedRefreshGrant) => `sealed:${g.jti}`),
        open: vi.fn(async () => options.opened),
    };
    const claims = {
        execute: vi.fn(
            async (): Promise<SealedClaims> => ({
                claims: { pid: { given_name: "Erika" } },
                validUntil: { pid: "2027-01-01T00:00:00.000Z" },
            }),
        ),
        markedEndpoint: vi.fn(async (_tenantId: string, id?: string) =>
            id === "hook" ? id : undefined,
        ),
        requiresApproval: vi.fn(async () => false),
    };
    const sessions = {
        getForTenant: vi.fn(async () => {
            if (options.issuance === undefined) throw new SessionNotFound();
            return options.issuance as SessionData;
        }),
    };
    const createSession = {
        execute: vi.fn(async (s: any) => s as SessionData),
    };
    const statuses = {
        statuses: vi.fn(async () => options.statuses ?? []),
        sessionStatuses: vi.fn(async () => options.sessionStatuses ?? []),
    };
    return {
        sealer,
        claims,
        sessions,
        createSession,
        statuses,
        hosted: new HostedSealedRefresh(
            sealer,
            claims,
            sessions as any,
            createSession,
            statuses,
        ),
    };
}

describe("HostedSealedRefresh", () => {
    it("leaves opaque tokens to the session path", async () => {
        const { hosted } = helper();
        await expect(
            hosted.openForRefresh({
                tenantId: "tenant-1",
                server: "chained",
                session: chained,
                refreshToken: "opaque",
                sealedClaims: true,
            }),
        ).resolves.toBeUndefined();
    });

    it("refuses an opaque token once a credential of its issuance session is revoked or suspended", async () => {
        for (const [status, description] of [
            [1, "The credentials of this refresh_token were revoked"],
            [2, "The credentials of this refresh_token are suspended"],
        ] as const) {
            const { hosted, statuses } = helper({ sessionStatuses: [status] });
            await expect(
                hosted.openForRefresh({
                    tenantId: "tenant-1",
                    server: "chained",
                    session: chained,
                    refreshToken: "opaque",
                    sealedClaims: false,
                }),
            ).rejects.toMatchObject({ code: "invalid_grant", description });
            // Of the issuance session, not of the authorization session.
            expect(statuses.sessionStatuses).toHaveBeenCalledExactlyOnceWith(
                "tenant-1",
                chained.issuerState,
            );
            expect(statuses.statuses).not.toHaveBeenCalled();
        }
    });

    it("refuses a sealed token that no longer opens, without reading the session's credentials", async () => {
        const { hosted, statuses } = helper();
        await expect(
            hosted.openForRefresh({
                tenantId: "tenant-1",
                server: "chained",
                session: chained,
                refreshToken: "a.b.c.d.e",
                sealedClaims: true,
            }),
        ).rejects.toMatchObject({ code: "invalid_grant" });
        expect(statuses.sessionStatuses).not.toHaveBeenCalled();
    });

    it("refuses a sealed token of another session, another server, or once sealing is off", async () => {
        for (const [opened, sealedClaims] of [
            [{ ...grant, gid: "other" }, true],
            [{ ...grant, srv: "oid4vp:x" }, true],
            [grant, false],
        ] as const) {
            const { hosted } = helper({ opened });
            await expect(
                hosted.openForRefresh({
                    tenantId: "tenant-1",
                    server: "chained",
                    session: chained,
                    refreshToken: "a.b.c.d.e",
                    sealedClaims,
                }),
            ).rejects.toMatchObject({ code: "invalid_grant" });
        }
    });

    it("opens a sealed token of the session whose credentials are valid", async () => {
        const { hosted, statuses } = helper({
            opened: grant,
            statuses: [0],
        });

        await expect(
            hosted.openForRefresh({
                tenantId: "tenant-1",
                server: "chained",
                session: chained,
                refreshToken: "a.b.c.d.e",
                sealedClaims: true,
            }),
        ).resolves.toBe(grant);
        expect(statuses.statuses).toHaveBeenCalledWith("tenant-1", "chained-1");
    });

    it("refuses a sealed token once a credential of the grant is revoked or suspended", async () => {
        for (const status of [1, 2]) {
            const { hosted } = helper({
                opened: grant,
                statuses: [status],
            });
            await expect(
                hosted.openForRefresh({
                    tenantId: "tenant-1",
                    server: "chained",
                    session: chained,
                    refreshToken: "a.b.c.d.e",
                    sealedClaims: true,
                }),
            ).rejects.toMatchObject({ code: "invalid_grant" });
        }
    });

    it("refuses a sealed token once a configuration of the grant requires approval", async () => {
        const { hosted, claims } = helper({ opened: grant });
        claims.requiresApproval.mockResolvedValue(true);

        await expect(
            hosted.openForRefresh({
                tenantId: "tenant-1",
                server: "chained",
                session: chained,
                refreshToken: "a.b.c.d.e",
                sealedClaims: true,
            }),
        ).rejects.toMatchObject({ code: "invalid_grant" });
        expect(claims.requiresApproval).toHaveBeenCalledWith(
            "tenant-1",
            grant.cfg,
        );
    });

    it("points the session at a new issuance session on renewal", async () => {
        vi.useFakeTimers({ now: new Date("2026-12-21T12:00:00Z") });
        const { hosted, createSession } = helper();
        const session = { ...chained };

        await hosted
            .renew(grant, session, 600)
            .finally(() => vi.useRealTimers());

        const renewal = createSession.execute.mock.calls[0][0];
        expect(session.issuerState).toBe(renewal.id);
        expect(renewal).toMatchObject({
            tenantId: "tenant-1",
            dpop_jkt: "jkt",
            consumed: true,
            // Its credentials are checked at the next refresh.
            refreshGrantId: "chained-1",
            // Its claims go a minute after the access token of the refresh expired.
            claimsExpireAt: new Date("2026-12-21T12:11:00Z"),
        });
    });

    it.each([
        ["hook", "hook"],
        ["unmarked", undefined],
    ])(
        "renews with the webhook endpoint %s only when it is marked",
        async (wh, expected) => {
            const { hosted, createSession, claims } = helper();
            await hosted.renew({ ...grant, wh }, { ...chained }, 600);
            expect(claims.markedEndpoint).toHaveBeenCalledWith("tenant-1", wh);
            const created = createSession.execute.mock.calls[0][0];
            expect(created.webhookEndpointId).toBe(expected);
            expect(created.credentialPayload.webhookEndpointId).toBe(expected);
        },
    );

    it("seals the webhook endpoint of the checked claims, not of the session", async () => {
        const { hosted, claims, sealer } = helper({
            issuance: { id: "issuance-1", webhookEndpointId: "invented" },
        });
        const seal = async () => {
            await hosted.sealFirst({
                tenantId: "tenant-1",
                server: "chained",
                session: { ...chained },
                redemption: {},
                identity: { iss: "https://as", sub: "s", token_claims: {} },
                expiresAt: new Date(2_000_000_000_000),
            });
            return sealer.seal.mock.lastCall?.[0];
        };
        expect(await seal()).not.toHaveProperty("wh");
        claims.execute.mockResolvedValue({
            claims: {},
            webhookEndpointId: "hook",
        });
        expect(await seal()).toMatchObject({ wh: "hook" });
    });

    it("seals the first token from the issuance session and stores the claims inline", async () => {
        const issuance = {
            id: "issuance-1",
            tenantId: "tenant-1",
            reference: "order-7",
            credentialConfigurationIds: ["pid", "other"],
            credentialPayload: {
                response_type: "uri",
                flow: "authorization_code",
                credentialConfigurationIds: ["pid", "other"],
            },
        };
        const { hosted, sealer, claims } = helper({ issuance });
        const credentials = [{ id: "pid" }] as any;
        const redemption: SessionUpdate = { consumed: true, credentials };
        const identity = { iss: "up", sub: "u", token_claims: {} };

        const token = await hosted.sealFor({
            tenantId: "tenant-1",
            server: "chained",
            session: chained,
            grantType: "authorization_code",
            sealedClaims: true,
            grant: undefined,
            redemption,
            identity: () => identity,
        })!(new Date(2_000_000_000_000));

        expect(token).toMatch(/^sealed:/);
        // The token's authorization_details bound the configurations.
        expect(claims.execute).toHaveBeenCalledWith({
            session: { ...issuance, consumed: true, credentials },
            credentialConfigurationIds: ["pid"],
            identity,
        });
        expect(sealer.seal.mock.calls[0][0]).toMatchObject({
            gid: "chained-1",
            srv: "chained",
            cid: "wallet",
            dpop_jkt: "jkt",
            cfg: ["pid"],
            req: ["pid"],
            ref: "order-7",
            exp: 2_000_000_000,
            vu: { pid: "2027-01-01T00:00:00.000Z" },
        });
        // Stored by the caller, together with the redemption.
        expect(redemption).toMatchObject({
            credentials,
            credentialPayload: {
                credentialClaims: {
                    pid: {
                        type: "inline",
                        claims: { given_name: "Erika" },
                        validUntil: "2027-01-01T00:00:00.000Z",
                    },
                },
            },
            refreshGrantId: "chained-1",
        });
    });

    it("leaves the subject-binding records to the redemption", async () => {
        const issuance = { id: "issuance-1", tenantId: "tenant-1" };
        const { hosted, claims } = helper({ issuance });
        const redemption: SessionUpdate = { consumed: true };
        const subjectBindings = { pid: { outcome: "match" } };
        claims.execute.mockImplementation(async ({ session }: any) => {
            session.subjectBindings = subjectBindings;
            return undefined;
        });

        await hosted.sealFor({
            tenantId: "tenant-1",
            server: "chained",
            session: chained,
            grantType: "authorization_code",
            sealedClaims: true,
            grant: undefined,
            redemption,
            identity: () => ({ iss: "up", sub: "u", token_claims: {} }),
        })!(new Date(2_000_000_000_000));

        expect(redemption).toEqual({ consumed: true, subjectBindings });
    });

    it("links no grant when the sealed token would be too long", async () => {
        const issuance = { id: "issuance-1", tenantId: "tenant-1" };
        const { hosted, sealer } = helper({ issuance });
        const redemption: SessionUpdate = {};
        sealer.seal.mockResolvedValue("x".repeat(64 * 1024 + 1));

        const token = await hosted.sealFor({
            tenantId: "tenant-1",
            server: "chained",
            session: chained,
            grantType: "authorization_code",
            sealedClaims: true,
            grant: undefined,
            redemption,
            identity: () => ({ iss: "", sub: "", token_claims: {} }),
        })!(new Date());

        expect(token).toBeUndefined();
        // Only the claims are stored inline.
        expect(Object.keys(redemption)).toEqual(["credentialPayload"]);
    });

    it("seals nothing without an issuance session, and leaves refreshes of opaque tokens alone", async () => {
        const { hosted } = helper();
        const seal = hosted.sealFor({
            tenantId: "tenant-1",
            server: "chained",
            session: chained,
            grantType: "authorization_code",
            sealedClaims: true,
            grant: undefined,
            redemption: {},
            identity: () => ({ iss: "", sub: "", token_claims: {} }),
        });
        await expect(seal!(new Date())).resolves.toBeUndefined();

        expect(
            hosted.sealFor({
                tenantId: "tenant-1",
                server: "chained",
                session: chained,
                grantType: "refresh_token",
                sealedClaims: true,
                grant: undefined,
                redemption: {},
                identity: () => ({ iss: "", sub: "", token_claims: {} }),
            }),
        ).toBeUndefined();
    });

    it("rotates a sealed grant with a new token ID", async () => {
        const { hosted, sealer } = helper();

        const seal = hosted.sealFor({
            tenantId: "tenant-1",
            server: "chained",
            session: { ...chained, dpopJkt: "new-jkt" },
            grantType: "refresh_token",
            sealedClaims: true,
            grant,
            redemption: {},
            identity: () => ({ iss: "", sub: "", token_claims: {} }),
        });
        await seal!(new Date());

        const rotated = sealer.seal.mock.calls[0][0];
        expect(rotated.jti).not.toBe(grant.jti);
        expect(rotated).toMatchObject({
            gid: "chained-1",
            claims: grant.claims,
            dpop_jkt: "new-jkt",
        });
    });

    it("seals nothing and keeps the session claims when the claims cannot be resolved", async () => {
        const { CredentialClaimsResolutionError } = await import(
            "../../../../configuration/credentials/domain/credential-claims.js"
        );
        const redemption: SessionUpdate = {};
        const { hosted, claims } = helper({
            issuance: { id: "issuance-1", tenantId: "tenant-1" },
        });
        claims.execute.mockRejectedValue(
            new CredentialClaimsResolutionError("claims_unavailable", "x"),
        );

        const token = await hosted.sealFor({
            tenantId: "tenant-1",
            server: "chained",
            session: chained,
            grantType: "authorization_code",
            sealedClaims: true,
            grant: undefined,
            redemption,
            identity: () => ({ iss: "", sub: "", token_claims: {} }),
        })!(new Date());

        expect(token).toBeUndefined();
        expect(redemption).toEqual({});
    });

    it("carries the wallet attestation status of the issuance session into renewals", async () => {
        const status = { status_list: { idx: 1, uri: "https://wp/list" } };
        const { hosted, createSession } = helper();

        await hosted.renew(
            { ...grant, wis: status as any },
            { ...chained },
            3600,
        );

        expect(
            createSession.execute.mock.calls[0][0].walletInstanceStatus,
        ).toEqual(status);
    });
});
