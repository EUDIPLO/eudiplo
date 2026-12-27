/**
 * Base class for transport-neutral "the caller uses too much at the moment"
 * errors raised by application/domain code. The HTTP boundary
 * (`AllExceptionsFilter`) maps every subclass to 429.
 */
export abstract class LimitExceededError extends Error {}
