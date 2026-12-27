import type { ExecutionContext } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { httpStatusOf } from "../all-exceptions.filter.js";
import type { TokenPayload } from "../auth/token.decorator.js";
import {
    MAX_SESSION_STREAMS_PER_CLIENT,
    MAX_SESSION_STREAMS_PER_TENANT,
    SessionStreamLimitGuard,
    SessionStreamSlots,
    TooManySessionStreams,
} from "./session-stream-slots.js";

const client = (clientId: string, tenantId = "tenant-1") =>
    ({
        entity: { id: tenantId },
        client: { clientId },
        subject: clientId,
    }) as unknown as TokenPayload;

const user = (subject: string) =>
    ({
        entity: { id: "tenant-1" },
        subject,
        authorizedParty: "eudiplo-ui",
    }) as unknown as TokenPayload;

function fill(slots: SessionStreamSlots, token: TokenPayload, count: number) {
    return Array.from({ length: count }, () => {
        const stream = new AbortController();
        slots.take(token, stream.signal);
        return stream;
    });
}

function refusal(action: () => void): Error | undefined {
    try {
        action();
    } catch (error) {
        return error as Error;
    }
}

describe("SessionStreamSlots", () => {
    it("refuses a client's next stream with 429 at its limit, not another client's", () => {
        const slots = new SessionStreamSlots();
        fill(slots, client("a"), MAX_SESSION_STREAMS_PER_CLIENT);

        const error = refusal(() => fill(slots, client("a"), 1));
        expect(httpStatusOf(error)).toBe(429);
        expect(error?.message).toContain("this client (at most 250)");
        expect(() => slots.assertFree(client("b"))).not.toThrow();
    });

    it("refuses every client of a tenant at the tenant's limit, not another tenant's", () => {
        const slots = new SessionStreamSlots();
        fill(slots, client("a"), MAX_SESSION_STREAMS_PER_CLIENT);
        fill(
            slots,
            client("b"),
            MAX_SESSION_STREAMS_PER_TENANT - MAX_SESSION_STREAMS_PER_CLIENT,
        );

        const error = refusal(() => slots.assertFree(client("c")));
        expect(httpStatusOf(error)).toBe(429);
        expect(error?.message).toContain("this tenant (at most 500)");
        expect(() => slots.assertFree(client("c", "tenant-2"))).not.toThrow();
    });

    it("counts people who sign in through the same client apart", () => {
        const slots = new SessionStreamSlots();
        fill(slots, user("erika"), MAX_SESSION_STREAMS_PER_CLIENT);

        expect(() => slots.assertFree(user("erika"))).toThrow(
            TooManySessionStreams,
        );
        expect(() => slots.assertFree(user("max"))).not.toThrow();
    });

    it("frees a slot once when its stream ends", () => {
        const slots = new SessionStreamSlots();
        const [stream] = fill(
            slots,
            client("a"),
            MAX_SESSION_STREAMS_PER_CLIENT,
        );

        stream.abort();
        stream.abort();

        fill(slots, client("a"), 1);
        expect(() => slots.assertFree(client("a"))).toThrow(
            TooManySessionStreams,
        );
    });

    it("keeps no slot for a connection that already closed", () => {
        const slots = new SessionStreamSlots();
        for (let i = 0; i <= MAX_SESSION_STREAMS_PER_CLIENT; i++) {
            slots.take(client("a"), AbortSignal.abort());
        }

        expect(() => slots.assertFree(client("a"))).not.toThrow();
    });

    it("keeps nothing in memory once all streams ended", () => {
        const slots = new SessionStreamSlots();
        for (const stream of fill(slots, client("a"), 3)) stream.abort();

        expect(
            (slots as unknown as { open: Map<string, number> }).open.size,
        ).toBe(0);
    });
});

describe("SessionStreamLimitGuard", () => {
    it("answers 429 before the handler runs and takes no slot itself", () => {
        const slots = new SessionStreamSlots();
        const guard = new SessionStreamLimitGuard(slots);
        const context = {
            switchToHttp: () => ({
                getRequest: () => ({ user: client("a") }),
            }),
        } as unknown as ExecutionContext;
        fill(slots, client("a"), MAX_SESSION_STREAMS_PER_CLIENT - 1);

        expect(guard.canActivate(context)).toBe(true);
        expect(guard.canActivate(context)).toBe(true);
        fill(slots, client("a"), 1);

        expect(httpStatusOf(refusal(() => guard.canActivate(context)))).toBe(
            429,
        );
    });
});
