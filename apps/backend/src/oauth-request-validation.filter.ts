import {
    type ArgumentsHost,
    BadRequestException,
    Catch,
    type ExceptionFilter,
} from "@nestjs/common";
import { AllExceptionsFilter } from "./all-exceptions.filter.js";
import type { ValidationIssue } from "./shared/common/zod/zod-schema.util.js";

/**
 * For OAuth endpoints (`@UseFilters` on the controller), such as those of the
 * chained and OID4VP-based authorization servers: a request the validation
 * pipe refuses answers
 * `invalid_request` with an `error_description`, as RFC 9126 Section 2.3 and
 * RFC 6749 Section 5.2 require, and keeps the pipe's `errors`. Every other
 * `400` is answered as elsewhere.
 */
@Catch(BadRequestException)
export class OAuthRequestValidationFilter implements ExceptionFilter {
    private readonly responses = new AllExceptionsFilter();

    catch(exception: BadRequestException, host: ArgumentsHost): void {
        const body = exception.getResponse();
        const issues =
            body && typeof body === "object" && !("error" in body)
                ? (body as { errors?: unknown }).errors
                : undefined;
        if (!Array.isArray(issues)) {
            this.responses.catch(exception, host);
            return;
        }
        const description = (issues as ValidationIssue[])
            .map((issue) =>
                issue.path.length > 0
                    ? `${issue.path.join(".")}: ${issue.message}`
                    : issue.message,
            )
            .join("; ");
        this.responses.catch(
            new BadRequestException(
                {
                    ...(body as Record<string, unknown>),
                    error: "invalid_request",
                    error_description: description,
                },
                { cause: exception },
            ),
            host,
        );
    }
}
