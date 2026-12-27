import {
    type CanActivate,
    type ExecutionContext,
    Injectable,
} from "@nestjs/common";
import { resolveAuditActor } from "../audit-log/audit-log-context.util.js";
import type { TokenPayload } from "../auth/token.decorator.js";
import { LimitExceededError } from "../shared/domain/limit-exceeded-error.js";

/**
 * The most event streams one API client, or one signed-in user, keeps open at
 * a time, per backend instance.
 */
export const MAX_SESSION_STREAMS_PER_CLIENT = 250;
/** The most event streams of one tenant at a time, per backend instance. */
export const MAX_SESSION_STREAMS_PER_TENANT = 500;

/** The client or tenant has no slot for another event stream (HTTP 429). */
export class TooManySessionStreams extends LimitExceededError {
    constructor(owner: "client" | "tenant", max: number) {
        super(
            `Too many open session event streams for this ${owner} (at most ${max}); close one or poll GET /api/session/{id} instead`,
        );
        this.name = "TooManySessionStreams";
    }
}

/**
 * Counts the open session event streams. Each one reads the database until
 * its session ends, and all tenants share the database connections.
 */
@Injectable()
export class SessionStreamSlots {
    private readonly open = new Map<string, number>();

    /** Throws {@link TooManySessionStreams} when the token's client or tenant has no slot left. */
    assertFree(token: TokenPayload): void {
        for (const { key, max, owner } of slotsOf(token)) {
            if ((this.open.get(key) ?? 0) >= max) {
                throw new TooManySessionStreams(owner, max);
            }
        }
    }

    /** Takes a slot until `signal` aborts; refuses like {@link assertFree}. */
    take(token: TokenPayload, signal: AbortSignal): void {
        this.assertFree(token);
        // An aborted signal never fires "abort" again.
        if (signal.aborted) return;
        const keys = slotsOf(token).map(({ key }) => key);
        for (const key of keys) {
            this.open.set(key, (this.open.get(key) ?? 0) + 1);
        }
        signal.addEventListener("abort", () => this.release(keys), {
            once: true,
        });
    }

    private release(keys: string[]): void {
        for (const key of keys) {
            const left = (this.open.get(key) ?? 0) - 1;
            if (left > 0) this.open.set(key, left);
            else this.open.delete(key);
        }
    }
}

function slotsOf(token: TokenPayload) {
    const tenantId = token.entity!.id;
    const actor = resolveAuditActor(token);
    return [
        {
            key: JSON.stringify([tenantId, actor.type, actor.id]),
            max: MAX_SESSION_STREAMS_PER_CLIENT,
            owner: "client" as const,
        },
        {
            key: JSON.stringify([tenantId]),
            max: MAX_SESSION_STREAMS_PER_TENANT,
            owner: "tenant" as const,
        },
    ];
}

/**
 * Answers 429 before the handler runs. NestJS sends the 200 of an event stream
 * while an interceptor still waits, for example for the audit log to record a
 * refused read, so an error of the handler can come too late for a status.
 */
@Injectable()
export class SessionStreamLimitGuard implements CanActivate {
    constructor(private readonly slots: SessionStreamSlots) {}

    canActivate(context: ExecutionContext): boolean {
        const { user } = context
            .switchToHttp()
            .getRequest<{ user: TokenPayload }>();
        this.slots.assertFree(user);
        return true;
    }
}
