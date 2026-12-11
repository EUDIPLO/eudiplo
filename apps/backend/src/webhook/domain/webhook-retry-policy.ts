/** Delay before the first retry of a failed delivery. */
const FIRST_RETRY_DELAY_MS = 10_000;
/** Longest delay between two attempts. */
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000;

/**
 * When the next attempt is due after `failedAttempts` failed ones:
 * exponential backoff from 10 seconds, doubled per attempt up to one hour,
 * with ±20% jitter so that receivers coming back are not hit by every
 * instance at once. `random` is in [0, 1).
 */
export function nextAttemptAt(
    now: Date,
    failedAttempts: number,
    random: () => number = Math.random,
): Date {
    const exponent = Math.max(0, failedAttempts - 1);
    const base = Math.min(
        FIRST_RETRY_DELAY_MS * 2 ** Math.min(exponent, 30),
        MAX_RETRY_DELAY_MS,
    );
    return new Date(now.getTime() + jittered(base, random));
}

/** `ms` spread by ±20%; `random` is in [0, 1). */
function jittered(ms: number, random: () => number): number {
    return Math.round(ms * (0.8 + random() * 0.4));
}

/** Longest delay between two attempts of an event that others wait behind. */
const WAITING_RETRY_DELAY_MS = 60 * 1000;

/**
 * The latest next attempt of an event that later events of its target wait
 * behind: one minute after its last attempt, with ±20% jitter. Events of a
 * target are delivered in order, so a long backoff of the first one would
 * hold back every later event long after the receiver is back.
 */
export function latestAttemptWhileWaiting(
    lastAttemptAt: Date,
    random: () => number = Math.random,
): Date {
    return new Date(
        lastAttemptAt.getTime() + jittered(WAITING_RETRY_DELAY_MS, random),
    );
}
