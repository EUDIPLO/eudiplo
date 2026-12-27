import { ConflictException, RequestMethod } from "@nestjs/common";
import { METHOD_METADATA } from "@nestjs/common/constants.js";
import { describe, expect, it, vi } from "vitest";
import { rolesAllow } from "../../test/roles-guard.js";
import { NOT_CHANGED } from "../audit-log/audited.decorator.js";
import { effectiveRoles, Role } from "../auth/roles/role.enum.js";
import type { TokenPayload } from "../auth/token.decorator.js";
import type { StatusListService } from "../issuer/status-list/status-list.service.js";
import { ConflictError } from "../shared/domain/conflict-error.js";
import {
    type CancelSession,
    SessionNotCancellable,
} from "./application/cancel-session.js";
import {
    SessionDeletionRefused,
    SessionNotFound,
} from "./application/session-errors.js";
import type { SessionStore } from "./application/session-store.js";
import { SessionStatus } from "./domain/session-state.js";
import type { SessionLogStoreService } from "./logging/session-log-store.service.js";
import { SessionController } from "./session.controller.js";
import type { SessionConfigService } from "./session-config.service.js";

const RETENTION = {
    ttlSeconds: 86400,
    cleanupMode: "full",
    evidenceRetentionSeconds: 86400,
    logRetentionSeconds: null,
    keepIssuanceRecords: true,
};

function createController() {
    const sessions = {
        listForTenant: vi.fn().mockResolvedValue({ items: [] }),
        statsForTenant: vi.fn().mockResolvedValue({}),
        getForReader: vi.fn().mockResolvedValue({ id: "session-1" }),
        deleteForTenant: vi.fn().mockResolvedValue(true),
        issuanceIdsByReference: vi.fn().mockResolvedValue([]),
        withDeletionProtection: vi.fn(async (_tenant, items: unknown[]) =>
            items.map((item) => ({
                ...(item as object),
                deletionProtection: [],
            })),
        ),
    };
    const logs = { findBySessionId: vi.fn().mockResolvedValue([]) };
    const cancel = { execute: vi.fn().mockResolvedValue(undefined) };
    const statusList = {
        getSessionStatus: vi.fn().mockResolvedValue([]),
        updateStatus: vi.fn().mockResolvedValue(undefined),
        updateStatusByReference: vi.fn().mockResolvedValue({
            entries: 3,
            changed: 2,
            sessionIds: ["session-1", "session-2"],
        }),
    };
    const sessionConfig = {
        getEffectiveConfig: vi.fn().mockResolvedValue(RETENTION),
    };
    const controller = new SessionController(
        sessions as unknown as SessionStore,
        statusList as unknown as StatusListService,
        logs as unknown as SessionLogStoreService,
        cancel as unknown as CancelSession,
        sessionConfig as unknown as SessionConfigService,
    );
    return { controller, sessions, logs, cancel, statusList, sessionConfig };
}

const token = (roles: Role[]) =>
    ({ entity: { id: "tenant-1" }, roles }) as unknown as TokenPayload;

const query = { page: 1, pageSize: 25 };

const WRITE_METHODS = new Set([
    RequestMethod.POST,
    RequestMethod.PUT,
    RequestMethod.PATCH,
    RequestMethod.DELETE,
]);

describe("SessionController", () => {
    describe("role checks", () => {
        it.each([
            [[Role.CredentialStatus], true],
            [[Role.Issuances], true],
            [[Role.IssuanceOffer], false],
            [[Role.SessionsRead], false],
            [[Role.PresentationRequest, Role.Presentations], false],
        ])(
            "lets a client with %j change credential status: %s",
            (roles, allowed) => {
                expect(rolesAllow(SessionController, "revokeAll", roles)).toBe(
                    allowed,
                );
            },
        );

        it.each([
            [[Role.IssuanceOffer], true],
            [[Role.Issuances], true],
            [[Role.CredentialStatus], true],
            [[Role.SessionsRead], true],
            [[Role.PresentationRequest], false],
            [[Role.PresentationRequest, Role.Presentations], false],
        ])(
            "lets a client with %j read credential status: %s",
            (roles, allowed) => {
                expect(
                    rolesAllow(SessionController, "getCredentialStatus", roles),
                ).toBe(allowed);
            },
        );

        it.each([
            "getAllSessions",
            "getSessionStats",
            "getSession",
            "getSessionLogs",
        ] as const)(
            "%s needs issuance:offer, presentation:request or sessions:read",
            (handler) => {
                const allows = (roles: Role[]) =>
                    rolesAllow(SessionController, handler, roles);
                expect(allows([Role.IssuanceOffer])).toBe(true);
                expect(allows([Role.PresentationRequest])).toBe(true);
                expect(allows([Role.SessionsRead])).toBe(true);
                // The manage roles imply issuance:offer and presentation:request.
                expect(allows([Role.Issuances])).toBe(true);
                expect(allows([Role.Presentations])).toBe(true);
                expect(allows([Role.IssuanceRead])).toBe(false);
                expect(allows([Role.PresentationRead])).toBe(false);
                expect(allows([Role.CredentialStatus])).toBe(false);
            },
        );

        it("lets sessions:read call no route that changes sessions", () => {
            const writes = Object.getOwnPropertyNames(
                SessionController.prototype,
            ).filter((name) =>
                WRITE_METHODS.has(
                    Reflect.getMetadata(
                        METHOD_METADATA,
                        SessionController.prototype[
                            name as keyof SessionController
                        ],
                    ),
                ),
            ) as (keyof SessionController & string)[];

            expect(writes.sort()).toEqual(
                [
                    "cancel",
                    "deleteSession",
                    "revokeAll",
                    "revokeByReference",
                ].sort(),
            );
            for (const handler of writes) {
                expect(
                    rolesAllow(SessionController, handler, [Role.SessionsRead]),
                ).toBe(false);
            }
        });

        it.each(["deleteSession", "cancel"] as const)(
            "%s needs issuance:offer or presentation:request",
            (handler) => {
                const allows = (roles: Role[]) =>
                    rolesAllow(SessionController, handler, roles);
                expect(allows([Role.IssuanceOffer])).toBe(true);
                expect(allows([Role.PresentationRequest])).toBe(true);
                expect(allows([Role.SessionsRead])).toBe(false);
                expect(allows([Role.CredentialStatus])).toBe(false);
                // The manage roles imply issuance:offer and presentation:request.
                expect(allows([Role.Issuances])).toBe(true);
                expect(allows([Role.Presentations])).toBe(true);
                expect(allows([Role.IssuanceRead])).toBe(false);
                expect(allows([Role.PresentationRead])).toBe(false);
            },
        );
    });

    describe("session scope", () => {
        it.each([
            [[Role.PresentationRequest], "presentation", []],
            [[Role.IssuanceOffer], "issuance", []],
            [[Role.IssuanceOffer, Role.PresentationRequest], undefined, []],
        ])(
            "limits a client with %j to %s sessions",
            async (roles, scope, hideOpen) => {
                const { controller, sessions, logs } = createController();
                const caller = token(roles);

                await controller.getAllSessions(caller, query);
                await controller.getSessionStats(caller, {});
                await controller.getSession("session-1", caller);
                await controller.deleteSession("session-1", caller);
                await controller.getSessionLogs("session-1", caller);

                expect(sessions.listForTenant).toHaveBeenCalledExactlyOnceWith(
                    "tenant-1",
                    { ...query, hideOpen, configLimits: {} },
                    scope,
                );
                expect(sessions.statsForTenant).toHaveBeenCalledExactlyOnceWith(
                    "tenant-1",
                    scope,
                    {},
                    {},
                );
                expect(sessions.getForReader).toHaveBeenCalledTimes(2);
                for (const call of sessions.getForReader.mock.calls) {
                    expect(call).toEqual([
                        "tenant-1",
                        "session-1",
                        scope,
                        hideOpen,
                        {},
                    ]);
                }
                expect(
                    sessions.deleteForTenant,
                ).toHaveBeenCalledExactlyOnceWith(
                    "tenant-1",
                    "session-1",
                    RETENTION,
                    scope,
                    {},
                );
                expect(logs.findBySessionId).toHaveBeenCalledWith("session-1");
            },
        );

        it("reads both session types with sessions:read but changes only its side", async () => {
            const { controller, sessions, cancel } = createController();
            const caller = token([Role.SessionsRead, Role.PresentationRequest]);

            await controller.getAllSessions(caller, query);
            await controller.getSessionStats(caller, {});
            await controller.getSession("session-1", caller);
            await controller.getSessionLogs("session-1", caller);
            await controller.deleteSession("session-1", caller);
            await controller.cancel("session-1", {}, caller, {});

            // Open issuance sessions stay hidden: it may only read them.
            expect(sessions.listForTenant).toHaveBeenCalledWith(
                "tenant-1",
                { ...query, hideOpen: ["issuance"], configLimits: {} },
                undefined,
            );
            expect(sessions.statsForTenant).toHaveBeenCalledWith(
                "tenant-1",
                undefined,
                {},
                {},
            );
            expect(sessions.getForReader).toHaveBeenCalledTimes(2);
            for (const call of sessions.getForReader.mock.calls) {
                expect(call).toEqual([
                    "tenant-1",
                    "session-1",
                    undefined,
                    ["issuance"],
                    {},
                ]);
            }
            expect(sessions.deleteForTenant).toHaveBeenCalledExactlyOnceWith(
                "tenant-1",
                "session-1",
                RETENTION,
                "presentation",
                {},
            );
            expect(cancel.execute).toHaveBeenCalledWith(
                expect.objectContaining({ scope: "presentation" }),
            );
        });

        it.each([
            [[Role.SessionsRead], {}, false],
            [[Role.SessionsRead], { requestId: "age-check" }, false],
            [[Role.SessionsRead, Role.IssuanceOffer], {}, true],
            [
                [Role.SessionsRead, Role.IssuanceOffer],
                { requestId: "pid" },
                false,
            ],
            [[Role.PresentationRequest], { requestId: "pid" }, true],
            [[Role.SessionsRead, Role.CredentialStatus], {}, false],
            [[Role.SessionsRead, Role.Issuances], {}, false],
            [
                [Role.SessionsRead, Role.Presentations],
                { requestId: "pid" },
                false,
            ],
        ])(
            "gives a client with %j the bearer values of the session %j: %s",
            async (roles, fields, full) => {
                const { controller, sessions } = createController();
                sessions.getForReader.mockResolvedValue({
                    id: "session-1",
                    ...fields,
                    offerUrl: "openid-credential-offer://…",
                    requestUrl: "openid4vp://…",
                    credentialPayload: { tx_code: "1234" },
                });

                const session = await controller.getSession(
                    "session-1",
                    token(roles),
                );

                expect(session.offerUrl !== undefined).toBe(full);
                expect(session.requestUrl !== undefined).toBe(full);
                expect(session.credentialPayload?.tx_code !== undefined).toBe(
                    full,
                );
            },
        );

        it.each([
            [[Role.PresentationRequest]],
            [[Role.Presentations]],
            [[Role.TenantAdmin]],
            [[Role.SessionsRead]],
        ])(
            "never returns the private response key to a client with %j",
            async (roles) => {
                const { controller, sessions } = createController();
                sessions.getForReader.mockResolvedValue({
                    id: "session-1",
                    requestId: "pid",
                    responseEncryptionPrivateJwk: { kty: "EC", d: "private" },
                });

                const session = await controller.getSession(
                    "session-1",
                    token(effectiveRoles(roles) as Role[]),
                );

                expect(session.id).toBe("session-1");
                expect(session).not.toHaveProperty(
                    "responseEncryptionPrivateJwk",
                );
            },
        );

        it("limits a client with allowed configurations to their sessions", async () => {
            const { controller, sessions, cancel } = createController();
            const limits = { presentation: ["pid"], issuance: undefined };
            const caller = {
                ...token([Role.PresentationRequest]),
                client: {
                    clientId: "client-1",
                    allowedPresentationConfigs: ["pid"],
                },
            } as unknown as TokenPayload;

            await controller.getAllSessions(caller, query);
            await controller.getSessionStats(caller, {});
            await controller.getSession("session-1", caller);
            await controller.getSessionLogs("session-1", caller);
            await controller.getCredentialStatus("session-1", caller);
            await controller.deleteSession("session-1", caller);
            await controller.cancel("session-1", {}, caller, {});

            expect(sessions.listForTenant).toHaveBeenCalledExactlyOnceWith(
                "tenant-1",
                { ...query, hideOpen: [], configLimits: limits },
                "presentation",
            );
            expect(sessions.statsForTenant).toHaveBeenCalledExactlyOnceWith(
                "tenant-1",
                "presentation",
                {},
                limits,
            );
            expect(sessions.getForReader).toHaveBeenCalledTimes(3);
            for (const call of sessions.getForReader.mock.calls) {
                expect(call[4]).toEqual(limits);
            }
            expect(sessions.deleteForTenant).toHaveBeenCalledExactlyOnceWith(
                "tenant-1",
                "session-1",
                RETENTION,
                "presentation",
                limits,
            );
            expect(cancel.execute).toHaveBeenCalledWith(
                expect.objectContaining({ limits }),
            );
        });

        it("changes the status by the stored spelling of the session ID", async () => {
            const { controller, statusList } = createController();

            await controller.revokeAll(
                {
                    sessionId: "{0F8B1C2E-5A6D-4E7F-8A9B-0C1D2E3F4A5B}",
                    status: 1,
                },
                token([Role.CredentialStatus]),
                undefined as never,
            );

            expect(statusList.updateStatus.mock.calls[0][0]).toEqual({
                sessionId: "0f8b1c2e-5a6d-4e7f-8a9b-0c1d2e3f4a5b",
                status: 1,
            });
        });

        it("passes the client's credential configuration limit to the status change", async () => {
            const { controller, statusList } = createController();
            const update = { sessionId: "session-1", status: 1 };
            const limited = {
                ...token([Role.CredentialStatus]),
                client: {
                    clientId: "client-1",
                    allowedIssuanceConfigs: ["pid"],
                },
            } as unknown as TokenPayload;

            await controller.revokeAll(
                update,
                token([Role.CredentialStatus]),
                undefined as never,
            );
            await controller.revokeAll(update, limited, undefined as never);

            expect(
                statusList.updateStatus.mock.calls.map((call) =>
                    call.slice(0, 3),
                ),
            ).toEqual([
                [update, "tenant-1", undefined],
                [update, "tenant-1", ["pid"]],
            ]);
        });
    });

    describe("status change reason and requester", () => {
        const user = {
            ...token([Role.CredentialStatus]),
            subject: "alice",
            client: { clientId: "web-client" },
        } as unknown as TokenPayload;

        it("passes reason, comment, requester and request ID as the change context", async () => {
            const { controller, statusList } = createController();

            await controller.revokeAll(
                {
                    sessionId: "session-1",
                    status: 1,
                    reason: "fraud",
                    comment: "Reported by the bank",
                },
                user,
                { requestId: "req-1" },
            );

            expect(statusList.updateStatus).toHaveBeenCalledWith(
                { sessionId: "session-1", status: 1 },
                "tenant-1",
                undefined,
                {
                    cause: "api",
                    actor: { type: "user", id: "alice", display: "web-client" },
                    reason: "fraud",
                    comment: "Reported by the bank",
                    requestId: "req-1",
                },
            );
        });

        it("revokes by reference over the sessions with it and reports the scope", async () => {
            const { controller, sessions, statusList } = createController();
            sessions.issuanceIdsByReference.mockResolvedValue(["session-1"]);
            const limited = {
                ...user,
                client: {
                    clientId: "web-client",
                    allowedIssuanceConfigs: ["pid"],
                },
            } as unknown as TokenPayload;

            const result = await controller.revokeByReference(
                { reference: "order-4711", status: 1, reason: "fraud" },
                limited,
                undefined as never,
            );

            expect(sessions.issuanceIdsByReference).toHaveBeenCalledWith(
                "tenant-1",
                "order-4711",
                1001,
            );
            expect(statusList.updateStatusByReference).toHaveBeenCalledWith(
                { reference: "order-4711", status: 1 },
                ["session-1"],
                "tenant-1",
                ["pid"],
                expect.objectContaining({ cause: "api", reason: "fraud" }),
            );
            expect(result).toEqual({
                sessions: 2,
                credentials: 3,
                changed: 2,
                sessionIds: ["session-1", "session-2"],
            });
        });

        it("returns no logs of a session outside the scope", async () => {
            const { controller, sessions, logs } = createController();
            sessions.getForReader.mockRejectedValue(new SessionNotFound());

            await expect(
                controller.getSessionLogs(
                    "session-1",
                    token([Role.PresentationRequest]),
                ),
            ).rejects.toBeInstanceOf(SessionNotFound);
            expect(logs.findBySessionId).not.toHaveBeenCalled();
        });
    });

    describe("credential status", () => {
        it.each([
            [[Role.CredentialStatus], true],
            [[Role.Issuances], true],
            [[Role.AuditRead, Role.SessionsRead], true],
            [[Role.SessionsRead], false],
            [[Role.IssuanceOffer], false],
        ])(
            "returns the comment and requester to %j: %s",
            async (roles, shown) => {
                const { controller, statusList } = createController();
                const entry = {
                    credentialConfigurationId: "pid",
                    statusListId: "list-1",
                    index: 3,
                    status: 1,
                    bits: 1,
                    cause: "api",
                    reason: "fraud",
                    comment: "Reported by the bank",
                    changedBy: { type: "client", id: "ops" },
                };
                statusList.getSessionStatus.mockResolvedValue([entry]);

                const [read] = await controller.getCredentialStatus(
                    "session-1",
                    token(roles),
                );

                expect(read).toMatchObject({ cause: "api", reason: "fraud" });
                expect("comment" in read).toBe(shown);
                expect("changedBy" in read).toBe(shown);
            },
        );

        it("reads the status of a session in the caller's scope", async () => {
            const { controller, sessions, statusList } = createController();
            const entry = {
                credentialConfigurationId: "pid",
                statusListId: "list-1",
                index: 3,
                status: 1,
                bits: 1,
            };
            statusList.getSessionStatus.mockResolvedValue([entry]);

            await expect(
                controller.getCredentialStatus(
                    "session-1",
                    token([Role.Issuances]),
                ),
            ).resolves.toEqual([entry]);
            expect(sessions.getForReader).toHaveBeenCalledExactlyOnceWith(
                "tenant-1",
                "session-1",
                "issuance",
                [],
                {},
            );
            expect(statusList.getSessionStatus).toHaveBeenCalledWith(
                "tenant-1",
                "session-1",
            );
        });

        it.each([
            [[Role.CredentialStatus], "issuance", []],
            [[Role.CredentialStatus, Role.PresentationRequest], undefined, []],
            [[Role.SessionsRead], undefined, ["issuance", "presentation"]],
        ])(
            "reads the status with %j within %s sessions",
            async (roles, scope, hideOpen) => {
                const { controller, sessions } = createController();

                await controller.getCredentialStatus("session-1", token(roles));

                expect(sessions.getForReader).toHaveBeenCalledExactlyOnceWith(
                    "tenant-1",
                    "session-1",
                    scope,
                    hideOpen,
                    {},
                );
            },
        );

        it("reads no status of a session outside the scope", async () => {
            const { controller, sessions, statusList } = createController();
            sessions.getForReader.mockRejectedValue(new SessionNotFound());

            await expect(
                controller.getCredentialStatus(
                    "session-1",
                    token([Role.IssuanceOffer]),
                ),
            ).rejects.toBeInstanceOf(SessionNotFound);
            expect(statusList.getSessionStatus).not.toHaveBeenCalled();
        });
    });

    describe("cancel", () => {
        it("cancels within the caller's scope and records the client as actor", async () => {
            const { controller, cancel } = createController();
            const caller = {
                ...token([Role.IssuanceOffer]),
                client: { clientId: "client-1" },
            } as unknown as TokenPayload;

            await controller.cancel(
                "session-1",
                { reason: "sent to wrong recipient" },
                caller,
                { requestId: "request-1" },
            );

            expect(cancel.execute).toHaveBeenCalledExactlyOnceWith({
                tenantId: "tenant-1",
                sessionId: "session-1",
                scope: "issuance",
                limits: {},
                reason: "sent to wrong recipient",
                actor: { type: "client", id: "client-1", display: "client-1" },
                requestMeta: { requestId: "request-1" },
            });
        });

        it("answers a session that is no longer open with 409", async () => {
            const { controller, cancel } = createController();
            cancel.execute.mockRejectedValue(
                new SessionNotCancellable(SessionStatus.Completed),
            );

            await expect(
                controller.cancel(
                    "session-1",
                    {},
                    token([Role.IssuanceOffer]),
                    {},
                ),
            ).rejects.toBeInstanceOf(ConflictException);
        });

        it("passes a missing session on as SessionNotFound (404)", async () => {
            const { controller, cancel } = createController();
            cancel.execute.mockRejectedValue(new SessionNotFound());

            await expect(
                controller.cancel(
                    "session-1",
                    {},
                    token([Role.IssuanceOffer]),
                    {},
                ),
            ).rejects.toBeInstanceOf(SessionNotFound);
        });
    });

    describe("stats", () => {
        it("reports the tenant's effective retention with the counts", async () => {
            const { controller, sessions, sessionConfig } = createController();
            sessions.statsForTenant.mockResolvedValue({ presentation: {} });

            await expect(
                controller.getSessionStats(
                    token([Role.PresentationRequest]),
                    {},
                ),
            ).resolves.toEqual({
                presentation: {},
                retention: RETENTION,
            });
            expect(sessionConfig.getEffectiveConfig).toHaveBeenCalledWith(
                "tenant-1",
            );
        });
    });

    describe("deletion protection", () => {
        it("adds the deletion protection to the listed sessions and to a session, by the tenant's retention", async () => {
            const { controller, sessions } = createController();
            sessions.listForTenant.mockResolvedValue({
                items: [{ id: "a" }],
                total: 1,
            });
            sessions.withDeletionProtection.mockImplementation(
                async (_tenant, items: unknown[]) =>
                    items.map((item) => ({
                        ...(item as object),
                        deletionProtection: ["legal_hold"],
                    })),
            );
            const caller = token([Role.IssuanceOffer]);

            await expect(
                controller.getAllSessions(caller, query),
            ).resolves.toMatchObject({
                items: [{ id: "a", deletionProtection: ["legal_hold"] }],
                total: 1,
            });
            await expect(
                controller.getSession("session-1", caller),
            ).resolves.toMatchObject({ deletionProtection: ["legal_hold"] });
            for (const call of sessions.withDeletionProtection.mock.calls)
                expect(call[2]).toEqual(RETENTION);
        });

        it("answers a refused deletion with 409 and the refusal's message", async () => {
            const { controller, sessions } = createController();
            sessions.deleteForTenant.mockRejectedValue(
                new SessionDeletionRefused(["legal_hold"]),
            );
            await expect(
                controller.deleteSession(
                    "session-1",
                    token([Role.IssuanceOffer]),
                ),
            ).rejects.toThrow(ConflictException);
        });

        it("refuses with an error that names the legal hold first", () => {
            const both = new SessionDeletionRefused([
                "issuance_record",
                "legal_hold",
            ]);
            // A ConflictError: AllExceptionsFilter answers 409.
            expect(both).toBeInstanceOf(ConflictError);
            expect(both.message).toMatch(/legal hold/);
            expect(
                new SessionDeletionRefused(["issuance_record"]).message,
            ).toMatch(/issuance record is kept/);
        });
    });
});

describe("SessionController.deleteSession audit", () => {
    it("tells the audit log whether a session was deleted", async () => {
        const { controller, sessions } = createController();
        const caller = token([Role.PresentationRequest]);

        await expect(
            controller.deleteSession("session-1", caller),
        ).resolves.toBeUndefined();
        sessions.deleteForTenant.mockResolvedValue(false);
        await expect(controller.deleteSession("missing", caller)).resolves.toBe(
            NOT_CHANGED,
        );
    });
});
