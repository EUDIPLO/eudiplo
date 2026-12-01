import { describe, expect, it } from "vitest";
import {
    type StatusChangeContext,
    statusChangedEvents,
} from "./status-change.js";

const context: StatusChangeContext = {
    cause: "api",
    actor: { type: "client", id: "ops" },
    reason: "fraud",
};
const changedAt = new Date("2026-12-01T10:00:00Z");
const mapping = (
    sessionId: string,
    statusListId: string,
    index: number,
    credentialConfigurationId = "pid",
) => ({
    sessionId,
    credentialConfigurationId,
    reference: "order-1",
    statusListId,
    index,
    list: `https://issuer.example/${statusListId}`,
});

describe("statusChangedEvents", () => {
    it("groups the entries per session and configuration with their previous status", () => {
        const events = statusChangedEvents(
            [
                mapping("a", "list-1", 0),
                mapping("a", "list-2", 3),
                mapping("a", "list-1", 1, "mdl"),
                mapping("b", "list-1", 2),
            ],
            [
                { statusListId: "list-1", index: 0, previousStatus: 2 },
                { statusListId: "list-2", index: 3, previousStatus: 0 },
                { statusListId: "list-1", index: 1, previousStatus: 0 },
                { statusListId: "list-1", index: 2, previousStatus: 0 },
            ],
            {
                tenantId: "t",
                status: 1,
                context,
                changedAt,
                publishedAt: new Map(),
            },
        );

        expect(
            events.map((e) => [e.sessionId, e.credentialConfigurationId]),
        ).toEqual([
            ["a", "pid"],
            ["a", "mdl"],
            ["b", "pid"],
        ]);
        expect(events[0]).toMatchObject({
            reference: "order-1",
            status: 1,
            context,
            changedAt,
            entries: [
                { statusListId: "list-1", index: 0, previousStatus: 2 },
                { statusListId: "list-2", index: 3, previousStatus: 0 },
            ],
        });
    });

    it("states the publication only once every list of the event was signed again", () => {
        const first = new Date("2026-12-01T10:00:01Z");
        const second = new Date("2026-12-01T10:00:02Z");
        const changes = [
            { statusListId: "list-1", index: 0, previousStatus: 0 },
            { statusListId: "list-2", index: 0, previousStatus: 0 },
        ];
        const mappings = [mapping("a", "list-1", 0), mapping("a", "list-2", 0)];
        const run = (publishedAt: Map<string, Date | undefined>) =>
            statusChangedEvents(mappings, changes, {
                tenantId: "t",
                status: 1,
                context,
                changedAt,
                publishedAt,
            })[0]?.publishedAt;

        expect(
            run(
                new Map([
                    ["list-1", first],
                    ["list-2", second],
                ]),
            ),
        ).toEqual(second);
        expect(
            run(
                new Map([
                    ["list-1", first],
                    ["list-2", undefined],
                ]),
            ),
        ).toBeUndefined();
    });
});
