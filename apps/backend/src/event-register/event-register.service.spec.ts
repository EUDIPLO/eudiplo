import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { eventRegisterContract } from "../../test/persistence/event-register.contract.js";
import { RegisterEventEntity } from "./entities/register-event.entity.js";
import { EventRegisterService } from "./event-register.service.js";
import { EVENT_RECORDED } from "./ports/event-recorder.js";

describe("EventRegisterService on SQLite", () => {
    let db: DataSource;
    beforeAll(async () => {
        db = await new DataSource({
            type: "better-sqlite3",
            database: ":memory:",
            entities: [RegisterEventEntity],
            synchronize: true,
        }).initialize();
    });
    afterAll(async () => {
        await db?.destroy();
    });
    eventRegisterContract(() => db);
});

describe("EventRegisterService.recordQuietly", () => {
    test("logs instead of throwing when the event cannot be stored", async () => {
        const repository = {
            findOne: vi.fn().mockResolvedValue(null),
            insert: vi.fn().mockRejectedValue(new Error("database down")),
        };
        const service = new EventRegisterService(repository as never);
        await expect(
            service.recordQuietly({ tenantId: "t1", type: "offer.created" }),
        ).resolves.toBeUndefined();
        await expect(
            service.record({ tenantId: "t1", type: "offer.created" }),
        ).rejects.toThrow("database down");
    });
});

describe("EventRegisterService.keyedDigest", () => {
    test("reads the key again after a failure, and only then", async () => {
        const getKey = vi
            .fn()
            .mockRejectedValueOnce(new Error("vault down"))
            .mockResolvedValue(Buffer.alloc(32, 1));
        const service = new EventRegisterService(
            {} as never,
            { getKey } as never,
        );
        await expect(service.keyedDigest("t1", "x")).rejects.toThrow(
            "vault down",
        );
        const digest = await service.keyedDigest("t1", "x");
        expect(digest).toMatch(/^hmac-sha-256:[0-9a-f]{64}$/);
        expect(await service.keyedDigest("t1", "x")).toBe(digest);
        expect(getKey).toHaveBeenCalledTimes(2);
    });
});

describe("EventRegisterService listeners", () => {
    const setup = (insert: () => Promise<unknown>) => {
        const emitter = { emit: vi.fn() };
        const repository = {
            findOne: vi.fn().mockResolvedValue(null),
            insert: vi.fn(insert),
        };
        const service = new EventRegisterService(
            repository as never,
            undefined,
            emitter as never,
        );
        return { service, emitter, repository };
    };
    const input = {
        tenantId: "t1",
        type: "offer.created" as const,
        diagnosis: "https://trust.example did not answer",
    };

    test("get a stored event with its diagnosis, which is not stored", async () => {
        const { service, emitter, repository } = setup(async () => undefined);
        await service.recordQuietly(input);
        expect(emitter.emit).toHaveBeenCalledExactlyOnceWith(
            EVENT_RECORDED,
            input,
        );
        expect(JSON.stringify(repository.insert.mock.calls)).not.toContain(
            "trust.example",
        );
    });

    test("get nothing for an event that could not be stored", async () => {
        const { service, emitter } = setup(async () => {
            throw new Error("database down");
        });
        await service.recordQuietly(input);
        expect(emitter.emit).not.toHaveBeenCalled();
    });
});
