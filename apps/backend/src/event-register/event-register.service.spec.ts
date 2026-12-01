import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { eventRegisterContract } from "../../test/persistence/event-register.contract.js";
import { RegisterEventEntity } from "./entities/register-event.entity.js";
import { EventRegisterService } from "./event-register.service.js";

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
