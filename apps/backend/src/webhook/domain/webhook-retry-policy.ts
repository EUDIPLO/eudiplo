/** Delay before the first retry of a failed delivery. */
export const FIRST_RETRY_DELAY_MS = 10_000;
/** Longest delay between two attempts. */
export const MAX_RETRY_DELAY_MS = 60 * 60 * 1000;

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
    const jitter = 0.8 + random() * 0.4;
    return new Date(now.getTime() + Math.round(base * jitter));
}
