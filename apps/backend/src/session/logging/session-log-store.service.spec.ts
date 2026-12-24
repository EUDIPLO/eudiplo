import { AsyncLocalStorage } from "node:async_hooks";
import {
    type Context,
    type ContextManager,
    context,
    ROOT_CONTEXT,
    TraceFlags,
    trace,
} from "@opentelemetry/api";
import type { Repository } from "typeorm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionLogEntry } from "../entities/session-log-entry.entity.js";
import { SessionLogStoreService } from "./session-log-store.service.js";

const traceId = "0af7651916cd43dd8448eb211c80319c";

/** Keeps the active span across `await`, like the one of the OpenTelemetry SDK. */
function asyncContextManager(): ContextManager {
    const storage = new AsyncLocalStorage<Context>();
    const manager: ContextManager = {
        active: () => storage.getStore() ?? ROOT_CONTEXT,
        with: (active, fn, thisArg, ...args) =>
            storage.run(active, () => fn.apply(thisArg as never, args)),
        bind: (_, target) => target,
        enable: () => manager,
        disable: () => manager,
    };
    return manager;
}

function inTrace<T>(traceFlags: TraceFlags, run: () => T): T {
    const span = trace.wrapSpanContext({
        traceId,
        spanId: "b7ad6b7169203331",
        traceFlags,
    });
    return context.with(trace.setSpan(ROOT_CONTEXT, span), run);
}

describe("SessionLogStoreService", () => {
    const rows: Partial<SessionLogEntry>[] = [];
    const store = new SessionLogStoreService(
        {
            save: async (row: Partial<SessionLogEntry>) => rows.push(row),
            count: async () => 0,
        } as unknown as Repository<SessionLogEntry>,
        { enabled: true, storeMode: "all" },
    );

    beforeEach(() => {
        rows.length = 0;
        context.setGlobalContextManager(asyncContextManager());
    });
    afterEach(() => context.disable());

    it("stores the trace of the request with each entry", async () => {
        await inTrace(TraceFlags.SAMPLED, async () => {
            await store.append("session-1", "info", "Token issued", "token", {
                grantType: "authorization_code",
            });
            await store.appendLimited(1, "session-1", "warn", "Note", "check");
        });

        expect(rows.map((row) => row.detail)).toEqual([
            { grantType: "authorization_code", traceId },
            { traceId },
        ]);
    });

    it("stores no trace that is not exported", async () => {
        await store.append("session-1", "info", "Offer created");
        await inTrace(TraceFlags.NONE, () =>
            store.append("session-1", "info", "Token issued"),
        );

        expect(rows.map((row) => row.detail)).toEqual([undefined, undefined]);
    });
});
