import { HttpException, HttpStatus } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

/**
 * The wallet-facing OID4VCI endpoints whose JSON body a wallet sends, and the
 * error code a body that does not parse is answered with there: OID4VCI 1.0
 * Section 8.3.1.2 (credential, and deferred credential by Section 9.3) and
 * Section 11.3 (notification). Matched like the routes are: case-insensitive,
 * with or without a trailing slash.
 */
const ENDPOINTS: { path: RegExp; error: string }[] = [
    {
        path: /^\/issuers\/[^/]+\/vci\/(?:deferred_)?credential\/?$/i,
        error: "invalid_credential_request",
    },
    {
        path: /^\/issuers\/[^/]+\/vci\/notification\/?$/i,
        error: "invalid_notification_request",
    },
];

/** A JSON body the body parser could not parse (body-parser's `entity.parse.failed`). */
function isBodyParseFailure(err: unknown): err is SyntaxError {
    return (
        err instanceof SyntaxError &&
        (err as { type?: unknown }).type === "entity.parse.failed" &&
        (err as { status?: unknown }).status === HttpStatus.BAD_REQUEST
    );
}

/**
 * Express error middleware, registered right after the JSON body parser:
 * answers a body that does not parse at the OID4VCI credential, deferred
 * credential and notification endpoints with the endpoint's error code, and
 * the parser's message as `error_description`, instead of the generic
 * `Bad Request` body. The parser refuses the body before routing, so neither
 * the controller's error mapping nor a controller-scoped filter sees it.
 * Every other error, and every other route, is passed on unchanged.
 */
export function oid4vciBodyParseErrorHandler(
    err: unknown,
    req: Request,
    _res: Response,
    next: NextFunction,
): void {
    if (!isBodyParseFailure(err)) {
        next(err);
        return;
    }
    const endpoint = ENDPOINTS.find(({ path }) => path.test(req.path));
    if (!endpoint) {
        next(err);
        return;
    }
    next(
        new HttpException(
            { error: endpoint.error, error_description: err.message },
            HttpStatus.BAD_REQUEST,
            { cause: err },
        ),
    );
}
