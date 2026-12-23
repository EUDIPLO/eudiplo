import { describe, expect, it, vi } from "vitest";
import type { SessionData } from "../domain/session-data.js";
import { SessionStatus } from "../domain/session-state.js";
import {
    ExternalSessionBindingError,
    ResolveExternalAuthorizationSession,
} from "./resolve-external-authorization-session.js";

const user = {
    authorizationServerId: "server",
    externalIssuer: "issuer",
    externalSubject: "subject",
};

const offer = (
    flow: "authorization_code" | "pre_authorized_code",
): SessionData["credentialPayload"] => ({
    response_type: "uri",
    flow,
    credentialConfigurationIds: ["pid"],
});

function fixture(values: Partial<SessionData> = {}) {
    let session = {
        id: "id",
        tenantId: "tenant",
        status: SessionStatus.Active,
        consumed: false,
        authorizationServerId: "server",
        externalIssuer: null,
        externalSubject: null,
        credentialPayload: offer("authorization_code"),
        ...values,
    } as unknown as SessionData;
    const sessions = {
        findIssuanceForWalletReference: vi.fn(
            async (): Promise<SessionData | null> => session,
        ),
        bindExternalAuthorization: vi.fn(async () => {
            session = { ...session, ...user, consumed: true };
            return true;
        }),
    };
    const authorize = vi.fn();
    const context = { bind: vi.fn() };
    const useCase = new ResolveExternalAuthorizationSession(sessions, context);
    return {
        sessions,
        authorize,
        context,
        /** As a concurrent request stores it. */
        store: (stored: Partial<SessionData>) => {
            session = { ...session, ...stored };
        },
        execute: () =>
            useCase.execute(
                { tenantId: "tenant", walletReference: "reference", ...user },
                authorize,
            ),
    };
}

describe("ResolveExternalAuthorizationSession", () => {
    it.each([
        { externalIssuer: "" },
        { externalSubject: "" },
        { authorizationServerId: "" },
        { walletReference: "" },
    ])("looks nothing up without %j", async (missing) => {
        const { sessions, authorize } = fixture();
        await expect(
            new ResolveExternalAuthorizationSession(sessions).execute(
                {
                    tenantId: "tenant",
                    walletReference: "reference",
                    ...user,
                    ...missing,
                },
                authorize,
            ),
        ).rejects.toBeInstanceOf(ExternalSessionBindingError);
        expect(sessions.findIssuanceForWalletReference).not.toHaveBeenCalled();
    });

    it("binds the first user and returns the session with them", async () => {
        const f = fixture({ expiresAt: new Date(Date.now() + 60_000) });
        expect(await f.execute()).toMatchObject({ id: "id", ...user });
        expect(f.sessions.findIssuanceForWalletReference).toHaveBeenCalledWith(
            "tenant",
            "reference",
        );
        expect(
            f.sessions.bindExternalAuthorization,
        ).toHaveBeenCalledExactlyOnceWith("tenant", "id", user);
        expect(f.context.bind).toHaveBeenCalledWith(
            expect.objectContaining({ id: "id" }),
        );
    });

    it("binds nobody when the request is not authorized", async () => {
        const f = fixture();
        const failure = new Error("outside the offer");
        f.authorize.mockImplementation(() => {
            throw failure;
        });
        await expect(f.execute()).rejects.toBe(failure);
        expect(f.sessions.bindExternalAuthorization).not.toHaveBeenCalled();
    });

    it.each([
        SessionStatus.Active,
        SessionStatus.Fetched,
        SessionStatus.Completed,
        SessionStatus.Failed,
    ])("accepts the bound user of a session that is %s", async (status) => {
        const f = fixture({
            ...user,
            status,
            consumed: true,
            expiresAt: new Date(0),
        });
        expect(await f.execute()).toMatchObject(user);
        expect(f.authorize).toHaveBeenCalledOnce();
        expect(f.sessions.bindExternalAuthorization).not.toHaveBeenCalled();
    });

    it.each<[string, Partial<SessionData>]>([
        ["of another user", { ...user, externalSubject: "other" }],
        ["of another issuer", { ...user, externalIssuer: "other" }],
        ["of another server", { authorizationServerId: "other" }],
        [
            "of another server with the same user",
            { ...user, authorizationServerId: "other" },
        ],
        ["that expired", { expiresAt: new Date(0) }],
        ["already redeemed elsewhere", { consumed: true }],
        ["without a user that is fetched", { status: SessionStatus.Fetched }],
        [
            "of a pre-authorized offer when bound",
            { ...user, credentialPayload: offer("pre_authorized_code") },
        ],
        [
            "whose user retention removed",
            { externalIssuer: user.externalIssuer },
        ],
        ["whose claims were removed", { credentialPayload: null }],
        ["cancelled", { status: SessionStatus.Cancelled }],
        ["cancelled when bound", { ...user, status: SessionStatus.Cancelled }],
        ["expired when bound", { ...user, status: SessionStatus.Expired }],
        [
            "of a pre-authorized offer",
            {
                credentialPayload: offer("pre_authorized_code"),
            },
        ],
    ])("refuses a session %s", async (_, values) => {
        const f = fixture(values);
        await expect(f.execute()).rejects.toBeInstanceOf(
            ExternalSessionBindingError,
        );
        expect(f.context.bind).not.toHaveBeenCalled();
        expect(f.authorize).not.toHaveBeenCalled();
        expect(f.sessions.bindExternalAuthorization).not.toHaveBeenCalled();
    });

    it("accepts a concurrent request of the same user, not of another", async () => {
        const same = fixture();
        same.sessions.bindExternalAuthorization.mockImplementation(async () => {
            same.store({ ...user, consumed: true });
            return false;
        });
        expect(await same.execute()).toMatchObject(user);

        const other = fixture();
        other.sessions.bindExternalAuthorization.mockImplementation(
            async () => {
                other.store({ ...user, externalSubject: "other" });
                return false;
            },
        );
        await expect(other.execute()).rejects.toBeInstanceOf(
            ExternalSessionBindingError,
        );
    });

    it("refuses an offer cancelled or deleted before the user was bound", async () => {
        const cancelled = fixture();
        cancelled.sessions.bindExternalAuthorization.mockImplementation(
            async () => {
                cancelled.store({ status: SessionStatus.Cancelled });
                return false;
            },
        );
        await expect(cancelled.execute()).rejects.toBeInstanceOf(
            ExternalSessionBindingError,
        );

        const deleted = fixture();
        deleted.sessions.bindExternalAuthorization.mockImplementation(
            async () => {
                deleted.sessions.findIssuanceForWalletReference.mockResolvedValue(
                    null,
                );
                return false;
            },
        );
        await expect(deleted.execute()).rejects.toBeInstanceOf(
            ExternalSessionBindingError,
        );
    });

    it("names the lookup of a missing session and propagates storage failures", async () => {
        const f = fixture();
        f.sessions.findIssuanceForWalletReference.mockResolvedValue(null);
        await expect(f.execute()).rejects.toThrow(
            "No issuance session has the token's session-binding value",
        );
        const failure = new Error("storage unavailable");
        f.sessions.findIssuanceForWalletReference.mockRejectedValue(failure);
        await expect(f.execute()).rejects.toBe(failure);
    });
});
