import { randomUUID } from "node:crypto";
import {
    type LegalHoldActor,
    type LegalHoldData,
    LegalHoldNotFound,
    type LegalHoldTarget,
} from "../domain/legal-hold.js";
import type { LegalHoldRepository } from "../ports/legal-hold.repository.js";
import type { SessionStore } from "./session-store.js";

/** Transport metadata of the request, e.g. the request ID. */
interface LegalHoldRequestMeta {
    requestId?: string;
}

/** Records a set or lifted hold in the tenant audit log. */
export type RecordLegalHoldChange = (change: {
    action: "set" | "lifted";
    hold: LegalHoldData;
    actor: LegalHoldActor & { display?: string };
    requestMeta?: LegalHoldRequestMeta;
}) => Promise<void>;

export interface SetLegalHoldCommand {
    tenantId: string;
    target: LegalHoldTarget;
    reason: string;
    actor: LegalHoldActor & { display?: string };
    requestMeta?: LegalHoldRequestMeta;
}

export interface LiftLegalHoldCommand {
    tenantId: string;
    id: string;
    actor: LegalHoldActor & { display?: string };
    requestMeta?: LegalHoldRequestMeta;
}

/**
 * Sets and lifts legal holds. While a hold exists, the retention job and
 * `DELETE /session/{id}` leave the sessions it names untouched. Both changes
 * are recorded in the tenant audit log.
 */
export class LegalHolds {
    constructor(
        private readonly holds: LegalHoldRepository,
        private readonly sessions: Pick<SessionStore, "getForTenant">,
        private readonly record: RecordLegalHoldChange,
    ) {}

    list(tenantId: string): Promise<LegalHoldData[]> {
        return this.holds.listForTenant(tenantId);
    }

    async set(command: SetLegalHoldCommand): Promise<LegalHoldData> {
        const { tenantId, target } = command;
        // A session hold names a stored session (404 otherwise); a reference
        // hold also covers sessions created later. The hold stores the ID of
        // the session found, not the caller's spelling: PostgreSQL finds a
        // uuid by its other spellings too, but the retention compares text.
        const session =
            target.sessionId === undefined
                ? undefined
                : await this.sessions.getForTenant(tenantId, target.sessionId);
        const hold = await this.holds.create({
            id: randomUUID(),
            tenantId,
            sessionId: session?.id ?? null,
            reference: target.reference ?? null,
            reason: command.reason,
            createdBy: { type: command.actor.type, id: command.actor.id },
        });
        await this.record({
            action: "set",
            hold,
            actor: command.actor,
            requestMeta: command.requestMeta,
        });
        return hold;
    }

    async lift(command: LiftLegalHoldCommand): Promise<void> {
        const hold = await this.holds.findForTenant(
            command.tenantId,
            command.id,
        );
        if (
            !hold ||
            !(await this.holds.deleteForTenant(command.tenantId, command.id))
        )
            throw new LegalHoldNotFound(command.id);
        await this.record({
            action: "lifted",
            hold,
            actor: command.actor,
            requestMeta: command.requestMeta,
        });
    }
}
