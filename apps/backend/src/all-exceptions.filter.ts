import {
    ArgumentsHost,
    Catch,
    ExceptionFilter,
    HttpException,
    HttpStatus,
    Logger,
} from "@nestjs/common";
import { Request, Response } from "express";
import { EntityNotFoundError } from "typeorm";
import { redactUrlPath } from "./platform/observability/redact-url.js";
import { ConflictError } from "./shared/domain/conflict-error.js";
import { LimitExceededError } from "./shared/domain/limit-exceeded-error.js";
import { NotFoundError } from "./shared/domain/not-found-error.js";
import { NotSupportedError } from "./shared/domain/not-supported-error.js";

/** The HTTP status an exception is answered with. */
export function httpStatusOf(exception: unknown): number {
    if (exception instanceof HttpException) {
        return exception.getStatus();
    }
    if (
        exception instanceof EntityNotFoundError ||
        exception instanceof NotFoundError
    ) {
        return HttpStatus.NOT_FOUND;
    }
    if (exception instanceof ConflictError) {
        return HttpStatus.CONFLICT;
    }
    if (exception instanceof LimitExceededError) {
        return HttpStatus.TOO_MANY_REQUESTS;
    }
    if (exception instanceof NotSupportedError) {
        return HttpStatus.NOT_IMPLEMENTED;
    }
    return HttpStatus.INTERNAL_SERVER_ERROR;
}

/** A machine-readable error code: upper case, digits and underscores. */
const ERROR_CODE = /^[A-Z][A-Z0-9_]*$/;

/**
 * The machine-readable code of an error, for clients to branch on instead of
 * parsing messages: the `errorCode` option of an HTTP exception
 * (`new ConflictException(message, { errorCode })`), else the `errorCode` or
 * the older `code` member of its body.
 */
function errorCodeOf(
    exception: unknown,
    body: Record<string, unknown> | undefined,
): string | undefined {
    const candidates = [
        exception instanceof HttpException ? exception.errorCode : undefined,
        body?.errorCode,
        body?.code,
    ];
    return candidates.find(
        (value): value is string =>
            typeof value === "string" && ERROR_CODE.test(value),
    );
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
    private readonly logger = new Logger(AllExceptionsFilter.name);

    catch(exception: unknown, host: ArgumentsHost) {
        const isProduction = process.env.NODE_ENV === "production";
        const ctx = host.switchToHttp();
        const response = ctx.getResponse<Response>();
        const request = ctx.getRequest<Request>();
        const requestPath = request.path || request.url.split("?")[0] || "/";

        const status = httpStatusOf(exception);
        const { message, responseBody } = AllExceptionsFilter.contentOf(
            exception,
            isProduction,
        );

        // OAuth error responses (RFC 6749 Section 5.2) carry `error` and
        // `error_description` instead of `message`.
        const logMessage =
            message ?? responseBody?.error_description ?? responseBody?.error;

        const line = `[${request.method}] ${redactUrlPath(requestPath)} ${status} - ${JSON.stringify(logMessage)}`;
        const stack = exception instanceof Error ? exception.stack : undefined;
        if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
            this.logger.error(line, stack);
        } else {
            // A refused request is no failure of the server.
            this.logger.warn(line);
            if (stack) this.logger.debug(stack);
        }

        // `code` is the older name of `errorCode`, sent as well until 12.0.
        const errorCode = errorCodeOf(exception, responseBody);
        // A body's own errorCode is only sent when it is a valid error code.
        const { errorCode: _ignored, ...body } = responseBody ?? {};
        response.status(status).json({
            statusCode: status,
            timestamp: new Date().toISOString(),
            path: requestPath,
            ...body,
            message,
            ...(errorCode
                ? { errorCode, code: responseBody?.code ?? errorCode }
                : {}),
        });
    }

    /** The message, and the fields of an HTTP exception's own body. */
    private static contentOf(
        exception: unknown,
        isProduction: boolean,
    ): { message: unknown; responseBody?: Record<string, unknown> } {
        if (exception instanceof HttpException) {
            const httpResponse = exception.getResponse();
            if (
                httpResponse &&
                typeof httpResponse === "object" &&
                !Array.isArray(httpResponse)
            ) {
                const responseBody = httpResponse as Record<string, unknown>;
                return { message: responseBody.message, responseBody };
            }
            return { message: httpResponse };
        }
        if (exception instanceof NotSupportedError) {
            // The body of Nest's NotImplementedException, which /api/user
            // answered with before. The message names the setting behind it.
            return {
                message: exception.message,
                responseBody: { error: "Not Implemented" },
            };
        }
        // Conflict messages name the taken resource and limit messages the
        // limit, never internals.
        if (
            exception instanceof Error &&
            (!isProduction ||
                exception instanceof ConflictError ||
                exception instanceof LimitExceededError)
        ) {
            return { message: exception.message };
        }
        return { message: "Internal Server Error" };
    }
}
