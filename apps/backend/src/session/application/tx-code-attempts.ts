import type { SessionRepository } from "../ports/session.repository.js";

/** An attempt a token request took. */
export interface TxCodeAttempt {
    /**
     * The attempts taken so far, this one included, as read after it was
     * taken: requests under way at that moment are part of the number.
     */
    attempts: number;
    /**
     * Whether no attempt was left at that moment. With requests under way
     * that give theirs back, a wrong code can be answered as the last one
     * although the offer keeps an attempt; it never gets an attempt more.
     */
    last: boolean;
}

/**
 * Limits the wrong transaction codes a pre-authorized offer accepts.
 *
 * A token request takes one of the offer's attempts before its code is
 * compared and gives it back unless the code was wrong. The session's count
 * therefore includes the requests under way, so requests sent in parallel
 * cannot test more codes than the limit allows. A request that stops between
 * the two (the process ends, the database fails) keeps its attempt: the
 * limit fails closed.
 */
export class TxCodeAttempts {
    constructor(
        private readonly sessions: Pick<
            SessionRepository,
            "reserveTxCodeAttempt" | "releaseTxCodeAttempt"
        >,
    ) {}

    /**
     * Takes one attempt.
     * @returns the attempts taken so far, this one included, and whether it
     * was the last one; `undefined` when none is left or the session is gone
     */
    async reserve(
        tenantId: string,
        sessionId: string,
        maxAttempts: number,
    ): Promise<TxCodeAttempt | undefined> {
        const attempts = await this.sessions.reserveTxCodeAttempt(
            tenantId,
            sessionId,
            maxAttempts,
        );
        if (attempts === null) return undefined;
        return { attempts, last: attempts >= maxAttempts };
    }

    /** Gives back an attempt of a request whose code was not wrong. */
    release(tenantId: string, sessionId: string): Promise<void> {
        return this.sessions.releaseTxCodeAttempt(tenantId, sessionId);
    }
}
