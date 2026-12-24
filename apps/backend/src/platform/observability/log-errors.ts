import type { LogFn, Logger } from "pino";

/** What is logged of an error. */
interface LoggedError {
    type?: string;
    message?: string;
    stack?: string;
    code?: string | number;
    status?: number;
    aggregateErrors?: LoggedError[];
}

/**
 * Pino serializer of `err`. Pino's own copies every property of the error,
 * which for a failed HTTP request includes its `Authorization` header and
 * body, and for a failed database query its parameters. This one keeps only
 * the properties listed here. pino-http runs pino's serializer first, which
 * adds the causes to `message` and `stack`.
 */
export function serializeError(error: unknown): unknown {
    if (typeof error !== "object" || error === null) return error;
    const source = error as Record<string, unknown>;
    const response = source.response as { status?: unknown } | undefined;
    const nested = source.aggregateErrors ?? source.errors;
    const logged: LoggedError = {
        type: text(source.type) ?? text(source.name),
        message: text(source.message),
        stack: text(source.stack),
        code: text(source.code) ?? number(source.code),
        status: number(source.status) ?? number(response?.status),
        // A connection refused on every address of a host has no message of
        // its own, only these.
        aggregateErrors: Array.isArray(nested)
            ? (nested.map(serializeError) as LoggedError[])
            : undefined,
    };
    return logged;
}

function text(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

function number(value: unknown): number | undefined {
    return typeof value === "number" ? value : undefined;
}

/**
 * Pino hook that keeps the error of `logger.error("Could not …", error)`.
 * Pino reads arguments after the message as values for placeholders such as
 * `%s` in it and drops them when there is none; this logs the error as `err`.
 * A call whose first argument is an error or already has `err` stays as it is.
 */
export function keepErrorArgument(
    this: Logger,
    args: Parameters<LogFn>,
    method: LogFn,
): void {
    const all = args as unknown[];
    const [fields, ...rest] = typeof all[0] === "string" ? [{}, ...all] : all;
    const error = rest.find((value) => value instanceof Error);
    const hasError =
        fields instanceof Error || (fields as { err?: unknown } | null)?.err;
    if (!error || hasError) {
        method.apply(this, args);
        return;
    }
    const [message, ...values] = rest.filter((value) => value !== error);
    method.apply(this, [
        { ...(fields as object), err: error },
        message as string | undefined,
        ...values,
    ]);
}
