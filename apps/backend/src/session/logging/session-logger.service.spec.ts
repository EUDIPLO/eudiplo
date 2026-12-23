import type { PinoLogger } from "nestjs-pino";
import type { Repository } from "typeorm";
import { describe, expect, it, vi } from "vitest";
import {
    noteForSession,
    runWithLogContext,
} from "../../platform/observability/log-context.js";
import { RequestSessionContext } from "../adapters/request-session-context.js";
import type { SessionLogEntry } from "../entities/session-log-entry.entity.js";
import {
    SessionLogStoreService,
    type SessionStoreMode,
} from "./session-log-store.service.js";
import {
    MAX_FAILED_AUTHORIZATION_ENTRIES,
    MAX_NOTE_ENTRIES,
    MAX_REFUSED_REQUEST_ENTRIES,
    SessionLoggerService,
} from "./session-logger.service.js";

const context = {
    sessionId: "session-1",
    tenantId: "tenant-1",
    flowType: "OID4VP" as const,
};

function setup(storeMode: SessionStoreMode = "all", enabled = true) {
    const rows: Partial<SessionLogEntry>[] = [];
    const repository = {
        save: vi.fn(async (row: Partial<SessionLogEntry>) => rows.push(row)),
        count: vi.fn(
            async ({ where }: { where: Partial<SessionLogEntry> }) =>
                rows.filter(
                    (row) =>
                        row.sessionId === where.sessionId &&
                        row.stage === where.stage,
                ).length,
        ),
    };
    const pino = {
        setContext: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    };
    const settings = { enabled, storeMode };
    const logger = new SessionLoggerService(
        pino as unknown as PinoLogger,
        settings,
        new SessionLogStoreService(
            repository as unknown as Repository<SessionLogEntry>,
            settings,
        ),
    );
    return { logger, pino, rows };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("SessionLoggerService", () => {
    it("stores a step and writes it to the server log at the same level", async () => {
        const { logger, pino, rows } = setup();
        logger.logStep(context, "error", "token", "Token request refused", {
            error: "invalid_grant",
        });
        await settle();

        expect(pino.error).toHaveBeenCalledOnce();
        expect(rows).toEqual([
            {
                sessionId: "session-1",
                level: "error",
                stage: "token",
                message: "Token request refused",
                detail: { error: "invalid_grant" },
                timestamp: expect.any(Date),
            },
        ]);
    });

    it("stores a failed verification with LOG_SESSION_STORE=errors", async () => {
        const { logger, rows } = setup("errors");
        logger.logCredentialVerification(context, true);
        logger.logCredentialVerification(context, false);
        await settle();

        expect(rows.map(({ level }) => level)).toEqual(["warn"]);
    });

    it("stores a limited number of refused requests, but logs each", async () => {
        const { logger, pino, rows } = setup();
        for (let i = 0; i < MAX_REFUSED_REQUEST_ENTRIES + 5; i++) {
            logger.logRefusedRequest(context, new Error("cannot decrypt"));
            await settle();
        }

        expect(rows).toHaveLength(MAX_REFUSED_REQUEST_ENTRIES);
        expect(pino.warn).toHaveBeenCalledTimes(
            MAX_REFUSED_REQUEST_ENTRIES + 5,
        );
    });

    it("stores a limited number of failed authorizations", async () => {
        const { logger, rows } = setup();
        for (let i = 0; i < MAX_FAILED_AUTHORIZATION_ENTRIES + 5; i++) {
            logger.logFailedAuthorization(context, "Sign-in failed");
            await settle();
        }

        expect(rows).toHaveLength(MAX_FAILED_AUTHORIZATION_ENTRIES);
    });

    it("stores a limited number of notes", async () => {
        const { logger, rows } = setup();
        for (let i = 0; i < MAX_NOTE_ENTRIES + 5; i++) {
            logger.logNote(context, "status not checked");
            await settle();
        }

        expect(rows).toHaveLength(MAX_NOTE_ENTRIES);
    });

    it("gives steps of the same millisecond increasing timestamps", async () => {
        const { logger, rows } = setup();
        for (let i = 0; i < 5; i++)
            logger.logStep(context, "info", "token", `step ${i}`);
        await settle();

        const times = rows.map(({ timestamp }) => timestamp!.getTime());
        expect(new Set(times).size).toBe(5);
        expect(times).toEqual([...times].sort((a, b) => a - b));
    });

    it("stores nothing when session logging is disabled", async () => {
        const { logger, pino, rows } = setup("all", false);
        logger.logStep(context, "info", "token", "Access token issued");
        logger.logNote(context, "status not checked");
        logger.logRefusedRequest(context, new Error("cannot decrypt"));
        await settle();

        expect(rows).toHaveLength(0);
        expect(pino.info).not.toHaveBeenCalled();
    });

    it("stores what a check reports for the session of the request", async () => {
        const { logger, rows } = setup("errors");
        await runWithLogContext(async () => {
            new RequestSessionContext(logger).bind({
                id: "session-1",
                tenantId: "tenant-1",
            });
            noteForSession("Status could not be checked");
        });
        await settle();

        expect(rows).toMatchObject([
            {
                sessionId: "session-1",
                level: "warn",
                message: "Status could not be checked",
            },
        ]);
    });
});
