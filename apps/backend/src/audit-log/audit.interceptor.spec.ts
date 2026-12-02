import {
    type CallHandler,
    type ExecutionContext,
    ForbiddenException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { concat, lastValueFrom, of, throwError } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { NotFoundError } from "../shared/domain/not-found-error.js";
import type { AccessAuditService } from "./access-audit.service.js";
import { AuditInterceptor } from "./audit.interceptor.js";
import type { AuditLogService } from "./audit-log.service.js";
import type { AuditedRequest } from "./audit-log-context.util.js";
import { Audited, NOT_CHANGED } from "./audited.decorator.js";

class SessionNotFoundForTest extends NotFoundError {}

class ExampleController {
    @Audited("session_read", { kind: "read" })
    read() {}

    @Audited("key_chain_imported", {
        objectId: ({ result }) => (result as { id: string }).id,
        bodyFields: true,
    })
    importKeyChain() {}

    @Audited("key_chain_retired_key_withdrawn", {
        details: ({ params }) => ({ kid: params.kid }),
    })
    withdraw() {}

    @Audited("client_deleted")
    remove() {}

    unmarked() {}
}

const user = {
    roles: [],
    entity: { id: "tenant-a" },
    subject: "alice",
};

function setup() {
    const access = {
        recordRead: vi.fn().mockResolvedValue(undefined),
        recordDenial: vi.fn().mockResolvedValue(undefined),
    };
    const auditLog = { recordSafely: vi.fn().mockResolvedValue(undefined) };
    const interceptor = new AuditInterceptor(
        new Reflector(),
        access as unknown as AccessAuditService,
        auditLog as unknown as AuditLogService,
    );
    const run = (
        handler: keyof ExampleController,
        request: Partial<AuditedRequest>,
        answer: CallHandler["handle"],
    ) => {
        const context = {
            getType: () => "http",
            getHandler: () => ExampleController.prototype[handler],
            switchToHttp: () => ({
                getRequest: () => ({
                    method: "GET",
                    route: { path: "/api/example/:id" },
                    ...request,
                }),
            }),
        } as unknown as ExecutionContext;
        return lastValueFrom(
            interceptor.intercept(context, { handle: answer }),
        );
    };
    return { access, auditLog, run };
}

describe("AuditInterceptor", () => {
    it("records a read of a session", async () => {
        const { access, run } = setup();
        await run("read", { user, params: { id: "session-1" } }, () =>
            of({ id: "session-1" }),
        );
        expect(access.recordRead).toHaveBeenCalledWith({
            tenantId: "tenant-a",
            actionType: "session_read",
            actor: { type: "user", id: "alice" },
            sessionId: "session-1",
            outcome: "allowed",
            requestMeta: { requestId: undefined },
        });
    });

    it("records a stream once, on its first event", async () => {
        const { access, run } = setup();
        await run("read", { user, params: { id: "session-1" } }, () =>
            of("active", "fetched", "completed"),
        );
        expect(access.recordRead).toHaveBeenCalledTimes(1);
    });

    it("records nothing more when a stream fails after its first event", async () => {
        const { access, run } = setup();
        await expect(
            run("read", { user, params: { id: "session-1" } }, () =>
                concat(
                    of("active"),
                    throwError(() => new ForbiddenException()),
                ),
            ),
        ).rejects.toThrow();
        expect(access.recordRead).toHaveBeenCalledTimes(1);
        expect(access.recordDenial).not.toHaveBeenCalled();
    });

    it("records a read of an unknown session as not found", async () => {
        const { access, run } = setup();
        await expect(
            run("read", { user, params: { id: "nope" } }, () =>
                throwError(() => new SessionNotFoundForTest("nope")),
            ),
        ).rejects.toThrow();
        expect(access.recordRead).toHaveBeenCalledWith(
            expect.objectContaining({
                sessionId: "nope",
                outcome: "not_found",
                status: 404,
            }),
        );
    });

    it("records a 403 a handler throws as a denial, not as a read", async () => {
        const { access, run } = setup();
        await expect(
            run("read", { user, params: { id: "session-1" } }, () =>
                throwError(
                    () => new ForbiddenException("Outside the client's limits"),
                ),
            ),
        ).rejects.toThrow();
        expect(access.recordRead).not.toHaveBeenCalled();
        expect(access.recordDenial).toHaveBeenCalledWith({
            tenantId: "tenant-a",
            actor: { type: "user", id: "alice" },
            status: 403,
            method: "GET",
            route: "/api/example/:id",
            reason: "Outside the client's limits",
            requestMeta: { requestId: undefined },
        });
    });

    it("records a denial on handlers without @Audited too", async () => {
        const { access, run } = setup();
        await expect(
            run("unmarked", { user }, () =>
                throwError(() => new ForbiddenException()),
            ),
        ).rejects.toThrow();
        expect(access.recordDenial).toHaveBeenCalledTimes(1);
    });

    it("records a change with field names only, never values", async () => {
        const { auditLog, run } = setup();
        await run(
            "importKeyChain",
            {
                user,
                method: "POST",
                body: { privateKey: { d: "secret" }, description: "x" },
                headers: { "x-request-id": "req-7" },
            },
            () => of({ id: "chain-1" }),
        );
        expect(auditLog.recordSafely).toHaveBeenCalledWith({
            tenantId: "tenant-a",
            actionType: "key_chain_imported",
            actor: { type: "user", id: "alice" },
            changedFields: ["description", "privateKey"],
            after: { id: "chain-1" },
            requestMeta: { requestId: "req-7" },
        });
        expect(JSON.stringify(auditLog.recordSafely.mock.calls)).not.toContain(
            "secret",
        );
    });

    it("records details next to the id", async () => {
        const { auditLog, run } = setup();
        await run(
            "withdraw",
            { user, params: { id: "chain-1", kid: "old" } },
            () => of(undefined),
        );
        expect(auditLog.recordSafely.mock.calls[0][0].after).toEqual({
            id: "chain-1",
            kid: "old",
        });
    });

    it("records nothing for a change that changed nothing, and answers empty", async () => {
        const { auditLog, run } = setup();
        const answer = await run(
            "remove",
            { user, method: "DELETE", params: { id: "missing" } },
            () => of(NOT_CHANGED),
        );
        expect(answer).toBeUndefined();
        expect(auditLog.recordSafely).not.toHaveBeenCalled();
    });

    it("never hands NOT_CHANGED to a caller without a tenant", async () => {
        const { run } = setup();
        expect(await run("remove", {}, () => of(NOT_CHANGED))).toBeUndefined();
    });

    it("does not record a change that failed", async () => {
        const { auditLog, access, run } = setup();
        await expect(
            run("importKeyChain", { user }, () =>
                throwError(() => new Error("boom")),
            ),
        ).rejects.toThrow();
        expect(auditLog.recordSafely).not.toHaveBeenCalled();
        expect(access.recordDenial).not.toHaveBeenCalled();
    });

    it("leaves requests without a tenant token alone", async () => {
        const { auditLog, access, run } = setup();
        await run("read", { params: { id: "session-1" } }, () => of({}));
        await expect(
            run("read", { user: { roles: [] } as never }, () =>
                throwError(() => new ForbiddenException()),
            ),
        ).rejects.toThrow();
        expect(access.recordRead).not.toHaveBeenCalled();
        expect(access.recordDenial).not.toHaveBeenCalled();
        expect(auditLog.recordSafely).not.toHaveBeenCalled();
    });
});
