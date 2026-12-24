import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { keepErrorArgument, serializeError } from "./log-errors.js";

function logger() {
    const lines: string[] = [];
    const log = pino(
        {
            hooks: { logMethod: keepErrorArgument },
            serializers: { err: serializeError },
        },
        { write: (line: string) => void lines.push(line) },
    );
    return { log, last: () => JSON.parse(lines[lines.length - 1]) };
}

describe("keepErrorArgument", () => {
    it("logs an error after the message as err", () => {
        const { log, last } = logger();

        log.error("Could not start", new Error("boom"));

        expect(last()).toMatchObject({
            msg: "Could not start",
            err: { type: "Error", message: "boom" },
        });
    });

    it("keeps the fields and the placeholders of the message", () => {
        const { log, last } = logger();

        log.warn({ sessionId: "s1" }, "Attempt %d failed", 2, new Error("no"));

        expect(last()).toMatchObject({
            sessionId: "s1",
            msg: "Attempt 2 failed",
            err: { message: "no" },
        });
    });

    it("leaves an err the caller set, and calls without an error, as they are", () => {
        const { log, last } = logger();

        log.error({ err: new Error("first") }, "Failed", new Error("second"));
        expect(last().err.message).toBe("first");

        log.info("Hello %s", "world");
        expect(last()).toMatchObject({ msg: "Hello world" });
        expect(last()).not.toHaveProperty("err");
    });
});

describe("keepErrorArgument with an error in another position", () => {
    const secretError = (message: string) =>
        Object.assign(new Error(message), {
            config: { headers: { Authorization: "Basic c2VjcmV0" } },
        });

    it("keeps an error given first", () => {
        const { log, last } = logger();

        log.error(secretError("first"), "Failed", secretError("second"));

        expect(last()).toMatchObject({
            msg: "Failed",
            err: { message: "first" },
        });
        expect(JSON.stringify(last())).not.toContain("c2VjcmV0");
    });

    it("logs an error given in place of the message", () => {
        const { log, last } = logger();

        log.error({ sessionId: "s1" }, secretError("boom") as never);

        expect(last()).toMatchObject({
            sessionId: "s1",
            err: { message: "boom" },
        });
        expect(JSON.stringify(last())).not.toContain("c2VjcmV0");
    });
});

describe("serializeError", () => {
    it("drops what a database error carries besides its message", () => {
        const error = Object.assign(new Error("duplicate key"), {
            code: "23505",
            query: "INSERT INTO session",
            parameters: ["Erika Mustermann"],
            detail: "Key (name)=(Erika Mustermann) already exists.",
        });

        const logged = serializeError(error);

        expect(logged).toMatchObject({ code: "23505" });
        expect(JSON.stringify(logged)).not.toContain("Mustermann");
        expect(JSON.stringify(logged)).not.toContain("INSERT");
    });

    it("keeps the errors of an AggregateError, reduced in the same way", () => {
        const refused = Object.assign(new Error("connect ECONNREFUSED ::1"), {
            code: "ECONNREFUSED",
            secret: "hunter2",
        });

        const logged = serializeError(new AggregateError([refused]));

        expect(logged).toMatchObject({
            type: "AggregateError",
            aggregateErrors: [
                { message: "connect ECONNREFUSED ::1", code: "ECONNREFUSED" },
            ],
        });
        expect(JSON.stringify(logged)).not.toContain("hunter2");
    });

    it("leaves a value that is no object as it is", () => {
        expect(serializeError("text")).toBe("text");
        expect(serializeError(undefined)).toBeUndefined();
    });
});
