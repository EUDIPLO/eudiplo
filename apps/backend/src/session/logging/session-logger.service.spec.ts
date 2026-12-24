import type { PinoLogger } from "nestjs-pino";
import type { Repository } from "typeorm";
import { describe, expect, it, vi } from "vitest";
import {
    noteForSession,
    runWithLogContext,
} from "../../platform/observability/log-context.js";
import { RequestSessionContext } from "../adapters/request-session-context.js";
import type { SessionLogEntry } from "../entities/session-log-entry.entity.js";
import { SessionLogStoreService } from "./session-log-store.service.js";
import {
    MAX_FAILED_AUTHORIZATION_ENTRIES,
    MAX_NOTE_ENTRIES,
    MAX_REFUSED_REQUEST_ENTRIES,
    SessionLoggerService,
} from "./session-logger.service.js";
import type { SessionStoreMode } from "./session-logging-settings.js";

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
    return { logger, pino, repository, rows };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("SessionLoggerService", () => {
    it("stores a refusal as an error and writes it to the server log as a warning", async () => {
        const { logger, pino, rows } = setup();
        logger.logStep(
            context,
            "error",
            "token",
            "Token request refused",
            {
                error: "invalid_grant",
            },
            { refused: true },
        );
        await settle();

        expect(pino.warn).toHaveBeenCalledOnce();
        expect(pino.error).not.toHaveBeenCalled();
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

    it("stores nothing with LOG_SESSION_STORE=off, but logs", async () => {
        const { logger, pino, rows } = setup("off");
        logger.logStep(context, "info", "initialization", "Offer created");
        logger.logNote(context, "Status could not be checked");
        await settle();

        expect(rows).toEqual([]);
        expect(pino.info).toHaveBeenCalledOnce();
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
        const { logger, pino, rows } = setup();
        for (let i = 0; i < MAX_FAILED_AUTHORIZATION_ENTRIES + 5; i++) {
            logger.logFailedAuthorization(context, "Sign-in failed");
            await settle();
        }

        expect(rows).toHaveLength(MAX_FAILED_AUTHORIZATION_ENTRIES);
        expect(pino.warn).toHaveBeenCalled();
        expect(pino.error).not.toHaveBeenCalled();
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

    it("keeps a note before the steps that follow it", async () => {
        const { logger, repository, rows } = setup();
        repository.count.mockImplementation(async () => {
            await settle();
            return 0;
        });
        logger.logNote(context, "status could not be checked");
        logger.logFlowComplete(context);
        await settle();
        await settle();

        const inOrder = rows.toSorted(
            (a, b) => a.timestamp!.getTime() - b.timestamp!.getTime(),
        );
        expect(inOrder.map(({ stage }) => stage)).toEqual([
            "check",
            "completion",
        ]);
    });

    it("reports an entry that could not be stored", async () => {
        const { logger, pino, repository } = setup();
        repository.save.mockRejectedValue(new Error("disk full"));
        logger.logFlowComplete(context);
        logger.logNote(context, "status not checked");
        logger.logFailedAuthorization(context, "Sign-in failed");
        logger.logRefusedRequest(context, new Error("cannot decrypt"));
        await settle();

        const lost = pino.warn.mock.calls.filter(([, message]) =>
            String(message).startsWith("Could not store"),
        );
        expect(lost).toHaveLength(4);
        expect(pino.warn).toHaveBeenCalledWith(
            { sessionId: "session-1" },
            "Could not store an entry of the session log: disk full",
        );
    });

    it.each([
        ["a refusal", true, "warn"],
        ["a server failure", false, "error"],
    ] as const)(
        "logs %s at the level of who failed",
        async (_name, refused, level) => {
            const { logger, pino, rows } = setup();
            logger.logFlowError(context, new Error("bad"), {}, { refused });
            logger.logError(context, new Error("bad"), "x", {}, { refused });
            logger.logStep(context, "error", "x", "bad", {}, { refused });
            await settle();

            expect(pino[level]).toHaveBeenCalledTimes(3);
            expect(
                pino.warn.mock.calls.length + pino.error.mock.calls.length,
            ).toBe(3);
            expect(rows).toMatchObject([
                { level: "error" },
                { level: "error" },
                { level: "error" },
            ]);
        },
    );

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
